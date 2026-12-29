"""T05 同版实装专用计时。只量请求写完和第一、末次实收，不增加工具、请求、许可或可见正文。"""
from dataclasses import replace
import os
from pathlib import Path
import re
import time


def _directory(root):
    """只认本次控制器独占的随机根，排除重定向。物理标记只在临时目录内校验，离开时一并回收。"""
    stat = root.lstat()
    if (not root.is_absolute() or not re.fullmatch(r'bandi-w20-t05-[a-z0-9_]{8}', root.name)
            or root.resolve(strict=True) != root or not root.is_dir() or not stat.st_ino):
        raise ValueError('TIMING_SCOPE')
    return f'T05:{stat.st_dev}:{stat.st_ino}'.encode('ascii')


def arm(root):
    """只允许父控制器在本批空根签发标记。单向观测两题，不能凭旧目录补计时。"""
    proof = _directory(root)
    if any(root.iterdir()):
        raise ValueError('TIMING_SCOPE')
    with (root / 'armed').open('xb') as ready:
        ready.write(proof)


def arm_stats(root):
    """父控制器在原 arm 后为单题另行启用分块诊断。延后导入，原双路测量不依赖额外模块。"""
    from .w20_stream_stats import arm_stats as enable
    enable(root)


def read_stats(root):
    """只在本批单题完整收尾后读取受限统计。无收尾、串批或换件只返回未知，不能拿零值冒充观察。"""
    from .w20_stream_stats import read_stats as collect
    return collect(root)


def _active(root):
    """重核当次临时根与标记。无门禁或换件后不再写观察数据，不中断原本应照常处理的合法问答。"""
    proof = _directory(root)
    file = root / 'armed'
    stat = file.lstat()
    if not file.is_file() or file.resolve(strict=True) != file or stat.st_nlink != 1 or stat.st_size != len(proof):
        raise ValueError('TIMING_SCOPE')
    # 旧逻辑只比较目录和标记文本，同内容替身会延续原观察。读取前后绑定句柄，发送与收尾还须是同一原件。
    with file.open('rb') as handle:
        if not os.path.samestat(stat, os.fstat(handle.fileno())) or handle.read(len(proof) + 1) != proof:
            raise ValueError('TIMING_SCOPE')
    end = file.lstat()
    if not os.path.samestat(stat, end) or end.st_nlink != 1 or end.st_mtime_ns != stat.st_mtime_ns or _directory(root) != proof:
        raise ValueError('TIMING_SCOPE')
    return proof, stat.st_dev, stat.st_ino, stat.st_mtime_ns


class Timing:
    """旁路只记标量。最大两次原生写完，任一异常标为未获有效观察，禁止为了补时点影响原生回执或重发。"""

    def __init__(self, root):
        """root 仅指当前配对的 TEMP 和 TMP。预置观察状态，在触发写完回调前不创建任何请求记录。"""
        self.root = root
        self.proof = _active(root)
        self.slot = None
        self.finished = False
        self.start = self.first = self.last = self.total = 0
        self.tick = self.delta = 0

    def written(self, size):
        """仅在原 POST 写完时记录墙钟和单调时钟，独占领取一个空位置。不等待另一题，不延迟实际回包。"""
        self.start = time.time_ns()
        self.tick = time.monotonic_ns()
        try:
            if self.slot is not None or type(size) is not int or size <= 0 or self.proof != _active(self.root):
                self.slot = None
                return
            # 两个宿主之间只通过独占创建划分先后。无可用位置就缺证，不复写前一个信号。
            for index in range(2):
                try:
                    with (self.root / f'sent{index}').open('xb') as handle:
                        handle.write(f'{self.start} {size}'.encode('ascii'))
                except FileExistsError:
                    continue
                self.slot = index
                return
        except (OSError, ValueError):
            self.slot = None

    def received(self, size):
        """按解包后实际分块长度累加。终点取最后一份非空分块到达宿主的时刻，不含解析、落库或界面延迟。"""
        self.last = time.time_ns()
        self.delta = time.monotonic_ns() - self.tick
        self.first = self.first or self.last
        self.total += size

    def finish(self):
        """原问答完整核对后写完本题并标记本次确实写入。旁路不能借用预存的收尾件补证。"""
        if self.slot is None or not 0 < self.start <= self.first <= self.last or not self.total:
            return
        try:
            if abs(self.last - self.start - self.delta) >= 32_000_000 or self.proof != _active(self.root):
                return
            with (self.root / f'read{self.slot}').open('xb') as handle:
                handle.write(f'{self.first} {self.last} {self.total}'.encode('ascii'))
            self.finished = True
        except (OSError, ValueError):
            # 实传已完成，取证失败只能令验收失去依据。不能截断已收回答，更不能让宿主再取一题。
            return


def instrument(watch, root):
    """仅适配普通问答原有的只读观察者。保留计时、预览和报错顺序，仅专用单题在原观察完成后附加数字取证。"""
    if watch.observe is None or watch.written is not None or watch.disconnect_first:
        return watch, None
    try:
        timing = Timing(root)
    except (OSError, ValueError):
        return watch, None

    def observe(chunk):
        """只把本次数据长度交给计时器。原始分块原样送回已有预览检查，不另存、不另转发。"""
        timing.received(len(chunk))
        return watch.observe(chunk)

    measured = replace(watch, written=timing.written, observe=observe)
    if os.path.lexists(root / 'stats-armed'):
        try:
            from .w20_stream_stats import attach
            return attach(measured, watch.observe, timing)
        except Exception:
            # 诊断不可用与原业务无关，不打印可能带目录或外部字段的异常。
            pass
    return measured, timing.finish


def local_watch(watch):
    """应用宿主仅在本机 Windows 的专用临时根启用。正常工作区、核验题和其他系统没有此观察。"""
    temp = os.environ.get('TEMP')
    if os.name != 'nt' or not temp or os.environ.get('TMP') != temp or not Path(temp).name.startswith('bandi-w20-t05-'):
        return watch, None
    return instrument(watch, Path(temp))
