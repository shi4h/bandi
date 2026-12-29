"""第三阶段 Windows 实窗进程计数。只观察本次主控所启动的 Electron 树，绝不打开同名客户端或终止任何进程。"""
import ctypes as ct
from ctypes.wintypes import BOOL, DWORD, HANDLE, LONG, WCHAR
import json
import os
from pathlib import Path
import sys
from time import perf_counter_ns

# 通过 -I -S 启动，仅加入当前开发仓根目录，复用 W19 原句柄的工作集、峰值和 CPU 计数读取。
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.win_client_load import _read, _kernel, _times


class Entry(ct.Structure):
    """进程快照只取父子关系。只有本地服务的直属子程序需要用文件名区分客户端与辅助项。"""
    _fields_ = [('size', DWORD), ('used', DWORD), ('number', DWORD), ('heap', ct.c_size_t),
                ('module', DWORD), ('threads', DWORD), ('parent', DWORD), ('priority', LONG),
                ('flags', DWORD), ('name', WCHAR * 260)]


def api(name, result, *types):
    """约束系统调用签名，特别是 x64 原句柄不能经隐式整数截断。"""
    fn = getattr(_kernel, name)
    fn.restype, fn.argtypes = result, types
    return fn


snapshot = api('CreateToolhelp32Snapshot', HANDLE, DWORD, DWORD)
first = api('Process32FirstW', BOOL, HANDLE, ct.POINTER(Entry))
more = api('Process32NextW', BOOL, HANDLE, ct.POINTER(Entry))
opened = api('OpenProcess', HANDLE, DWORD, BOOL, DWORD)
wait = api('WaitForSingleObject', DWORD, HANDLE, DWORD)
close = api('CloseHandle', BOOL, HANDLE)
clients = {'codex.exe': 'Codex', 'agy.exe': 'Antigravity', 'node.exe': 'Node'}
roles = {'Browser', 'Tab', 'GPU', 'network', 'service', 'utility', 'launcher'}


def need(ok):
    """故障仅回传固定错误，不给控制台带入路径、名称、标识或系统返回的原文。"""
    if not ok:
        raise ValueError('COUNTERS')


def edges(service):
    """只暂存本次快照的进程号关系。命令行、登录账户、窗口名称和文件路径不参与取数。"""
    token = snapshot(2, 0)
    need(token and token != HANDLE(-1).value)
    try:
        item, result = Entry(size=ct.sizeof(Entry)), {}
        need(first(token, ct.byref(item)))
        while True:
            # 客户端只认本服务直接派生的固定入口，未核的宿主子进程也参与总工作集，另行列示。
            label = clients.get(item.name.lower()) if item.parent == service else None
            result[item.number] = item.parent, label
            if not more(token, ct.byref(item)):
                need(ct.get_last_error() == 18)
                return result
    finally:
        close(token)


class Counter:
    """每个受测成员在首次确认归属后一直保留原句柄，退出不按可能复用的进程号补开。"""

    def __init__(self, number, parent, role, index):
        """只请求等待和受限计数权限。子项必须在父项存活期间创建，禁止旧编号串到另一进程树。"""
        self._handle = opened(0x100000 | 0x1000, False, number)
        need(self._handle)
        try:
            self.created, _ = self.lifetime()
            if parent:
                start, end = parent.lifetime()
                need(start <= self.created and (not end or self.created <= end))
            # 进程索引只在这一批内有效。客户端后代归并到本次根，不从分工顺序推断客户端任务号。
            self.index, self.role = index, role
            self.branch = index if role in clients.values() else (parent.branch if parent else None)
        except Exception:
            close(self._handle)
            raise

    def lifetime(self):
        """复用 W19 FILETIME 类型。创建与退出时点仅在本进程内作亲缘验证，不进入归档。"""
        begin, end, kernel, user = (ct.c_uint64() for _ in range(4))
        need(_times(self._handle, ct.byref(begin), ct.byref(end), ct.byref(kernel), ct.byref(user)))
        return begin.value, end.value

    def poll(self):
        """非阻塞地判断原句柄是否退出。查询失败和进程已退是不同事实。"""
        state = wait(self._handle, 0)
        need(state in (0, 258))
        return None if state == 258 else 0

    def sample(self):
        """读取当前字节和累计 CPU 时钟。首点不创造零用量，差值由控制器在同一快照序列中求取。"""
        current, peak, ticks = _read(self)
        return [self.index, self.role, self.branch, current // 1024, peak // 1024, ticks]


class Family:
    """本机主控与 Electron 主进程和取样器同属一个直接父进程。除该实例及其后代外无法请求任意计数。"""

    def __init__(self, bindings):
        """只接受经 Electron app.getAppMetrics 定位的一组新窗口，不依靠程序名全机搜索。"""
        need(isinstance(bindings, list) and 3 <= len(bindings) <= 64)
        need(all(type(p) is int and p > 0 and r in roles for p, r in bindings))
        self.bindings = dict(bindings)
        need(len(self.bindings) == len(bindings))
        # 本工作台只有一个主进程和服务。分属不同父项的号即使名称相同也不能进入档案。
        self.browser, = [p for p, r in bindings if r == 'Browser']
        # Windows 自动化驱动有时先开独立启动器。仅本次主控持有的启动器能作父项，不将其计入应用预算。
        launchers = [p for p, r in bindings if r == 'launcher']
        need(len(launchers) <= 1)
        self.root = launchers[0] if launchers else self.browser
        self.service, = [p for p, r in bindings if r == 'service']
        need('Tab' in self.bindings.values())
        self.known, self.failures = {}, 0
        self.start = perf_counter_ns()

    def discover(self):
        """在每一帧重新发现后代。间隔内生灭的进程可能无法观察，不能据此声称整机无其他客户端。"""
        tree = edges(self.service if self.known else None)
        if not self.known:
            need(tree[self.root][0] == os.getppid() and self.root != os.getpid())
            need(self.root == self.browser or tree[self.browser][0] == self.root)
            self.known[self.root] = Counter(self.root, None, self.bindings[self.root], 1)
        # 从在册父项逐层扩展，迟发现的孤儿也须凭保留句柄核对时间。与本应用无关的编号不打开。
        remaining = set(tree) - self.known.keys()
        while additions := [p for p in remaining if tree[p][0] in self.known
                            and (tree[p][0] != self.root or self.root == self.browser or p == self.browser)]:
            for number in additions:
                parent_number, client = tree[number]
                parent = self.known[parent_number]
                role = self.bindings.get(number) or client or ('child' if parent.branch else 'other')
                try:
                    self.known[number] = Counter(number, parent, role, len(self.known) + 1)
                except Exception:
                    # 即将退出或拒绝计数都不能补作零值。继续核查同窗其他进程，失败计入本次覆盖风险。
                    self.failures += 1
            remaining.difference_update(additions)

    def take(self, residual=False):
        """一帧中全部计数使用同一单调时钟，保留枚举及读取耗时，退出检查只列原树尚未回收的角色。"""
        before = self.failures
        self.discover()
        start = perf_counter_ns()
        data = []
        for node in self.known.values():
            if node.poll() is not None:
                continue
            # 退出检查也只看等待状态。进程已终止时保留的内核对象不算占用或存活。
            try:
                data.append(node.role if residual else node.sample())
            except Exception:
                self.failures += 1
        end = perf_counter_ns()
        return dict(rows=data, timeNs=end - self.start, spanNs=end - start, errors=self.failures - before,
                    totalErrors=self.failures, observed=len(self.known), cores=os.cpu_count())

    def release(self):
        """只关闭自身计数句柄，不向应用或服务发送中断、不调用任务终止工具。"""
        for node in self.known.values():
            close(node._handle)


def serve():
    """通过匿名父子管道依次取数，父进程退出时结束。无网络、窗口接管和通用命令入口。"""
    need(os.name == 'nt' and len(sys.argv) == 1)
    family = Family(json.loads(sys.stdin.readline()))
    try:
        family.discover()
        need(set(family.bindings) <= family.known.keys() and not family.failures)
        for line in sys.stdin:
            command = line.strip()
            need(command in ('take', 'left'))
            print(json.dumps(family.take(command == 'left'), allow_nan=False), flush=True)
    finally:
        family.release()


if __name__ == '__main__':
    try:
        serve()
    except Exception:
        print('null', flush=True)
        sys.exit(1)
