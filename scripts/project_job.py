"""本轮 Windows 标准管道进程的生命周期。仅创建新进程，不接受已有 PID 或外部作业。"""
from contextlib import contextmanager
import ctypes as c
from ctypes.wintypes import BOOL, DWORD, HANDLE, LPCWSTR, LPVOID, LPWSTR, WORD
from inspect import signature
import os
import subprocess
import sys
from time import monotonic, sleep


class _Limits(c.Structure):
    """Windows 扩展作业限制。保留平台对齐，只设置关闭末个句柄时终止全组这一项。"""
    _fields_ = [('times', c.c_int64 * 2), ('flags', DWORD), ('working_set', c.c_size_t * 2),
                ('count', DWORD), ('affinity', c.c_size_t), ('classes', DWORD * 2),
                ('io', c.c_uint64 * 6), ('memory', c.c_size_t * 4)]


class _Accounting(c.Structure):
    """只从作业基本统计读活动进程数，含派生的工作进程，不读取进程清单。"""
    _fields_ = [('times', c.c_int64 * 4), ('faults', DWORD), ('total', DWORD),
                ('active', DWORD), ('terminated', DWORD)]


class _Startup(c.Structure):
    """STARTUPINFOEXW 的固定布局，标准句柄和创建时的两个属性均由宿主指定。"""
    _fields_ = [('size', DWORD), ('names', LPVOID * 3), ('layout', DWORD * 7), ('flags', DWORD),
                ('show', WORD), ('reserved', WORD), ('data', LPVOID), ('stdin', HANDLE),
                ('stdout', HANDLE), ('stderr', HANDLE), ('attributes', LPVOID)]


class _Created(c.Structure):
    """创建结果只保留给本次 Popen，线程句柄在创建后立即关闭。"""
    _fields_ = [('process', HANDLE), ('thread', HANDLE), ('pid', DWORD), ('tid', DWORD)]


if os.name == 'nt':
    _kernel = c.WinDLL('kernel32', use_last_error=True)

    def _api(name, args, result=BOOL):
        """为系统函数声明准确的指针宽度，避免 64 位作业和管道句柄被截断。"""
        call = getattr(_kernel, name)
        call.argtypes, call.restype = args, result
        return call

    _new = _api('CreateJobObjectW', [LPVOID, LPCWSTR], HANDLE)
    _set = _api('SetInformationJobObject', [HANDLE, DWORD, LPVOID, DWORD])
    _query = _api('QueryInformationJobObject', [HANDLE, DWORD, LPVOID, DWORD, LPVOID])
    _close = _api('CloseHandle', [HANDLE])
    _init = _api('InitializeProcThreadAttributeList', [LPVOID, DWORD, DWORD, c.POINTER(c.c_size_t)])
    _update = _api('UpdateProcThreadAttribute', [LPVOID, DWORD, c.c_size_t, LPVOID, c.c_size_t, LPVOID, LPVOID])
    _delete = _api('DeleteProcThreadAttributeList', [LPVOID], None)
    _create = _api('CreateProcessW', [LPCWSTR, LPWSTR, LPVOID, LPVOID, BOOL, DWORD, LPVOID, LPCWSTR,
                                      c.POINTER(_Startup), c.POINTER(_Created)])


def _checked(value):
    """系统拒绝或不支持时立即失败，禁止降级为未纳入作业的普通进程。"""
    if not value:
        raise c.WinError(c.get_last_error())
    return value


@contextmanager
def _attributes(job, handles):
    """把本轮作业和子进程的三个标准句柄原子传给 CreateProcessW，避免先运行再入组的窗口。"""
    size = c.c_size_t()
    # 第一次调用只询问两项属性所需的字节数，预期为 ERROR_INSUFFICIENT_BUFFER。
    if _init(None, 2, 0, c.byref(size)) or c.get_last_error() != 122 or not size.value:
        raise c.WinError(c.get_last_error())
    buffer = c.create_string_buffer(size.value)
    _checked(_init(buffer, 2, 0, c.byref(size)))
    try:
        # JOB_LIST 在创建时入组。HANDLE_LIST 仅继承管道与空错误流，不能把作业所有权传给子进程。
        jobs, pipes = (HANDLE * 1)(job), (HANDLE * 3)(*handles)
        for key, values in ((0x2000D, jobs), (0x20002, pipes)):
            _checked(_update(buffer, 0, key, values, c.sizeof(values), None, None))
        yield c.addressof(buffer)
    finally:
        _delete(buffer)


def _environment(env):
    """只编码调用方交付的最小环境。拒绝截断、重名与伪造字段，按 Windows 约定排序并以双空字符结尾。"""
    entries = {}
    for key, value in env.items():
        if not key or '=' in key or '\0' in key or '\0' in value or key.upper() in entries:
            raise ValueError('本轮环境字段无效')
        entries[key.upper()] = key + '=' + value
    return c.create_unicode_buffer('\0'.join(entries[key] for key in sorted(entries)) + '\0')


class _Process(subprocess.Popen):
    """复用 CPython 的二进制管道、等待和终止逻辑。只替换标准库尚未暴露作业属性的进程创建步骤。"""

    def __init__(self, job, args, env, cwd, discard):
        """冻结参数和工作环境。仅需退出码时在创建前把输出接到空设备，禁止先读出内容再丢弃。"""
        self._job = job
        stdout = subprocess.DEVNULL if discard else subprocess.PIPE
        super().__init__(args, env=env, cwd=cwd, stdin=subprocess.PIPE, stdout=stdout,
                         stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)

    def _execute_child(self, *params, **options):
        """按当前 CPython 调用签名提取已准备的管道。接口不匹配时在创建前失败，保留 Popen 异常回收。"""
        call = signature(subprocess.Popen._execute_child).bind(self, *params, **options).arguments
        pipes = tuple(call[key] for key in ('p2cread', 'p2cwrite', 'c2pread', 'c2pwrite', 'errread', 'errwrite'))
        handles = (pipes[0], pipes[3], pipes[5])
        try:
            # 仅子端三个句柄可继承。父端由 Popen 的 stdin、stdout 持有，不可加入白名单。
            with _attributes(self._job, handles) as attributes:
                startup = _Startup(size=c.sizeof(_Startup), flags=subprocess.STARTF_USESTDHANDLES,
                                   stdin=handles[0], stdout=handles[1], stderr=handles[2], attributes=attributes)
                self._start(call, startup)
        finally:
            # 即使创建失败也关闭父进程中多余的子端副本，否则最后一个工作进程退出后仍读不到 EOF。
            self._close_pipe_fds(*pipes)

    def _start(self, call, startup):
        """以绝对程序名、可写命令行、Unicode 独立环境和扩展属性创建，成功后只交还本轮子进程句柄。"""
        executable = call['args'][0]
        line = subprocess.list2cmdline(call['args'])
        sys.audit('subprocess.Popen', executable, line, call['cwd'], call['env'])
        result = _Created()
        # EXTENDED_STARTUPINFO_PRESENT 和 CREATE_UNICODE_ENVIRONMENT 都不可省略，创建失败不重试。
        flags = call['creationflags'] | 0x80000 | 0x400
        _checked(_create(executable, c.create_unicode_buffer(line), None, None, True, flags,
                         _environment(call['env']), call['cwd'], c.byref(startup), c.byref(result)))
        # 直接持有系统返回的句柄，等待和终止都由原生 Popen 完成，无需按可能重用的编号重新打开。
        self._handle = subprocess.Handle(result.process)
        self.pid, self._child_created = result.pid, True
        _checked(_close(result.thread))


class Job:
    """本轮宿主独占的匿名作业。允许顺序启动探测与 ACP，关闭时一并结束其派生进程。"""

    _handle = None

    def __enter__(self):
        """新建不可继承、无名称的作业。必须先设置 KILL_ON_JOB_CLOSE 才把启动入口交给调用方。"""
        if os.name != 'nt' or self._handle is not None:
            raise RuntimeError('需要独立的 Windows 作业')
        handle = _checked(_new(None, None))
        try:
            # JobObjectExtendedLimitInformation。禁止在设置未生效时交付失去回收保障的上下文。
            limits = _Limits(flags=0x2000)
            _checked(_set(handle, 9, c.byref(limits), c.sizeof(limits)))
        except BaseException:
            _close(handle)
            raise
        self._handle = handle
        return self

    def _active(self):
        """只允许上下文生存期内使用本作业，关闭后不尝试复用可能被系统重分配的句柄。"""
        if self._handle is None:
            raise RuntimeError('作业未打开或已经关闭')
        return self._handle

    def spawn(self, args, *, env, cwd, discard=False):
        """按显式环境和工作目录创建 Popen。登录状态只查退出码，discard 使标准输出也直接进入空设备。"""
        job = self._active()
        if not isinstance(args, (list, tuple)) or not args:
            raise ValueError('需要本轮程序参数')
        argv, directory = [os.fsdecode(arg) for arg in args], os.fsdecode(cwd)
        # 防止相对路径、嵌入空字符使实际启动目标偏离宿主已核对的程序。
        if not os.path.isabs(argv[0]) or not os.path.isabs(directory) or any('\0' in arg for arg in [*argv, directory]):
            raise ValueError('需要完整程序和工作目录')
        return _Process(job, argv, dict(env), directory, discard)

    def idle(self):
        """仅在本作业活动数归零时返回真。给退出计数极短的同步时间，超时仍有成员则返回假。"""
        info = _Accounting()
        # Windows 常在 wait 返回数毫秒后才扣减活动数。立即断言会误拒下一阶段，仅复查统计，不重发命令。
        deadline = monotonic() + 0.1
        while True:
            _checked(_query(self._active(), 1, c.byref(info), c.sizeof(info), None))
            if not info.active:
                return True
            # 对长时间停留的工作进程只报告忙碌，交由上下文决定是否结束本组。
            if monotonic() >= deadline:
                return False
            sleep(0.005)

    def __exit__(self, *_):
        """正常与异常退出都关闭宿主持有的唯一作业句柄，由 Windows 终止剩余成员，不按进程号清理。"""
        handle, self._handle = self._active(), None
        _checked(_close(handle))
