"""T13 单批实装受限对照。只在手选期间守住已确认的新虚构文件和目录，不读取内容、不监听进程。"""
import os
import re
import stat
from contextlib import ExitStack
from pathlib import Path
from queue import SimpleQueue
from threading import Event, Thread
from time import monotonic, sleep

from .w20_history_boundary_native import calibrate, check, directory_lock, file_clock, watch


def _layout(folder, frame, since):
    """只解析首次握手后的本批槽位与物理编号。位置只能从固定目录和样本名构成，不接受路径或文件名。"""
    check(type(frame) is dict and set(frame) == {'boundary', 'slot', 'ids'} and frame['boundary'] == 'roots-boundary')
    slot, ids = frame['slot'], frame['ids']
    check(type(slot) is str and re.fullmatch('[A-Za-z0-9]{6}', slot))
    check(type(ids) is list and len(ids) == 11 and all(type(i) is str and re.fullmatch('[1-9][0-9]{0,19}', i) for i in ids))
    # 只有一批新建根，没有输入方可指定的历史目录或工作区名称。父目录先于子目录逐层检查。
    root = folder / ('bandi-org-' + slot)
    external = root / '外部历史'
    sources = [external / name for name in ('Mira', 'Orca', 'CLI')]
    files = [parent / name for parent in sources for name in ('旧记录.txt', '本轮虚构线程.jsonl')]
    check(len(set(ids)) == 11)
    items = []
    for index, path in enumerate([root, external, *sources, *files]):
        info = path.lstat()
        check(not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        # 同名旧文件、已有试验根、链接及交叉工作区均不能申请租约。出生时间取本轮发起后，时间不可信则整批失败。
        directory = index < 5
        check(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        check(str(info.st_ino) == ids[index] and info.st_birthtime_ns > since and path.resolve(strict=True) == path)
        items.append((path, info.st_ino, directory))
    return items[1:5], items[5:]


def _guard(items, ready, stop, complete):
    """专用线程独占本批句柄。仅轮询六个本地租约信号，任一中断或超时立即释放全部，不等窗口继续或应答。"""
    folders, files = items
    try:
        with ExitStack() as stack:
            for folder in folders:
                stack.enter_context(directory_lock(folder))
            # 收尾用 CancelIoEx 与真实通知竞速，只有六件都返回主动取消才可通过。
            signals = [watch(stack, item) for item in files]
            deadline = monotonic() + 250
            check(not any(signal() for signal in signals))
            ready.put(True)
            while not stop.wait(.005):
                check(monotonic() < deadline and not any(signal() for signal in signals))
        complete.set()
    except BaseException:
        # 异步访问与系统异常只报告未核实。不得把句柄、路径、线程异常或访问者信息带到实装报告。
        ready.put(False)


def _observe(items, action):
    """前后逐件校准真实只读打开，手选期间只允许一次 action。缺其中任意阶段的回执均不交给归档。"""
    directories, files = items
    check(len(directories) == 4 and len(files) == 6)
    for item in files:
        calibrate(item)
    ready, stop, complete = SimpleQueue(), Event(), Event()
    worker = Thread(target=_guard, args=(items, ready, stop, complete), daemon=True)
    worker.start()
    try:
        # 没有成功取得全部租约，不能通知 UI 进入手选。结束信号不提前发送，避免监测时间被缩短。
        check(ready.get(timeout=10) is True and worker.is_alive() and not complete.is_set())
        action()
    finally:
        stop.set()
        worker.join(10)
    check(not worker.is_alive() and complete.is_set())
    for item in files:
        calibrate(item)


def run(exchange, folder):
    """只在实装控制器调用。folder 是刚创建的批次根，exchange 只做一次绑定、手选和解除后的原件核对。"""
    release = Path(__file__).resolve().parents[1] / 'release'
    check(os.name == 'nt' and isinstance(folder, Path) and folder.parent == release)
    check(re.fullmatch('bandi-w20-[a-z0-9_]{8}', folder.name) and folder.resolve(strict=True) == folder)
    current = folder.lstat()
    check(stat.S_ISDIR(current.st_mode) and not current.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    # 成熟工作区及已有登记不存在才允许新样本。只检查此批新根中的两个固定标记，绝不枚举父目录。
    check(all(not os.path.lexists(folder / name) for name in ('.w20-created', 'workspace-w20.json')))
    # 即时建立夹具时，高精度时间可能晚于同一时刻的 NTFS 文件时间。先跨过一次文件时钟刻度再请求新建，
    # 仍严格拒绝当刻与更早创建的目录，不以放宽若干毫秒的方式接受旧样本。
    since, deadline = file_clock(), monotonic() + .25
    while file_clock() <= since:
        check(monotonic() < deadline)
        sleep(.001)
    frame = exchange({'scenario': 'w20', 'mode': 'roots-boundary'})

    def confirm():
        """校验请求前后均在同一物理批次，禁止在真实投递或工作区间重复利用上一次绑定。"""
        original = folder.lstat()
        check(not original.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT and os.path.samestat(current, original))
        return _layout(folder, frame, since)

    def select():
        """手选只允许一次。必须由窗口明确结束，断管和错帧即释放本次句柄，无重试。"""
        reply = exchange({'boundary': 'armed'})
        check(type(reply) is dict and reply == {'boundary': 'finished'})

    items = confirm()
    _observe(items, select)
    check(confirm() == items)
    # 解除后才让原脚本重新逐字核对六份内容。两组独立证据均不能换成系统零访问结论。
    result = exchange({'boundary': 'released', 'leases': 6, 'breaks': 0, 'positive': 12, 'conflicts': 8})
    check(type(result) is dict and result.get('场景') == 'T01' and result.get('来源') == '本机业务核对')
    return result
