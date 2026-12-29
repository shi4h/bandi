"""T13 只使用本例临时目录、普通 Win32 句柄与合成控制帧，不读个人目录、不启动任何引擎或窗口。"""
import os
import tempfile
import unittest
from pathlib import Path
from time import time_ns
from unittest.mock import patch

from . import w20_history_boundary as boundary
from . import w20_history_boundary_native as native


@unittest.skipUnless(os.name == 'nt', '本机 Windows 文件系统专项')
class Boundary(unittest.TestCase):
    def setUp(self):
        """在独占根下生成一个完全虚构的批次父目录，连实际仓库的 release 也不作为测试对象。"""
        temporary = tempfile.TemporaryDirectory(prefix='bandi-history-unit-')
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.folder = root / 'release' / 'bandi-w20-abcde012'
        self.folder.mkdir(parents=True)
        self.enterContext(patch.object(boundary, '__file__', str(root / 'scripts' / 'fake.py')))

    def create(self):
        """此处模拟 Node 先创建空白根再独占写入六条记录的时序，只交回后缀和十一项物理编号。"""
        root = self.folder / 'bandi-org-a1b2C3'
        external = root / '外部历史'
        folders = [external / name for name in ('Mira', 'Orca', 'CLI')]
        files = []
        for folder in folders:
            folder.mkdir(parents=True)
            for name in ('旧记录.txt', '本轮虚构线程.jsonl'):
                file = folder / name
                file.write_text('虚构', encoding='utf8')
                files.append(file)
        # 只对固定位置取号，不枚举任何真实目录内容。
        self.dirs, self.files = [external, *folders], files
        ids = [str(path.lstat().st_ino) for path in [root, *self.dirs, *files]]
        return dict(boundary='roots-boundary', slot='a1b2C3', ids=ids)

    def test_scope(self):
        """路径、额外键、重复编号和旧样本不能申请租约，在任何接触目标句柄前就必须拒绝。"""
        frame = self.create()
        for bad in [dict(frame, slot='../'), dict(frame, role='roots'), dict(frame, ids=frame['ids'][::-1]),
                    dict(frame, ids=[frame['ids'][0]] * 11)]:
            with self.assertRaises(ValueError):
                boundary._layout(self.folder, bad, 0)
        # 用未来界限稳定模拟已经存在的批次，不能依赖 Windows 文件时间的最小精度。
        with self.assertRaises(ValueError):
            boundary._layout(self.folder, frame, time_ns() + 10**9)
        with self.assertRaises(ValueError):
            boundary.run(lambda _: self.fail(), self.folder.parent)

    def test_replaced(self):
        """核对后替换同名原件或建立硬链接，即使字节没变也不能向该文件申请锁。"""
        frame = self.create()
        target = self.files[-1]
        other = self.folder / '同批替身'
        other.hardlink_to(target)
        with self.assertRaises(ValueError):
            boundary._layout(self.folder, frame, 0)
        target.unlink()
        target.write_bytes(other.read_bytes())
        with self.assertRaises(ValueError):
            boundary._layout(self.folder, frame, 0)

    def test_held(self):
        """按完整三次握手检查真实操作系统租约，四目录枚举明确返回共享冲突，普通属性查询仍然可行。"""
        frames = []
        proof = dict(场景='T01', 来源='本机业务核对')

        def exchange(frame):
            """只接受开头、手选与解除，完成后检查原对象确能再次访问。"""
            frames.append(frame)
            if frame == dict(scenario='w20', mode='roots-boundary'):
                return self.create()
            if frame == dict(boundary='armed'):
                for directory in self.dirs:
                    with self.assertRaises(OSError) as failure:
                        os.listdir(directory)
                    self.assertEqual(failure.exception.winerror, 32)
                # 查询普通文件属性不会触发缓存租约，不将此情形归为系统未访问。
                self.assertTrue(all(path.stat().st_size > 0 for path in self.files))
                return dict(boundary='finished')
            self.assertEqual(frame, dict(boundary='released', leases=6, breaks=0, positive=12, conflicts=8))
            self.assertTrue(all(path.read_bytes() for path in self.files))
            self.assertTrue(all(os.listdir(path) for path in self.dirs))
            return proof

        self.assertEqual(boundary.run(exchange, self.folder), proof)
        self.assertEqual(len(frames), 3)

    def test_read_after_arming(self):
        """任一文件真实打开须使当前观察失败，并及时放行该打开。不得等待上层交回完成帧才释放。"""
        items = boundary._layout(self.folder, self.create(), 0)
        seen = []

        def read():
            """只读取本例最新虚构记录，打开后确认其余目录也释放。"""
            seen.append(self.files[-1].read_bytes())

        with self.assertRaisesRegex(ValueError, 'HISTORY_BOUNDARY'):
            boundary._observe(items, read)
        self.assertEqual(seen, ['虚构'.encode()])
        self.assertTrue(all(os.listdir(directory) for directory in self.dirs))

    def test_other_error(self):
        """即便测试目录打不开，错误号 2 或 3 也不能冒充共享冲突 32，租约前检查失败不能进入操作。"""
        items = boundary._layout(self.folder, self.create(), 0)
        with self.assertRaises(ValueError):
            native._opened((self.folder / '不存在', 1, True), denied=True)
        with native.directory_lock(items[0][0]):
            with self.assertRaises(ValueError):
                boundary._observe(items, lambda: self.fail())

    def test_eof(self):
        """未收到明确结束或控制器主动断开时必须释放本批句柄，不能返回正控或结论。"""
        items = boundary._layout(self.folder, self.create(), 0)
        with self.assertRaises(EOFError):
            boundary._observe(items, lambda: (_ for _ in ()).throw(EOFError()))
        self.assertTrue(all(path.read_bytes() for path in self.files))
        self.assertTrue(all(os.listdir(path) for path in self.dirs))
