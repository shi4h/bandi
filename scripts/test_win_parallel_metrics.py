"""并发实传取样器的纯内存测试。只构造虚拟原句柄及计数，不查用户进程、窗口、配置或网络。"""
from threading import Event
from time import monotonic
import unittest
from unittest.mock import Mock, patch

from . import win_parallel_metrics as meter


class _Process:
    """模拟原始进程，不提供 PID、路径或任何按标识重新打开的方式。"""

    def __init__(self, index):
        """工作集与内核时间只由本例的固定输入决定，退出前保留对应的唯一虚构句柄。"""
        self._handle = 918273 + index
        self.ticks = 7200000
        self.ended = False

    def poll(self):
        """退出后复查应停止采集，不覆盖前面的有效读数。"""
        return 0 if self.ended else None


def _result(*windows):
    """仅提供本轮已确认的实际传输时点，其他信息不能成为计量或伪造进程的来源。"""
    rows = [dict(index=i, sentMs=left, receivedMs=right) for i, (left, right) in enumerate(windows)]
    return dict(source='live', requests=len(rows), count=len(rows), lanes=rows)


class MetricTests(unittest.TestCase):
    """用指定单调时刻验证首读、相邻差值与交集，另用测试时钟实际运行一次采样线程。"""

    def setUp(self):
        """只替换 Windows 读数、处理器数量和时钟；线程唤醒由个别用例明确开启。"""
        self.enterContext(patch.object(meter.os, 'cpu_count', return_value=4))
        self.read = self.enterContext(patch.object(meter, '_read', side_effect=lambda p: (32768, 65536, p.ticks)))
        self.start = monotonic()
        self.proc = [_Process(i) for i in range(4)]

    def deterministic(self):
        """冻结取样线程，使测试可精确构造不同的取样间隔、读数失效和短时任务。"""
        self.clock = self.enterContext(patch.object(meter, 'monotonic', return_value=self.start))
        self.enterContext(patch.object(meter, 'Thread', return_value=Mock(ident=None)))
        return meter.Metrics(self.start)

    def tick(self, sample, ms):
        """为每个已登记的原句柄累加 20 ms CPU 时间，使用传入毫秒作为统一取样结束时点。"""
        self.clock.return_value = self.start + ms / 1000
        for index, lane in sample.lanes.items():
            self.proc[index].ticks += 200000
            lane.sample(sample.origin, sample.cores)

    def test_zero_and_offline(self):
        """无真实传输就没有实测样本，零路或合成回执均不创建取样线程。"""
        for source, count in (('idle', 0), ('offline', 4)):
            with meter.Metrics(self.start) as sample:
                self.assertIsNone(sample.worker)
            report = sample.report(dict(source=source, count=count, lanes=[{}]*count, requests=0))
            self.assertEqual((report['samples'], report['coverage'], report['complete']), ([], [], None))
        self.read.assert_not_called()

    def test_common_window(self):
        """不同路乱序创建仍按单调时间和原索引对齐，CPU 百分比按实际间隔而非固定频率折算。"""
        with self.deterministic() as sample:
            for i in (2, 3, 1, 0):
                sample.observe(i, self.proc[i])
            for ms in (100, 225, 350):
                self.tick(sample, ms)
        report = sample.report(_result((1, 500), (11, 300), (1, 666), (8, 400)))
        self.assertIs(report['complete'], True)
        self.assertEqual(len(report['samples']), 16)
        self.assertEqual([row['index'] for row in report['samples']], list(range(4))*4)
        # 基线不产生 CPU 结论。100 ms 增加 20 ms 时在 4 个逻辑核上为 5%，125 ms 时为 4%。
        for key in ('cpuMs', 'cpuPercent', 'intervalMs'):
            self.assertIsNone(report['samples'][0][key])
        self.assertEqual(report['samples'][4]['cpuPercent'], 5)
        self.assertEqual(report['samples'][8], dict(index=0, atMs=225, workingSetKiB=32, peakKiB=64,
                                                    intervalMs=125.0, cpuMs=20.0, cpuPercent=4))
        self.assertEqual([v['sharedIntervals'] for v in report['coverage']], [1] * 4)
        self.assertNotIn(str(self.proc[0]._handle), str(report))
        self.assertTrue(all(lane.proc is None for lane in sample.lanes.values()))

    def test_missing_and_too_short(self):
        """缺少第二路回调、共同传输窗口仅有一帧或两路不重叠，均如实标未覆盖。"""
        with self.deterministic() as sample:
            sample.observe(0, self.proc[0])
            self.tick(sample, 100)
            self.tick(sample, 200)
        report = sample.report(_result((5, 301), (5, 301)))
        self.assertIs(report['complete'], False)
        self.assertEqual(report['coverage'][1]['samples'], 0)
        short = sample.report(_result((50, 200)))
        self.assertEqual(short['coverage'][0]['activeSamples'], 1)
        self.assertIs(short['complete'], False)
        self.assertIs(sample.report(_result((50, 300), (310, 321)))['complete'], False)

    def test_bad_counter_and_exit(self):
        """计数器倒退必须断开差值，下一次有效点只作新基线。进程退出后不尝试重开或补取样本。"""
        with self.deterministic() as sample:
            sample.observe(0, self.proc[0])
            self.tick(sample, 100)
            self.proc[0].ticks = 0
            for ms in (200, 300, 400):
                self.tick(sample, ms)
            self.proc[0].ended = True
            self.tick(sample, 500)
            self.tick(sample, 600)
        report = sample.report(_result((50, 480)))
        self.assertFalse(report['complete'])
        self.assertEqual(self.read.call_count, 5)
        self.assertEqual(report['coverage'][0]['failures'], [200])
        self.assertIsNone(report['samples'][2]['cpuMs'])
        self.assertEqual(report['coverage'][0]['sharedIntervals'], 1)

    def test_duplicate_and_invalid_scope(self):
        """拒绝伪整数、重复索引、复用原句柄、未结束就读取和二次使用。"""
        with self.deterministic() as sample:
            sample.observe(0, self.proc[0])
            for index, proc in ((True, 1), (4, 1), (0, 1), (1, 0)):
                with self.assertRaises(ValueError):
                    sample.observe(index, self.proc[proc])
            with self.assertRaises(ValueError):
                sample.report(_result((1, 5)))
        with self.assertRaises(ValueError):
            sample.__enter__()
        with self.assertRaises(ValueError):
            sample.observe(1, self.proc[1])
        with self.assertRaises(ValueError):
            sample.report(_result((True, 10)))

    def test_worker_released_on_failure(self):
        """小间隔运行共用观察线程，即使传输控制器异常退出，也须唤醒并收回本批监测线程。"""
        ready = Event()

        def counters(proc):
            """仅两路原进程允许取数，在两个基线和同一轮后续计数全部读取后通知主线程。"""
            self.assertIn(proc, self.proc[:2])
            proc.ticks += 10000
            if all(p.ticks > 7210000 for p in self.proc[:2]):
                ready.set()
            return 2048, 8192, proc.ticks

        self.read.side_effect = counters
        with patch.object(meter, '_STEP', .01), self.assertRaisesRegex(ValueError, '^STOP$'):
            with meter.Metrics(self.start) as sample:
                for i in (0, 1):
                    sample.observe(i, self.proc[i])
                self.assertTrue(ready.wait(2))
                raise ValueError('STOP')
        self.assertFalse(sample.worker.is_alive())
        self.assertTrue(all(lane.proc is None for lane in sample.lanes.values()))
