"""W19 同版并发的原进程资源观察。仅凭启动回调中的 Popen 原句柄取样，不按 PID 重新打开任何进程。"""
from dataclasses import dataclass, field
from math import isfinite
import os
from threading import Event, Lock, Thread
from time import monotonic

from .codex_probe import require
from .win_client_load import _read


_STEP = 0.1


@dataclass(repr=False)
class _Lane:
    """工作集按取样时刻保留，CPU 只比较同一路相邻有效读数。句柄、PID 和原生身份均不返回。"""

    index: int
    proc: object
    previous: tuple | None = None
    samples: list = field(default_factory=list)
    failures: list = field(default_factory=list)

    def sample(self, origin, cores):
        """只在本路原进程存活时调用 Windows 计数器。失效中断差值计算，后续首个有效点重新作基线。"""
        if self.proc is None:
            return
        try:
            if self.proc.poll() is not None:
                self.proc = None
                return
            # _read 用原句柄读工作集和内核、用户 CPU 时间，前后均核实程序尚未退出。
            current, peak, ticks = _read(self.proc)
            now = monotonic()
            require(0 < current <= peak and ticks >= 0 and now >= origin, 'COUNTERS')
            interval = cpu = share = None
            if self.previous is not None:
                # CPU 计数单位为 100 ns，折算占比用实际单调间隔及全机逻辑核数，不假设刚好 100 ms。
                last, total = self.previous
                require(now > last and ticks >= total, 'COUNTERS')
                elapsed = now - last
                interval = round(elapsed * 1000, 3)
                cpu = round((ticks - total) / 10000, 3)
                share = round((ticks - total) / 100000 / elapsed / cores, 4)
            # 同机窗口侧按相同起点对齐，内存单位转换后不合计共享页，也不把首次读数当作 CPU 零消耗。
            self.samples.append(dict(index=self.index, atMs=round((now - origin) * 1000),
                                     workingSetKiB=current // 1024, peakKiB=peak // 1024,
                                     intervalMs=interval, cpuMs=cpu, cpuPercent=share))
            self.previous = now, ticks
        except Exception:
            # 进程可能恰好退出。保留失效时刻，不输出异常中的系统标识或在下一点跨缺口推算。
            self.failures.append(round((monotonic() - origin) * 1000))
            self.previous = None


def _inside(samples, span):
    """返回严格位于实传区间内的样本数和完整 CPU 间隔数，边界同毫秒时不推断谁先发生。"""
    start, end = span
    points = intervals = 0
    prior = False
    for sample in samples:
        inside = start < sample['atMs'] < end
        points += int(inside)
        # 前一个点也须在区间内。进程启动与等待其他路的 CPU 不能计作实传期间的 CPU。
        intervals += int(inside and prior and sample['intervalMs'] is not None)
        prior = inside
    return points, intervals


def _coverage(row, lane, shared):
    """按声明的实测路数逐一核查。没有启动回调、响应过快或缺少差值时仍保留该路零样本事实。"""
    samples = lane.samples if lane else []
    active = row['sentMs'], row['receivedMs']
    points, intervals = _inside(samples, active)
    common, pairs = _inside(samples, shared)
    return dict(index=row['index'], samples=len(samples), intervals=sum(s['intervalMs'] is not None for s in samples),
                activeSamples=points, activeIntervals=intervals, sharedSamples=common, sharedIntervals=pairs,
                failures=list(lane.failures) if lane else [])


class Metrics:
    """同批最多四路共享一个取样时钟。采样器不读取其他应用，不持有已结束批次的进程对象。"""

    def __init__(self, started):
        """started 必须与 win_parallel.run 的 monotonic 秒值相同，报告统一转换为相对毫秒。"""
        require(type(started) in (int, float) and isfinite(started) and 0 <= started <= monotonic(), 'TIMING')
        self.origin, self.cores = started, os.cpu_count()
        self.lock, self.stop = Lock(), Event()
        self.lanes, self.handles = {}, set()
        self.running, self.worker = False, None

    def __enter__(self):
        """每组只允许进入一次，零任务和离线模式不启动取样线程。"""
        require(not self.running and not self.stop.is_set(), 'REUSE')
        self.running = True
        return self

    def observe(self, index, proc):
        """只登记第 0 至 3 路启动回调持有的本次 Windows 进程。立即读基线，避免等首轮定时才取数。"""
        require(os.name == 'nt' and type(index) is int and 0 <= index < 4, 'PLATFORM')
        require(type(self.cores) is int and self.cores > 0, 'CPU_COUNT')
        handle = int(proc._handle)
        with self.lock:
            # 一次启动只对应一个角色，同一原句柄不得参与两路。锁只覆盖本地首读与登记。
            require(self.running and index not in self.lanes and handle > 0 and handle not in self.handles, 'REUSE')
            self.handles.add(handle)
            lane = _Lane(index, proc)
            lane.sample(self.origin, self.cores)
            self.lanes[index] = lane
            # 首路到达才启动共用时钟。其他路只注册，不额外启动四个并发监测线程。
            if self.worker is None:
                self.worker = Thread(target=self._collect, daemon=True)
                self.worker.start()

    def _collect(self):
        """沿同一个单调时间轴按约 100 ms 取样，错过时点后不密集补读或复制上一帧。"""
        target = monotonic() + _STEP
        while not self.stop.wait(max(0, target - monotonic())):
            with self.lock:
                lanes = tuple(self.lanes.values())
            # 后加入的进程可能刚读完基线，跳过过近的首点，后续各路都对齐到共同时间轴。
            for lane in lanes:
                if lane.previous is None or monotonic() - lane.previous[0] >= _STEP / 2:
                    lane.sample(self.origin, self.cores)
            target += _STEP
            if target <= monotonic():
                target = monotonic() + _STEP

    def __exit__(self, *_):
        """不论阶段成功或失败，立即唤醒并回收本批监测线程，解除原句柄引用，不终止调用方进程。"""
        with self.lock:
            self.running = False
            self.stop.set()
        if self.worker is not None and self.worker.ident is not None:
            self.worker.join()
        # 保留纯计数供退出后对齐，后续报告不需要任何句柄或进程标识。
        self.handles.clear()
        for lane in self.lanes.values():
            lane.proc = None

    def report(self, result):
        """与本批最终传输时点对齐。实测各路至少有一个共同在途 CPU 差值才算覆盖，不能推导性能达标。"""
        require(self.stop.is_set() and not self.running, 'ACTIVE')
        source, count, rows = result['source'], result['count'], result['lanes']
        require(type(count) is int and count in (0, 1, 2, 4) and len(rows) == count, 'COUNT')
        report = dict(source=source, intervalMs=round(_STEP * 1000), cores=self.cores,
                      samples=[], coverage=[], complete=None)
        # 空载和纯模拟没有实传区间，既不伪造资源计数也不登记为实测通过。
        if source in ('offline', 'idle'):
            require(not self.lanes and result['requests'] == 0, 'OFFLINE')
            return report
        require(source == 'live' and count > 0 and result['requests'] == count, 'COUNT')
        require(set(self.lanes) <= set(range(count)), 'LANE')
        for i, row in enumerate(rows):
            # 边界必须是完整的毫秒整数。合法的零时长如实显示为无完整取样区间。
            require(type(row['index']) is int and row['index'] == i, 'LANE')
            require(type(row['sentMs']) is int and type(row['receivedMs']) is int
                    and 0 <= row['sentMs'] <= row['receivedMs'], 'TIMING')
        shared = max(row['sentMs'] for row in rows), min(row['receivedMs'] for row in rows)
        # 报告只含数值和固定标记，样本顺序不依赖线程启动次序，不返回可改写原观察的对象。
        samples = [dict(sample) for lane in self.lanes.values() for sample in lane.samples]
        report['samples'] = sorted(samples, key=lambda item: (item['atMs'], item['index']))
        coverage = [_coverage(row, self.lanes.get(row['index']), shared) for row in rows]
        report['coverage'] = coverage
        report['complete'] = all(item['sharedIntervals'] and not any(shared[0] <= t <= shared[1]
                                for t in item['failures']) for item in coverage)
        return report
