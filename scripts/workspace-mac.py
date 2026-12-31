"""T06 macOS 采集器。仅通过主控匿名管道登记同一父进程下的本轮应用。"""
import ctypes as ct
import errno
import json
import os
import select
import sys
from collections import Counter
from time import monotonic_ns, time_ns

lib = ct.CDLL('/usr/lib/libproc.dylib', use_errno=True)
period = 100_000_000


# Darwin 64 位 sys/proc_info.h。一次 PROC_PIDTASKALLINFO 同取出生、父项与计数，
# 避免在两个独立查询间把新 PID 的 RSS 接在旧身份上。其余字段只作布局填充。
class Task(ct.Structure):
    _fields_ = [('flags', ct.c_uint32 * 3), ('pid', ct.c_uint32), ('parent', ct.c_uint32),
                ('unused', ct.c_byte * 100), ('sec', ct.c_uint64), ('usec', ct.c_uint64),
                ('virtual', ct.c_uint64), ('rss', ct.c_uint64), ('user', ct.c_uint64),
                ('system', ct.c_uint64), ('tail', ct.c_byte * 64)]

    @property
    def birth(self):
        return self.sec * 1_000_000 + self.usec


def read(pid):
    task = Task()
    ct.set_errno(0)
    size = lib.proc_pidinfo(pid, 2, 0, ct.byref(task), ct.sizeof(task))
    if size != ct.sizeof(task) or task.pid != pid or not task.birth:
        raise OSError(ct.get_errno(), 'task')
    return task


def children(pid):
    # PROC_PPID_ONLY 返回字节数。满缓冲区不能证明枚举完整。
    buffer = (ct.c_int * 4096)()
    ct.set_errno(0)
    size = lib.proc_listpids(6, pid, buffer, ct.sizeof(buffer))
    if size < 0 or size >= ct.sizeof(buffer) or size % 4 or (not size and ct.get_errno()):
        raise OSError(ct.get_errno(), 'list')
    return buffer[:size // 4]


class Family:
    def __init__(self, bindings):
        self.roles = dict(bindings)
        self.browser, = [pid for pid, role in bindings if role == 'Browser']
        browser = read(self.browser)
        if browser.parent != os.getppid():
            raise ValueError('root')
        self.bound = {self.browser: browser.birth}
        self.known = {}
        self.roots = []
        self.sequence = 0

    def take(self):
        before = time_ns()
        rows, seen, errors = [], set(), Counter()

        def visit(pid, parent=None, orphan=False):
            if pid in seen:
                errors['duplicate'] += 1
                return
            seen.add(pid)
            try:
                task = read(pid)
            except OSError as exc:
                if orphan and pid not in self.roles and exc.errno == errno.ESRCH:
                    # 前帧已见、本帧不在树内且核实退出。成员更替由相邻帧判定。
                    del self.known[pid]
                else:
                    errors['vanished' if exc.errno == errno.ESRCH else 'read'] += 1
                return
            if pid in self.roles and self.bound.setdefault(pid, task.birth) != task.birth:
                errors['identity'] += 1
                return
            if parent and (task.parent != parent.pid or task.birth < parent.birth):
                errors['parent'] += 1
                return
            prior = self.known.get(pid)
            if prior and task.birth != prior[0]:
                errors['identity'] += 1
                if orphan or pid in self.roles:
                    return
                prior = None
            if prior:
                birth, index, role, branch, peak, original_parent = prior
                if task.parent != original_parent and (not orphan or role != 'child'):
                    errors['parent'] += 1
            else:
                index, birth, peak = self.sequence, task.birth, 0
                self.sequence += 1
                role, branch = self.roles.get(pid, 'other'), None
                if parent:
                    parent_role, branch = self.known[parent.pid][2:4]
                    if parent_role == 'service':
                        role, branch = 'client', index
                        self.roots.append([index, pid, birth / 1000])
                    elif branch is not None:
                        role = 'child'
            rss = task.rss // 1024
            if not rss:
                errors['empty'] += 1
            peak = max(peak, rss)
            self.known[pid] = (birth, index, role, branch, peak, prior[5] if prior else task.parent)
            rows.append([index, role, branch, rss, peak, (task.user + task.system) // 100])
            try:
                for child in children(pid):
                    visit(child, task)
            except OSError:
                errors['enumerate'] += 1

        visit(self.browser)
        # 仍在运行的孤儿保留原匿名号和归属，也继续发现新后代。
        for pid in list(self.known):
            if pid not in seen:
                visit(pid, orphan=True)
        if not self.roles.keys() <= seen:
            errors['binding'] += 1
        stamp = monotonic_ns()
        return [before / 1e6, time_ns() / 1e6, stamp, sum(errors.values()), rows, errors]


def serve():
    family = Family(json.loads(sys.stdin.readline()))
    first = family.take()
    if first[3] or not family.roles.keys() <= family.known.keys():
        raise ValueError('incomplete')
    frames = []
    start = monotonic_ns()
    target = start + period
    skipped = 0
    while not select.select([sys.stdin], [], [], max(0, target - monotonic_ns()) / 1e9)[0]:
        frame = family.take()
        frame[2] -= start
        frame.append((target - start) // period)
        frames.append(frame)
        if len(frames) == 10:
            print('ready', flush=True)
        target += period
        now = monotonic_ns()
        if now >= target:
            missed = (now - target) // period + 1
            skipped += missed
            target += missed * period
    if sys.stdin.readline() == 'stop\n':
        print(json.dumps(dict(cores=os.cpu_count(), frames=frames, roots=family.roots, skipped=skipped)))


if __name__ == '__main__':
    serve()
