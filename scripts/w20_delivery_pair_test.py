"""双路停止的离线协议核对。两个并发原生回合均用内存对端，任何系统客户端和真实连接均在测试前禁止。"""
from threading import Barrier
from unittest import TestCase

from . import test_win_parallel as fixture
from . import w20_delivery_pair as subject


class PairTests(TestCase):
    """只复用原并行台架的虚构程序、身份、计量和 HTTP 替身，分别核对合成和受控分支。"""

    def setUp(self):
        """外发与进程禁令覆盖整个用例。预置只有 B1 可以读取响应，A1 写完即在原窗作出停止决定。"""
        self.mock = fixture.ParallelTests()
        self.addCleanup(self.mock.doCleanups)
        self.mock.setUp()
        self.mock.count = 2
        self.mock.arrived = Barrier(1)
        self.trace = []
        self.allow = True

    def exchange(self, frame):
        """核对每一帧原预留，暂停和客户端真正退出分开。只有后者可触发原工作台端断开。"""
        if 'scenario' in frame:
            self.assertIn(frame['mode'], ('w20-pair', 'w20-pair-offline'))
            return dict(ready=True, count=2)
        if 'stop' in frame:
            self.assertEqual(frame, dict(index=0, stop=self.mock.attempts[0]))
            self.trace.append('请求打断')
            return dict(index=0, stopping=self.allow)
        if 'closed' in frame:
            self.assertEqual(frame, dict(index=0, closed=self.mock.attempts[0]))
            self.trace.append('原客户端已退')
            return dict(index=0, unknown=True)
        if 'finish' in frame:
            self.trace.append('重开')
            self.assertEqual(self.mock.completed, [1])
            return dict(parallel=2, stoppedLocally=1, paused=1, done=1, held=1, reopened=True,
                        simulated=0, attempts=2, extraWindows=0)
        return self.mock.exchange(frame)

    def test_no_clients(self):
        """安装前排练无读取配置、传输或启动，不能获得正式用量和重叠时点。"""
        report = subject.run(self.exchange)
        self.assertEqual(report['外发'], 0)
        self.assertNotIn('两路', report)
        self.assertEqual(self.trace, ['请求打断', '原客户端已退', '重开'])
        self.mock.selected.assert_not_called()
        self.mock.connect.assert_not_called()
        self.mock.probe.assert_not_called()

    def test_normal(self):
        """内存 HTTP 对端两次独立写出，第一项不读任何外部结果，第二项正常核准并仅一次通过。"""
        report = subject.run(self.exchange, live=True)
        self.assertEqual(report['外发'], 2)
        self.assertCountEqual(self.mock.writes, self.mock.cases.values())
        first, second = report['两路']
        self.assertGreater(first['requestBytes'], 0)
        self.assertEqual((first['responseBytes'], first['tokens'], first['firstByteMs']), (0, None, None))
        self.assertIsNone(report['远端停止'])
        self.assertGreater(second['responseBytes'], 0)
        self.assertGreater(second['tokens'], 0)
        self.assertEqual(self.trace, ['请求打断', '原客户端已退', '重开'])

    def test_false_stop(self):
        """数值真值不是停止决定。失联不得另起控制器或拿不完整结果重开验收。"""
        self.allow = 1
        with self.assertRaisesRegex(ValueError, 'PAIR_UNVERIFIED'):
            subject.run(self.exchange, live=True)
        self.assertEqual(self.trace, ['请求打断'])
        self.assertLessEqual(len(self.mock.writes), 2)

    def test_configuration_changed(self):
        """两路复核尚未完成时更换中转必须零次传输，不能仅放行较早获得许可的第一项。"""
        self.mock.fault = '换目标'
        with self.assertRaisesRegex(ValueError, 'PAIR_UNVERIFIED'):
            subject.run(self.exchange, live=True)
        self.assertEqual(self.mock.writes, [])
        self.assertEqual(self.trace, [])
