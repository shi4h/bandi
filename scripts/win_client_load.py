"""W19 单路及四路 Codex 本机环回测量。只接受授权宿主选定的程序，不提供命令行、外发或历史入口。"""
from concurrent.futures import ThreadPoolExecutor
import ctypes as ct
from ctypes.wintypes import BOOL, DWORD, HANDLE
from dataclasses import dataclass, field
import os
from pathlib import Path
import re
from threading import Barrier, Event, Lock
from time import monotonic

from . import codex_probe as c
from . import project_codex as project


_INTERVAL = 1.0
_LIMIT = 20


class _Memory(ct.Structure):
    """按 Windows PROCESS_MEMORY_COUNTERS 声明结构，只读取当前和峰值工作集，不查询进程名与系统列表。"""
    _fields_ = [('size', DWORD), ('faults', DWORD), ('peak', ct.c_size_t), ('current', ct.c_size_t),
                ('pool_and_pagefile', ct.c_size_t * 6)]


if os.name == 'nt':
    _kernel = ct.WinDLL('kernel32', use_last_error=True)
    _memory = _kernel.K32GetProcessMemoryInfo
    _memory.argtypes = [HANDLE, ct.POINTER(_Memory), DWORD]
    _memory.restype = BOOL
    _times = _kernel.GetProcessTimes
    _times.argtypes = [HANDLE] + [ct.POINTER(ct.c_uint64)] * 4
    _times.restype = BOOL


def _read(proc):
    """用新进程原句柄读取工作集字节数及内核、用户时间之和。退出或读取失败必须中止整批。"""
    c.require(proc.poll() is None, 'EARLY_EXIT')
    handle = int(proc._handle)
    counters = _Memory(size=ct.sizeof(_Memory))
    c.require(_memory(handle, ct.byref(counters), counters.size), 'MEMORY')
    # GetProcessTimes 的四个 FILETIME 为小端 64 位数。只取后两项，单位为一百纳秒。
    created, ended, kernel, user = (ct.c_uint64() for _ in range(4))
    c.require(_times(handle, ct.byref(created), ct.byref(ended), ct.byref(kernel), ct.byref(user)), 'TIMES')
    c.require(proc.poll() is None and 0 < counters.current <= counters.peak, 'EARLY_EXIT')
    return counters.current, counters.peak, kernel.value + user.value


def _ms(seconds):
    """秒数来自同一单调时钟，只在制作证据时取整为毫秒，避免逐段舍入影响 CPU 计算。"""
    return round(1000 * seconds)


@dataclass
class _Lane:
    """每一路仅由自己的启动器登记。保存时点和原始 Popen，不使用 PID 反查或接管既有客户端。"""
    number: int
    proc: object = field(init=False, default=None, repr=False)
    launched: float = field(init=False, default=0)
    arrived: float = field(init=False, default=0)
    released: float = field(init=False, default=0)
    completed: float = field(init=False, default=0)

    def report(self, started, joined):
        """按整批起点和最后一路到达时刻计算本机等待。环回等待包含人为保持，不是生产排队。"""
        return dict(路次=self.number, 启动毫秒=_ms(self.launched - started), 实收毫秒=_ms(self.arrived - started),
                    等齐毫秒=_ms(joined - self.arrived), 环回等待毫秒=_ms(self.released - self.arrived),
                    放行后收尾毫秒=_ms(self.completed - self.released), 总毫秒=_ms(self.completed - started))


@dataclass(frozen=True)
class _Client(c.ProjectClient):
    """保留 ProjectClient 的回合、消息和终态校验，只在指定程序成功启动后捕获该路原句柄。"""
    lane: _Lane
    stopped: Event

    def launch(self, binary, root):
        """同一路最多创建一次。复用原客户端的摘要检查、临时环境和只读策略，不允许替代程序。"""
        # 等待本路临时环境时，其他路可能已经失败。启动前还须再查本组状态，不能让迟到的工作继续创建进程。
        c.require(not self.stopped.is_set(), 'STOPPED')
        c.require(self.lane.proc is None, 'DUPLICATE')
        self.lane.proc = project.CLIENT.launch(binary, root)
        self.lane.launched = monotonic()
        return self.lane.proc


class _Group:
    """每批持有独立题号、汇合点与采样完成信号。任一路失败都解除等待，不能生成部分成功证据。"""

    def __init__(self, binary, count, model):
        """由宿主只传本批模型标识，复用原虚构表头题和七项校验。不会获得第三方地址或认证。"""
        # 虚构名称触发客户端四项兜底模板，不能把它当作原资格。使用同配置标识，仍只连独立本机环回。
        self.batch = project.Batch(binary, model, count)
        self.lanes = [_Lane(i + 1) for i in range(count)]
        self.ready = Barrier(count + 1, timeout=_LIMIT)
        self.release = Barrier(count + 1, timeout=_LIMIT)
        self.lock, self.stopped, self.error = Lock(), Event(), None
        self.cores = os.cpu_count()
        c.require(self.cores and self.cores > 0, 'CPU_COUNT')

    def abort(self, reason):
        """只保存首个固定错误码。唤醒尚未汇合的回调和取样线程，不重新发起原生请求。"""
        with self.lock:
            self.error = self.error or reason
        self.stopped.set()
        self.ready.abort()
        self.release.abort()

    def live(self):
        """只把已逐路验证并仍在等回复的本次独立进程算作同时活跃。相同句柄不能贡献两个名额。"""
        c.require(not self.stopped.is_set(), 'STOPPED')
        c.require(all(lane.arrived and not lane.released and lane.proc.poll() is None for lane in self.lanes),
                  'EARLY_EXIT')
        c.require(len({int(lane.proc._handle) for lane in self.lanes}) == len(self.lanes), 'REUSE')

    def arrive(self, lane, request):
        """按原题核对一次 POST。仅在登记跨路身份时持锁，等待窗口与资源取样时不占用登记锁。"""
        body, root, marker = request
        with self.lock:
            c.require(not self.stopped.is_set() and not lane.arrived and lane.proc is not None, 'DUPLICATE')
            self.batch._inspect(body, root, marker, self.batch.cases[lane.number - 1])
            c.require(lane.proc.poll() is None, 'EARLY_EXIT')
            lane.arrived = monotonic()
        # 等待全部原生请求和主线程，随后在同一回调里保持原请求，直到窗口及进程样本均采集完毕。
        self.ready.wait()
        self.release.wait()
        c.require(not self.stopped.is_set() and lane.proc.poll() is None, 'EARLY_EXIT')
        lane.released = monotonic()

    def run(self, lane):
        """一条原生临时回合只对应一道虚构题。回执、最终文本及正常退出全部匹配后才记结束。"""
        case = self.batch.cases[lane.number - 1]
        answer = c.encode(project.expected(case)).decode()
        client = _Client(project.CLIENT.version, project.CLIENT.digest, lane, self.stopped)

        def inspect(body, root, marker):
            """回调只在一次环回 POST 中执行。使用原预检的本机合成流，不把模拟用量写成实测数据。"""
            self.arrive(lane, (body, root, marker))
            return c.reply_stream(answer, self.batch.model, project.USAGE)

        try:
            # 线程池仍可能调度先前提交的其余路次。批次失败后不得再启动环回或创建新的临时运行目录。
            c.require(not self.stopped.is_set(), 'STOPPED')
            # 不调用业务提议与第三方发送器。原探针负责全新 HOME、独立环回、记忆核对和正常关管。
            result = c.native_probe((client, self.batch.binary), self.batch.model, self.batch._prompt(case), inspect)
            c.require(lane.released and result == answer and lane.proc.poll() == 0, 'FINAL')
            lane.completed = monotonic()
        except Exception as exc:
            # 失败可能含客户端原文和程序路径。只保留本机已知范围的拒绝原因，其余统一记核验失败。
            allowed = {'DUPLICATE', 'BINARY_CHANGED', 'CONTEXT_REUSE', 'CONTEXT_CHANGED', 'PROFILE',
                       'TURN_POLICY', 'TURN_SCOPE', 'NO_POST', 'EARLY_EXIT', 'FINAL', 'EXTRA_MESSAGE'}
            reason = str(exc) if type(exc) is ValueError else ''
            self.abort(reason if reason in allowed else 'CLIENT_UNVERIFIED')
            raise
        finally:
            # 若原探针在创建读线程或关闭标准输入时异常，仅兜底回收本次捕获的进程，绝不按名称处理。
            if lane.proc is not None and lane.proc.poll() is None:
                lane.proc.kill()
                lane.proc.wait(timeout=3)

    def snapshot(self):
        """按固定路次读取所有本次进程，前后均核实原请求还在等待，返回本轮取数结束时刻及计数器。"""
        try:
            self.live()
            values = [_read(lane.proc) for lane in self.lanes]
            self.live()
            return monotonic(), values
        except Exception:
            # 窗口回调可能仍在同步测量。取数失效应由本线程即时解除本组等待，不能等窗口返回再回收。
            self.abort('COUNTERS')
            raise

    def samples(self, start):
        """与窗口测量并行，约一秒预热后取基线和三次间隔读数。CPU 按实际间隔和全部逻辑核折算。"""
        rows = []
        for index in range(4):
            # 使用共同起点预定时刻，避免每次采样的耗时向后累积。故障可提前唤醒，不能补测。
            delay = max(0, start + (index + 1) * _INTERVAL - monotonic())
            c.require(not self.stopped.wait(delay), 'STOPPED')
            at, current = self.snapshot()
            # 首次只作基线。操作系统调度可能延后，读数必须按两次实际取数间隔换算。
            if index:
                elapsed = at - last
                processes = [_metric(i, value, previous[i][2], elapsed, self.cores) for i, value in enumerate(current)]
                rows.append(dict(相对毫秒=_ms(at - start), 间隔毫秒=_ms(elapsed), 进程=processes))
            last, previous = at, current
        return rows


def _metric(index, values, prior, elapsed, cores):
    """只记录路次、当前与峰值工作集、间隔内 CPU 耗时及折算占比，不暴露句柄或安装身份。"""
    current, peak, total = values
    c.require(total >= prior and elapsed > 0 and 0 < current <= peak, 'COUNTERS')
    cpu = (total - prior) / 10_000_000
    return dict(路次=index + 1, 工作集KiB=current // 1024, 峰值工作集KiB=peak // 1024,
                CPU毫秒=round(cpu * 1000, 3), CPU百分比=round(100 * cpu / elapsed / cores, 4))


def _collect(group, sample):
    """所有环回实收后只在调用线程执行一次窗口取样。返回值由宿主自行保管，不能写进客户端证据。"""
    started = monotonic()
    with ThreadPoolExecutor(max_workers=len(group.lanes) + 1) as pool:
        phase = 'START'
        try:
            workers = [pool.submit(group.run, lane) for lane in group.lanes]
            group.ready.wait()
            group.live()
            # 每次窗口测量都与同一批进程采样重叠，两者均完成才解开第二个汇合点。
            begin = monotonic()
            timer = pool.submit(group.samples, begin)
            phase = 'WINDOW_SAMPLE'
            sample()
            window = monotonic() - begin
            # 窗口回调可能早于最后一个采样点返回。仍要等齐三份数据并复核全部进程，再放行合成流。
            phase = 'COUNTERS'
            rows = timer.result(timeout=_LIMIT)
            group.live()
            group.release.wait()
            # 不能以三份测量已经取得代替原生回合终态或记忆、目录及退出核查。
            phase = 'FINISH'
            for worker in workers:
                worker.result()
        except BaseException:
            group.abort(phase)
            raise
    arrived = [lane.arrived for lane in group.lanes]
    done = [lane.completed for lane in group.lanes]
    # 首末进度使用整批同一时间基准。各路等待包含人为保留的观察区间，不能解释为生产队列等待。
    return dict(同时活跃数=len(group.lanes), 逻辑核数=group.cores, 首路实收毫秒=_ms(min(arrived) - started),
                末路实收毫秒=_ms(max(arrived) - started), 采样起点毫秒=_ms(begin - started), 窗口测量毫秒=_ms(window),
                首路完成毫秒=_ms(min(done) - started), 末路完成毫秒=_ms(max(done) - started),
                各路=[lane.report(started, max(arrived)) for lane in group.lanes], 抽样=rows,
                总毫秒=_ms(monotonic() - started))


def measure(binary, count, sample, *, model, enabled=False):
    """只接受指定程序、同批模型标识及同步采样函数。显式开启一或四路，整批成功才返回脱敏证据。"""
    c.require(enabled is True, 'DISABLED')
    c.require(type(count) is int and count in (1, 4) and callable(sample), 'OPTIONS')
    c.require(os.name == 'nt' and isinstance(binary, Path) and binary.is_absolute() and binary.name.lower() == 'codex.exe'
              and re.fullmatch(r'[A-Za-z]:\\[^:*?"<>|]+', str(binary)), 'BINARY')
    group = _Group(binary, count, model)
    try:
        return _collect(group, sample)
    except Exception:
        # 只向授权宿主交付固定原因。不能携带任一路的诊断、窗口返回值、程序路径或用户输入。
        raise ValueError(group.error or 'UNVERIFIED') from None
