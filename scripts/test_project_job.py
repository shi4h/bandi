"""只用空目录和独立 Python 进程核对 Windows 作业，不调用任何客户端、命令解释器或外部服务。"""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from . import project_job
from .project_job import Job


@unittest.skipUnless(os.name == 'nt', '只在 Windows 核验作业对象')
class JobTests(unittest.TestCase):
    """按真实管道读写和自然退出验证生命周期，不枚举或接管任何现有进程。"""

    def setUp(self):
        """每例新建独立根，虚构脚本只继承系统目录、空用户目录和一项可核对的中文环境值。"""
        self.root = Path(self.enterContext(TemporaryDirectory(prefix='虚构作业 测试-')))
        self.env = {key: str(self.root) for key in ('TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATH')}
        self.env.update(SystemRoot=os.environ['SystemRoot'], WINDIR=os.environ['WINDIR'], SAMPLE='虚构=甲')

    def run_local(self, job, source, args=()):
        """直接启动本机 Python 的隔离模式，禁用用户站点、字节码和启动脚本，所有参数都来自本测试。"""
        command = [sys.executable, '-I', '-S', '-B', '-X', 'utf8', '-c', source, *args]
        return job.spawn(command, env=self.env, cwd=self.root)

    def test_four_stages(self):
        """同一作业顺序完成四次虚构探测。逐次核对命令行、最小环境、管道和退出后的空闲状态。"""
        source = """
import os, sys
assert os.path.samefile(os.getcwd(), os.environ['HOME'])
assert os.environ['SAMPLE'] == '虚构=甲'
sys.stderr.write('不应进入标准输出')
sys.stdout.buffer.write(' '.join(sys.argv[1:]).encode() + b'|' + sys.stdin.buffer.read())
"""
        with Job() as job:
            self.assertTrue(job.idle())
            for args in (['--version'], ['agents'], ['login', '--status'], ['acp', '带空格的 "甲"']):
                with self.run_local(job, source, args) as process:
                    self.assertIsInstance(process, subprocess.Popen)
                    # 二进制内容要原样往返，错误流不得变成协议输出。每个阶段必须已实际退出。
                    self.assertEqual(process.communicate(b'\x00\xff', timeout=5),
                                     (' '.join(args).encode() + b'|\x00\xff', None))
                    self.assertEqual(process.returncode, 0)
                    self.assertTrue(job.idle())

    def test_worker_after_parent_exit(self):
        """直接子进程成功退出仍可能留下工作进程。以模拟工作进程独占的输出管道 EOF 证明全组关闭。"""
        worker = "import sys,time; sys.stdout.buffer.write(b'worker\\n'); sys.stdout.flush(); time.sleep(10)"
        parent = f"""
import subprocess, sys
subprocess.Popen([sys.executable, '-I', '-S', '-B', '-c', {worker!r}],
                 stdin=subprocess.DEVNULL, stdout=sys.stdout.buffer, stderr=subprocess.DEVNULL,
                 creationflags=subprocess.CREATE_NO_WINDOW)
"""
        with Job() as job:
            process = self.run_local(job, parent)
            self.assertEqual(process.wait(timeout=5), 0)
            self.assertEqual(process.stdout.readline(), b'worker\n')
            self.assertFalse(job.idle())
        # 只关闭本次作业，不接触工作进程句柄。若工作进程脱离管理，读端会在它自然退出前先超时。
        with process:
            self.assertEqual(process.communicate(timeout=2), (b'', None))

    def test_status_only_has_no_output_pipe(self):
        """只用虚构状态程序打印占位文字。宿主必须从未取得两个输出管道，仍可核对明确的退出码。"""
        source = "import sys; print('虚构占位'); print('虚构提示', file=sys.stderr); sys.exit(3)"
        command = [sys.executable, '-I', '-S', '-B', '-X', 'utf8', '-c', source, 'login', '--status']
        with Job() as job, job.spawn(command, env=self.env, cwd=self.root, discard=True) as process:
            self.assertIsNone(process.stdout)
            self.assertIsNone(process.stderr)
            # 仅检查终态，不创建读取线程、不缓存输出或向错误信息拼入任何正文。
            self.assertEqual(process.communicate(timeout=5), (None, None))
            self.assertEqual(process.returncode, 3)
            self.assertTrue(job.idle())

    def test_exception_only_closes_own_job(self):
        """异常退出要清除本组，另一份独立作业必须仍可收发，防止按程序名误杀。"""
        reader = "import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())"
        with Job() as other, self.run_local(other, reader) as survivor:
            with self.assertRaises(InterruptedError):
                with Job() as job:
                    process = self.run_local(job, reader)
                    self.assertFalse(job.idle())
                    raise InterruptedError
            # 未向被终止的一方关闭输入或发送退出命令，等待成功只能源于本组关闭。
            with process:
                process.wait(timeout=2)
            self.assertIsNone(survivor.poll())
            self.assertEqual(survivor.communicate(b'kept', timeout=5), (b'kept', None))
            self.assertTrue(other.idle())

    def test_invalid_and_closed(self):
        """只接受本轮绝对程序路径和有效工作目录，外部编号、无效环境及已关闭作业均不得启动。"""
        with Job() as job:
            for args in (123, [], ['relative.exe'], [sys.executable, '虚构\0尾部']):
                with self.assertRaises(ValueError):
                    job.spawn(args, env=self.env, cwd=self.root)
            # 明确指定不存在的测试文件，不允许退回工具搜索路径或重试。
            with self.assertRaises(FileNotFoundError):
                job.spawn([self.root / '不存在.exe'], env=self.env, cwd=self.root)
            with self.assertRaises(ValueError):
                job.spawn([sys.executable], env={**self.env, 'sample': '重复'}, cwd=self.root)
            self.assertTrue(job.idle())
        with self.assertRaises(RuntimeError):
            self.run_local(job, 'pass')
        with self.assertRaises(RuntimeError):
            job.idle()

    def test_denied_attributes_prevent_launch(self):
        """系统拒绝入组属性时，必须在启动前终止流程，不能降级为普通子进程。"""
        with Job() as job, patch.object(project_job, '_update', side_effect=PermissionError):
            with patch.object(project_job, '_create') as create:
                with self.assertRaises(PermissionError):
                    self.run_local(job, 'pass')
                create.assert_not_called()
            self.assertTrue(job.idle())

    def test_only_stdio_inherited(self):
        """创建一条本轮可继承的额外管道。子进程仍活动时该管道就应断开，防止带入宿主其他通信句柄。"""
        import _winapi
        import msvcrt

        read, write = os.pipe()
        with os.fdopen(read, 'rb') as observer, os.fdopen(write, 'wb') as sender:
            os.set_inheritable(sender.fileno(), True)
            with Job() as job, self.run_local(job, 'import sys; sys.stdin.buffer.read()') as process:
                sender.close()
                # 仅窥读本例自己创建的读端，不查询子进程句柄表。ERROR_BROKEN_PIPE 证明没有其他写端。
                with self.assertRaises(OSError) as denied:
                    _winapi.PeekNamedPipe(msvcrt.get_osfhandle(observer.fileno()), 0)
                self.assertEqual(denied.exception.winerror, 109)
                self.assertIsNone(process.poll())
                process.communicate(timeout=5)
                self.assertTrue(job.idle())
