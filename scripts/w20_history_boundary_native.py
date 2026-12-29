"""T13 本机文件租约和目录共享校准。只操作调用方已核实的当批虚构对象，从不追踪访问方或其他位置。"""
import ctypes as c
import os
from contextlib import contextmanager
from threading import Thread


def check(ok):
    """任何平台差异、未知系统错误或未完成的异步操作均停止，调用方只能取得固定失败码。"""
    if not ok:
        raise ValueError('HISTORY_BOUNDARY')


class _Async(c.Structure):
    """Windows OVERLAPPED 的原生布局。异步通知完成前必须同时持有该结构、事件及输入输出缓冲区。"""
    _fields_ = [('internal', c.c_size_t), ('high', c.c_size_t), ('offset', c.c_uint64), ('event', c.c_void_p)]


class _Info(c.Structure):
    """BY_HANDLE_FILE_INFORMATION 以 DWORD 保存时间与文件号，用于拒绝路径复查后被替换的已开句柄。"""
    _fields_ = [('attrs', c.c_uint32), ('times', c.c_uint32 * 6), ('volume', c.c_uint32),
                ('size', c.c_uint32 * 2), ('links', c.c_uint32), ('high', c.c_uint32), ('low', c.c_uint32)]


def _system():
    """只允许 64 位 Windows 内核接口。仅打开文件或目录，不修改权限、审计、全局服务或文件内容。"""
    check(os.name == 'nt' and c.sizeof(c.c_void_p) == 8)
    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.restype = kernel.CreateEventW.restype = c.c_void_p
    kernel.WaitForSingleObject.restype = c.c_uint32
    return kernel


def _close(handle):
    """只释放本次持有的内核句柄，关闭失败也不能把该批标成已完成。"""
    check(_system().CloseHandle(handle))


def file_clock():
    """读取与 NTFS 创建时间同粒度的系统时钟，返回自 Unix 纪元起的纳秒值，不查询文件、进程或历史。"""
    stamp = c.c_uint64()
    _system().GetSystemTimeAsFileTime(c.byref(stamp))
    return (stamp.value - 116444736000000000) * 100


def _opened(item, *, exclusive=False, asynchronous=False, denied=False):
    """按既验证的对象和编号打开原件。目录只请求列举权，文件只有读取权；反例只认共享冲突 32。"""
    path, number, directory = item
    check(not exclusive or directory)
    # OPEN_EXISTING + OPEN_REPARSE_POINT 保持原件及不跟随末级链接。目录打开需要 BACKUP_SEMANTICS，不申请特权。
    kernel = _system()
    flags = 0x00200000 | (0x02000000 if directory else 0) | (0x40000000 if asynchronous else 0)
    access = 1 if directory else 0x80000000
    handle = c.c_void_p(kernel.CreateFileW(str(path), access, 0 if exclusive else 7, None, 3, flags, None))
    if handle.value == c.c_void_p(-1).value:
        check(denied and c.get_last_error() == 32)
        return None
    try:
        # 查询失败、缺件、权限不足和意外成功均不能冒充共享锁起效。只对本次文件比较编号。
        info = _Info()
        check(not denied and kernel.GetFileInformationByHandle(handle, c.byref(info)))
        check(not info.attrs & 0x400 and bool(info.attrs & 0x10) == directory)
        check((info.high << 32 | info.low) == number and (directory or info.links == 1))
        return handle
    except BaseException:
        _close(handle)
        raise


@contextmanager
def directory_lock(item):
    """对当批虚构目录保留一个不共享的列目录句柄。前后实查另一次列目录打开，缺少任一共享冲突均失败。"""
    check(item[2])
    handle = _opened(item, exclusive=True)
    try:
        _opened(item, denied=True)
        yield
        _opened(item, denied=True)
    finally:
        _close(handle)
    # 解锁后必须可以按原编号再次正常打开，避免把路径丢失或持续不可访问误判为隔离。
    _close(_opened(item))


class _Lease:
    """每个只读文件句柄请求独立的 RW 缓存租约。RW 是缓存级别，不给句柄写权限或目录监控能力。"""
    def __init__(self, item):
        """仅向已核实普通文件发出 FSCTL_REQUEST_OPLOCK。只有系统返回异步挂起才进入观察。"""
        check(not item[2])
        self.kernel = _system()
        self.io = _Async()
        self.input = (c.c_uint32 * 3)(1 | 12 << 16, 5, 1)
        self.output = (c.c_uint32 * 6)()
        self.done = c.c_uint32()
        # 单独事件只属于当前一个内核请求。未能取得原级别时不降级成只在写入时触发的租约。
        self.file = _opened(item, asynchronous=True)
        try:
            self.event = c.c_void_p(self.kernel.CreateEventW(None, 1, 0, None))
            check(self.event.value)
            self.io.event = self.event.value
            # 0x90240 为文件系统的请求租约控制码。要求 PENDING，独占活跃期从此开始。
            success = self.kernel.DeviceIoControl(self.file, 0x90240, c.byref(self.input), 12,
                                                   c.byref(self.output), 24, c.byref(self.done), c.byref(self.io))
            check(not success and c.get_last_error() == 997)
        except BaseException:
            _close(self.file)
            if self.event.value:
                _close(self.event)
            raise

    def triggered(self, wait=0):
        """以毫秒 wait 等待本件事件，信号和超时之外的状态不可归为无访问。"""
        status = self.kernel.WaitForSingleObject(self.event, wait)
        check(status in (0, 258))
        return status == 0

    def finish(self, *, positive=False):
        """释放前核对通知。正式组只认主动取消的 995，正控须观察到 RW 因另一个只读打开降至 R。"""
        try:
            # 取消和真实冲突可能竞态。无论哪方先完成都须收回 OVERLAPPED，非主动取消一律不能给无中断结论。
            cancelled = self.kernel.CancelIoEx(self.file, c.byref(self.io))
            done = self.kernel.GetOverlappedResult(self.file, c.byref(self.io), c.byref(self.done), 1)
            if positive:
                check(done and self.done.value == 24 and list(self.output)[:4] == [1 | 24 << 16, 5, 1, 1])
            else:
                check(cancelled and not done and c.get_last_error() == 995)
        finally:
            # 直接关闭自己的文件句柄即放行等待中的打开，绝不尝试停止、查询或复位访问者。
            try:
                _close(self.file)
            finally:
                _close(self.event)


def watch(stack, item):
    """在同一个 ExitStack 留下单件回收责任，返回只检查本句柄异步信号的函数。"""
    lease = _Lease(item)
    stack.callback(lease.finish)
    return lease.triggered


def calibrate(item):
    """一次主动正控只打开当前已核实文件，不取正文。必须看到特定降级通知及另一只读打开正常返回。"""
    opened = []

    def reader():
        """本机专用正控与观察端使用相同物理编号。任何拒绝都不能替代真实收到降级通知。"""
        try:
            _close(_opened(item))
            opened.append(True)
        except Exception:
            opened.append(False)

    thread = Thread(target=reader, daemon=True)
    lease = _Lease(item)
    try:
        thread.start()
        check(lease.triggered(2000))
    finally:
        # 释放后才允许原打开继续。即使系统不支持或等待超时，也不能把本次租约留给正式阶段。
        try:
            lease.finish(positive=True)
        finally:
            if thread.ident is not None:
                thread.join(2)
    check(opened == [True] and not thread.is_alive())
