"""以当次空根和内存观察器复验 T05 原调用透明性。离线，不读真实配置或发起连接。"""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock

from .project_relay import Watch
from .w20_wire import arm, instrument


class TimingTest(TestCase):
    """只在当前空根检查身分、双路独占、缺证和原观察器报错。"""

    def setUp(self):
        """每项一座独立空目录，长度由本例样本决定，不携带真实输入。"""
        folder = TemporaryDirectory(prefix='bandi-w20-t05-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.consume = Mock()
        self.watch = Watch(lambda: False, self.consume)

    def test_missing(self):
        """未签发或冒用预检、停止、已有写完回调时必须原样返回，不能修改原用途。"""
        self.assertEqual(instrument(self.watch, self.root), (self.watch, None))
        arm(self.root)
        for watch in [Watch(bool), Watch(bool, self.consume, print), Watch(bool, self.consume, None, True)]:
            self.assertEqual(instrument(watch, self.root), (watch, None))
        with self.assertRaisesRegex(ValueError, 'TIMING_SCOPE'):
            arm(self.root)

    def test_both(self):
        """独占发送信号不受收件顺序影响。只容两份记录，第三份不会替代旧记录或使业务重试。"""
        arm(self.root)
        observations = [instrument(self.watch, self.root) for _ in range(3)]
        for i, (current, _) in enumerate(observations):
            self.assertIs(current.cancelled, self.watch.cancelled)
            current.written(120 + i)
        # 响应倒序到达，逐段送回原守卫，不向取证文件传递正文。
        for i, (current, done) in reversed(list(enumerate(observations))):
            current.observe(b'a' * (i + 1))
            current.observe(b'b')
            done()
        self.assertEqual(self.consume.call_count, 6)
        self.assertEqual({p.name for p in self.root.iterdir()}, {'armed', 'sent0', 'sent1', 'read0', 'read1'})
        for i in range(2):
            sent, size = map(int, (self.root / f'sent{i}').read_bytes().split())
            first, last, count = map(int, (self.root / f'read{i}').read_bytes().split())
            self.assertTrue(0 < sent <= first <= last)
            self.assertEqual((size, count), (120 + i, i + 2))

    def test_revoked(self):
        """记录过程中标记换件后不能签发收尾；原生检查仍处理同一分块。"""
        arm(self.root)
        current, done = instrument(self.watch, self.root)
        current.written(120)
        (self.root / 'armed').write_bytes(b'changed')
        current.observe(b'a')
        done()
        self.consume.assert_called_once_with(b'a')
        self.assertFalse((self.root / 'read0').exists())

    def test_same_content(self):
        """同内容的临时标记若被替换也要停止取证，不能仅靠标记正文一致继续登记。"""
        arm(self.root)
        current, done = instrument(self.watch, self.root)
        current.written(77)
        marker = self.root / 'armed'
        substitute = self.root / 'substitute'
        substitute.write_bytes(marker.read_bytes())
        # 两个文件都是本次新建的虚构数字，在隔离根内有不同的物理身份。
        substitute.replace(marker)
        current.observe(b'z')
        done()
        self.consume.assert_called_once_with(b'z')
        self.assertFalse((self.root / 'read0').exists())

    def test_preserve_failure(self):
        """原检查器主动拒绝时直接保留原异常，任何计时都不能代替完整收件。"""
        arm(self.root)
        self.consume.side_effect = ValueError('INPUT')
        current, _ = instrument(self.watch, self.root)
        current.written(120)
        with self.assertRaisesRegex(ValueError, 'INPUT'):
            current.observe(b'abc')
        self.assertFalse((self.root / 'read0').exists())
