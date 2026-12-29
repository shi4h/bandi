"""只用脚本当次创建的合成目录与空占位程序，不加载真实 Codex，不启动监听或窗口。"""
from hashlib import sha256
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import Mock, patch

from . import w20_denied as denied


class DeniedChecks(TestCase):
    """隔离两个虚构程序来源、节点定位和宿主环境，测试判定不依赖任何真实凭据或旧试验记录。"""

    def setUp(self):
        """只建一套独占根。空入口仅验证文件定位，程序字节均非可执行文件，外部收件端为内存替身。"""
        root = TemporaryDirectory(prefix='bandi-drift-')
        self.addCleanup(root.cleanup)
        home = Path(root.name).resolve()
        cli, node, scratch = home / 'cli', home / 'node', home / 'bandi-questions-abcdefgh'
        for folder in (cli, node, scratch):
            folder.mkdir()
        (cli / 'codex.cmd').touch(exist_ok=False)
        (node / 'node.exe').write_bytes(b'fixture-only')
        vendor = cli / 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor'
        binary = vendor / 'x86_64-pc-windows-msvc/bin/codex.exe'
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b'empty')
        self.other = home / 'codex.exe'
        self.other.write_bytes(b'test-other')
        runtime = dict(home=str(home), cli=str(cli), node=str(node), binary=str(binary),
                       scratch=str(scratch), repo=str(Path(__file__).resolve().parents[1]), python=sys.executable)
        # 仅复用 A06 的临时配置语法，本例不创建套接字或访问工作区外的配置。
        server = SimpleNamespace(getsockname=lambda: ('127.0.0.1', 8123))
        with patch.object(denied.drift, '_runtime', return_value=runtime):
            self.local = denied.drift._Drift(home, server, 'gpt-6.3-astra')
        self.quiet = patch.object(denied, 'select', return_value=([], [], []))
        self.quiet.start()
        self.addCleanup(self.quiet.stop)

    def test_denied(self):
        """原解析器能识别对照配置，同一目标换成已知禁止标识后，独立宿主必须在任何原生启动前拒绝。"""
        example = denied._Denied(self.local, 'qdenied')
        callback = Mock(return_value=denied._window(False))
        record = example.verify(callback)
        callback.assert_called_once_with(dict(scenario='w20', mode='qdenied'))
        self.assertEqual(record['独立宿主拒绝码'], 'CONFIG')
        self.assertEqual(record['版本对照'], [])
        self.assertEqual(record['外部请求'], 0)
        with self.assertRaisesRegex(ValueError, 'DENIED_USED'):
            example.verify(callback)
        self.assertEqual(callback.call_count, 1)

    def test_version(self):
        """不同程序版本必须先在独占副本进入检查。只替换测试夹具的项目摘要，保留问答自身的原始准入。"""
        fake = denied.c.ProjectClient('0.180.0-alpha.5.1', sha256(b'test-other').hexdigest())
        with patch.object(denied.project_codex, 'CLIENT', fake), patch.object(denied.shutil, 'which', return_value=str(self.other)):
            example = denied._Denied(self.local, 'qversion')
            binary = Path(example.runtime['binary'])
            self.assertFalse(binary.samefile(self.other))
            # 先验问答真实摘要门禁，防止以另一个错误或占位进程冒充版本不匹配。绝不调用项目客户端。
            with patch.object(denied.c, '_isolated_process') as start:
                with self.assertRaisesRegex(ValueError, 'BINARY_CHANGED'):
                    denied.c.QUESTION_CLIENT.launch(binary, binary.parent)
                start.assert_not_called()
            with patch.object(denied, '_blocked') as host:
                result = example.verify(lambda _: denied._window(True))
            host.assert_called_once_with(self.local, 'BINARY_CHANGED')
            self.assertEqual(result['原窗拒绝码'], 'UNVERIFIED')
            self.assertEqual(result['版本对照'], ['0.180.0', '0.180.0-alpha.5.1'])
            self.assertEqual(self.other.read_bytes(), b'test-other')

    def test_shared_directory(self):
        """模拟 Node 与 npm 原入口共目录。版本组必须只定位隔离副本，不得从首个 PATH 目录找回旧问答程序。"""
        self.local.runtime['node'] = self.local.runtime['cli']
        (Path(self.local.runtime['node']) / 'node.exe').write_bytes(b'fixture-only')
        fake = denied.c.ProjectClient('0.180.0-alpha.5.1', sha256(b'test-other').hexdigest())
        with patch.object(denied.project_codex, 'CLIENT', fake), patch.object(denied.shutil, 'which', return_value=str(self.other)):
            example = denied._Denied(self.local, 'qversion')
        # 以真实子进程查有效入口和本地反例地址，仍不启动任何 Codex 客户端。
        denied._verify_locator(example.local)
        self.assertEqual(example.runtime['node'], example.runtime['cli'])
        self.assertEqual((Path(example.runtime['node']) / 'node.exe').read_bytes(), b'fixture-only')
        self.assertTrue(Path(example.runtime['binary']).is_relative_to(example.runtime['cli']))

    def test_rejected_before_use(self):
        """未登记目标、错摘要副本和模拟收件均不能产生成功报告，也不能继续进入窗口。"""
        with self.assertRaisesRegex(ValueError, 'DENIED_MODE'):
            denied._Denied(self.local, 'other')
        with self.assertRaisesRegex(ValueError, 'DENIED_BINARY'):
            denied._copy_program(self.other.parent, self.other)
        self.assertFalse((self.other.parent / 'fixture-cli').exists())
        callback = Mock()
        with patch.object(denied, 'select', return_value=([self.local.server], [], [])):
            with self.assertRaisesRegex(ValueError, 'DENIED_RECEIVED'):
                denied._Denied(self.local, 'qdenied').verify(callback)
        callback.assert_not_called()

    def test_reason(self):
        """多帧、通用状态和其他拒绝原因不得替代本组明确的拒绝码。"""
        for value in (b'{"op":"blocked","reason":"UNVERIFIED"}', b'{"op":"guard"}',
                      b'{"op":"blocked","reason":"BINARY_CHANGED"}\n{}'):
            with patch.object(denied.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=value)):
                with self.assertRaisesRegex(ValueError, 'DENIED_REASON'):
                    denied._blocked(self.local, 'BINARY_CHANGED')

    def test_changed(self):
        """窗口回报必须与实际核验次数一致，且原配置不能变化。"""
        example = denied._Denied(self.local, 'qdenied')
        with patch.object(denied, '_blocked'), patch.object(denied, '_verify_locator'):
            with self.assertRaisesRegex(ValueError, 'DENIED_WINDOW'):
                example.verify(lambda _: dict(denied._window(False), 核验点击=True))
        self.local.path.write_bytes(b'invalid')
        with self.assertRaisesRegex(ValueError, 'DENIED_CHANGED'):
            example.check()


if __name__ == '__main__':
    main()
