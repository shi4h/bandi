"""独立复跑 W20 无调试入口。仅 --without-git 可选，单独核实本批子进程没有检出 Git 的启动结果。"""
from contextlib import closing
import ctypes as c
from ctypes import wintypes as w
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
from tempfile import mkdtemp
from time import monotonic, sleep

from . import w20_budget, w20_desk
from .codex_probe import _unique, require


ROOT = w20_desk.trial.ROOT
APP = 'BandiW20Candidate8'
LAUNCHER = ROOT / 'scripts' / 'w20-desk.mjs'
STATE = ROOT / 'scripts' / 'win-accept-state.mjs'
GIT_TOOLS = ROOT / 'scripts' / 'file-tools.mjs'
MARKER = '.w20-created'
INDEX = 'workspace-w20.json'
FILE = 'bandi-p3-review.sqlite'
NO_OUTPUT = dict(stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)


def _identity(path, file=False):
    """取固定原件的卷号、编号、创建时刻。拒绝重定向、同名替换和多硬链文件，身份只在本批内存中比较。"""
    require(path.is_absolute() and not path.is_symlink() and not path.is_junction()
            and path.resolve(strict=True) == path, 'ORIGINAL')
    info = path.stat()
    require(info.st_ino > 0 and (path.is_file() and info.st_nlink == 1 if file else path.is_dir()), 'ORIGINAL')
    return info.st_dev, info.st_ino, info.st_birthtime_ns


def _registration(parent):
    """仅接受本次首次启动刚登记的一个短目录号。由固定文件名推导资料库，禁止传入旧库或扫描相邻工作区。"""
    marker, index = parent / MARKER, parent / INDEX
    stamp = (_identity(parent), _identity(marker), _identity(index, True))
    require(not any(marker.iterdir()) and index.stat().st_size <= 300, 'MARKER')
    raw = index.read_bytes()
    row = json.loads(raw.decode('utf8'), object_pairs_hook=_unique)
    require(set(row) == {'folder', 'version', 'seal'} and type(row['version']) is int and row['version'] == 1,
            'INDEX')
    require(re.fullmatch(r'bandi-org-[a-zA-Z0-9]{6}', row['folder'])
            and re.fullmatch(r'[0-9a-f]{64}', row['seal']), 'INDEX')
    # 不读取启动随机号。只接受一个已登记根和其中唯一的交付库，拒绝额外样本或混入另一类业务库。
    roots = [entry for entry in parent.iterdir() if entry.name.startswith('bandi-org-')]
    base = parent / row['folder']
    require(roots == [base], 'ROOT_COUNT')
    profile = base / 'profile'
    anchors = [_identity(path) for path in (base, profile, base / '商城研发', base / '虚构资料', base / '文档导出')]
    database = profile / FILE
    require([entry for entry in profile.glob('bandi-*.sqlite')] == [database], 'DB_COUNT')
    return database, (stamp, raw, anchors, _identity(database, True))


def _empty(database):
    """只在本批程序完全正常退出后只读查新库。检查标识、完整性与发送及工作计数，不提取任何对话、配置或身份。"""
    require(not any(os.path.lexists(str(database) + end) for end in ('-wal', '-shm', '-journal')), 'DB_SIDECAR')
    require(not os.path.lexists(database.parent / 'meter.jsonl'), 'TRANSPORT')
    with database.open('rb') as handle:
        header = handle.read(100)
    require(len(header) == 100 and header[:16] == b'SQLite format 3\0' and header[68:72] == b'BDR3'
            and header[60:64] == b'\0\0\0\1', 'DB_HEADER')
    # immutable 只用于已无活跃进程且无附属日志的本次库。只读连接不建立索引、恢复日志或修复数据。
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro&immutable=1', uri=True)) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        require(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
                and db.execute('PRAGMA foreign_key_check').fetchone() is None, 'DB_INTEGRITY')
        # 恢复曾经空白的两条默认会话，任何受理、投递、生成、审批或队列占用都不能算作纯启动。
        require(db.execute('SELECT count(*) FROM chats').fetchone() == (2,), 'CHATS')
        tables = ('attempts', 'organization_answers', 'local_tasks', 'task_runs', 'queue_items', 'queue_attempts',
                  'queue_calls', 'plan_versions', 'lead_tasks', 'auth_actions', 'review_tasks', 'org_resources')
        for table in tables:
            require(db.execute('SELECT count(*) FROM ' + table).fetchone() == (0,), 'ACTIVITY')


def _candidate(node, env):
    """调用仓内只读登记器核实第八候选。只返回固定摘要与脱敏登记，拒绝同版号的其他产品和安装目录。"""
    _identity(STATE, True)
    clean = {key: value for key, value in env.items() if key != 'BANDI_CODEX_RUNTIME'}
    result = subprocess.run([node, STATE, '--w20-r8'], cwd=ROOT, env=clean, stdout=subprocess.PIPE, **NO_OUTPUT)
    require(result.returncode == 0 and len(result.stdout) <= 4096, 'REGISTRATION')
    state = json.loads(result.stdout.decode('utf8'), object_pairs_hook=_unique)
    # 版本相同不足以区分本批与已装旧包。只接受核验器的精确字段集，不把附加位置或标识带入记录。
    require(isinstance(state, dict) and set(state) == {'产品', '版本', '安装位置', '当前用户', '产品状态',
                                                       '本地功能状态', '组件标记', '文件数', '总字节'}, 'REGISTRATION')
    require(state['产品'] == 'Bandi W20 Candidate 8' and state['安装位置'] == 'LocalAppDataFolder/' + APP
            and state['版本'] == '0.1.0' and state['当前用户'] is True, 'REGISTRATION')
    # 排除布尔值冒充整数，限本用户当前安装且本地功能可用的产品。
    require(all(type(state[name]) is int for name in ('产品状态', '本地功能状态', '组件标记', '文件数', '总字节'))
            and state['产品状态'] == 5 and state['本地功能状态'] == 3 and state['总字节'] > 0
            and 0 < state['组件标记'] == state['文件数'] <= 1024, 'REGISTRATION')
    # 即使同一文件内另有旧版冻结声明，也只允许当前第八包及其同批清单签发本机启动资格。
    return w20_budget._registered(eighth=True), state


class _Job:
    """本批专用 Windows 作业对象。只跟踪刚启动的控制器及其子进程，未设置关闭时终止、权限提升或调试标记。"""

    def __init__(self, executable):
        """绑定候选主程序原件与 64 位系统接口。原生句柄按指针宽度传递，避免截断后命中错误的窗口。"""
        self.executable = executable
        self.file = _identity(executable, True)
        kernel, self.user = c.WinDLL('kernel32', use_last_error=True), c.WinDLL('user32', use_last_error=True)
        self.close = _api(kernel.CloseHandle, w.BOOL, w.HANDLE)
        self.assign = _api(kernel.AssignProcessToJobObject, w.BOOL, w.HANDLE, w.HANDLE)
        # 查询作业成员与映像只需读取权限，不索取进程写入、调试或终止权。
        self.query = _api(kernel.QueryInformationJobObject, w.BOOL, w.HANDLE, c.c_int, w.LPVOID, w.DWORD, w.LPVOID)
        self.open = _api(kernel.OpenProcess, w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
        self.belongs = _api(kernel.IsProcessInJob, w.BOOL, w.HANDLE, w.HANDLE, c.POINTER(w.BOOL))
        self.path = _api(kernel.QueryFullProcessImageNameW, w.BOOL, w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD))
        # 全部非本批进程的窗口仅比对 PID，不读取其标题、控件或任何界面内容。
        self.pid = _api(self.user.GetWindowThreadProcessId, w.DWORD, w.HWND, c.POINTER(w.DWORD))
        self.visible = _api(self.user.IsWindowVisible, w.BOOL, w.HWND)
        self.owner = _api(self.user.GetWindow, w.HWND, w.HWND, w.UINT)
        self.text = _api(self.user.GetWindowTextW, c.c_int, w.HWND, w.LPWSTR, c.c_int)
        self.class_name = _api(self.user.GetClassNameW, c.c_int, w.HWND, w.LPWSTR, c.c_int)
        self.post = _api(self.user.PostMessageW, w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
        self.callback = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
        self.enumerate = _api(self.user.EnumWindows, w.BOOL, self.callback, w.LPARAM)
        # 匿名作业不能加入已有的用户程序。默认关闭句柄只释放观察者，不终止活动进程。
        self.handle = _api(kernel.CreateJobObjectW, w.HANDLE, w.LPVOID, w.LPCWSTR)(None, None)
        require(self.handle, 'JOB')

    def start(self, node, env):
        """与正式入口相同的无参数命令。只将本次新进程的创建句柄加入作业，未能登记时绝不按名称寻找替代窗口。"""
        # 与正式启动器一样只准备手动通道。观察者只答启动握手，不运行任何提议或客户端，意外请求必须使本组失败。
        launch_env = dict(env, BANDI_W20_OPERATOR='1')
        child = subprocess.Popen([node, LAUNCHER], cwd=ROOT, env=launch_env, stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        require(self.assign(self.handle, int(child._handle)), 'JOB_ASSIGN')
        require(child.pid in self.members(), 'JOB_ASSIGN')
        frame = b'{"scenario":"workbench","mode":"manual"}\n'
        require(child.stdin.write(frame) == len(frame), 'START_PIPE')
        child.stdin.flush()
        return child

    def members(self):
        """只取这个匿名作业的活动 PID。上限仅防结果截断，容量不足即中断，不回退到全机应用列表。"""
        size = 128
        buffer = c.create_string_buffer(8 + size * c.sizeof(c.c_size_t))
        require(self.query(self.handle, 3, buffer, c.sizeof(buffer), None), 'JOB_QUERY')
        count = w.DWORD.from_buffer(buffer, 4).value
        require(count <= size, 'JOB_QUERY')
        return set((c.c_size_t * count).from_buffer(buffer, 8))

    def windows(self):
        """只筛本次作业可见顶层窗。获得 PID 后再核进程句柄和主窗，不凭同名标题接管其他窗口。"""
        members, found = self.members(), []

        @self.callback
        def collect(hwnd, _):
            """原生回调只取窗口归属。非本作业 PID 不查询内容，回调不发消息。"""
            number = w.DWORD()
            if self.pid(hwnd, c.byref(number)) and number.value in members and self.visible(hwnd):
                found.append((number.value, hwnd))
            return True

        require(self.enumerate(collect, 0), 'WINDOW_LIST')
        require(len(found) <= 1, 'MULTIPLE_WINDOWS')
        return found[0] if found else None

    def bind(self, target):
        """固定可见主窗进程句柄至正常退出。核查本作业、程序绝对位置和物理原件，防止 PID 回收或同名误判。"""
        pid, _ = target
        handle = self.open(0x1000, False, pid)
        require(handle, 'PROCESS')
        try:
            inside, path, length = w.BOOL(), c.create_unicode_buffer(32768), w.DWORD(32768)
            require(self.belongs(handle, self.handle, c.byref(inside)) and inside.value, 'PROCESS')
            require(self.path(handle, 0, path, c.byref(length)) and Path(path.value) == self.executable, 'IMAGE')
            require(_identity(self.executable, True) == self.file, 'IMAGE')
            return handle
        except BaseException:
            self.close(handle)
            raise

    def matches(self, target):
        """主窗须是程序的无所有者 Chromium 顶层框，且正式页面标题已出现。不读取渲染进程或页面文本。"""
        pid, hwnd = target
        owner, title, kind = w.DWORD(), c.create_unicode_buffer(64), c.create_unicode_buffer(64)
        if not self.pid(hwnd, c.byref(owner)) or owner.value != pid or self.owner(hwnd, 4):
            return False
        self.class_name(hwnd, kind, 64)
        self.text(hwnd, title, 64)
        return self.visible(hwnd) and kind.value == 'Chrome_WidgetWin_1' and title.value == '班底'

    def close_window(self, target):
        """仅在本次主窗仍唯一、句柄与路径全部吻合后投递一次 WM_CLOSE。退出由应用自行办理，失败不补发或强杀。"""
        handle = self.bind(target)
        try:
            require(self.windows() == target and self.matches(target), 'CLOSE_TARGET')
            require(self.post(target[1], 0x0010, 0, 0), 'CLOSE')
        finally:
            self.close(handle)


def _api(function, result, *arguments):
    """声明系统调用的返回与参数类型，避免 Python 缺省整数对 64 位 Windows 句柄造成截断。"""
    function.restype, function.argtypes = result, arguments
    return function


@dataclass(frozen=True)
class _Batch:
    """本轮唯一的应用数据父根、加工目录与安装入口。环境和窗口身份不写入证据文件。"""
    parent: Path
    original: tuple
    node: Path
    launcher: tuple
    env: dict

    def check(self):
        """启动与核库之前都要确认本批父根、固定启动器及 Node 原件，路径未变但换件仍会拒绝。"""
        require((_identity(self.parent.parent), _identity(self.parent)) == self.original, 'WORKSPACE')
        require((_identity(self.node, True), _identity(LAUNCHER, True)) == self.launcher, 'LAUNCHER')


def _process_env(env, without_git):
    """从正式入口生成本批进程副本。无 Git 组仅保留系统目录，不修改全局环境，也不允许第二个异名 PATH 绕回原工具。"""
    require(type(without_git) is bool and [k for k in env if k.lower() == 'path'] == ['PATH'], 'DESK_PATH')
    if not without_git:
        return dict(env)
    # 第五批缺 Git 时在工作区初始化即失败。限制应发生在定位 Node 之后、交给启动器之前，避免把找不到 Node 误作复现。
    system = Path(env['SystemRoot']) / 'System32'
    require(system.is_absolute() and ';' not in str(system), 'DESK_PATH')
    return dict(env, PATH=str(system))


def _git_detected(batch, without_git):
    """用同一 Node、工作目录及 PATH 独立调用工作区的只读定位函数。只认实际布尔回执，不能由开关推断检出结果。"""
    batch.check()
    _identity(GIT_TOOLS, True)
    # 只读探测无需任何问答配置。固定源码仅输出 0 或 1，不运行 Git，不返回系统路径。
    clean = {key: value for key, value in batch.env.items() if key != 'BANDI_CODEX_RUNTIME'}
    require(_process_env(clean, without_git) == clean, 'DESK_PATH')
    script = ("import {localGitTool} from './scripts/file-tools.mjs';"
              "const tool=localGitTool();if(typeof tool!=='string')throw Error();"
              "process.stdout.write(tool===''?'0':'1')")
    result = subprocess.run([batch.node, '--input-type=module', '--eval', script], cwd=ROOT, env=clean,
                            stdout=subprocess.PIPE, **NO_OUTPUT)
    # 两组要求相反。解析失败、额外输出和原本应检出却未检出的环境都要停下，不能互相充当通过。
    require(result.returncode == 0 and result.stdout in (b'0', b'1'), 'GIT_PROBE')
    detected = result.stdout == b'1'
    require(detected is not without_git, 'GIT_CONDITION')
    return detected


def _prepare(folder, without_git):
    """沿正式入口解析 Node 和运行环境。仅替换本批数据父根，并按所选场景限制 PATH，不接受已有目录或调试选项。"""
    require(folder.parent == ROOT / 'release' and re.fullmatch(r'bandi-w20-[a-z0-9_]{8}', folder.name)
            and not any(folder.iterdir()), 'BATCH')
    # 此处只模拟父目录位置，名称须与真实无调试入口一致，禁止接续旧工作区。
    parent = folder / w20_desk.WORKSPACE
    parent.mkdir()
    original = _identity(folder), _identity(parent)
    # 沿正式启动器只定位客户端程序，不调用 selected()，没有读取中转认证或确认真实投递的步骤。
    node = Path(shutil.which('node.exe')).resolve(strict=True)
    require(ROOT not in node.parents, 'NODE')
    launcher = _identity(node, True), _identity(LAUNCHER, True)
    scratch = Path(mkdtemp(prefix='bandi-questions-')).resolve(strict=True)
    require(ROOT not in scratch.parents and not any(scratch.iterdir()), 'SCRATCH')
    env = _process_env(w20_desk._environment(parent, scratch), without_git)
    require(env['TEMP'] == env['TMP'] == str(parent) and not any(parent.iterdir()), 'WORKSPACE')
    return _Batch(parent, original, node, launcher, env)


def _ready(job, control, batch):
    """等待本次程序的唯一主窗、独占登记与新库均出现。时间只作失败上限，不凭等待时长代替身份与提交判据。"""
    limit = monotonic() + 90
    while monotonic() < limit:
        require(control.poll() is None, 'START')
        target = job.windows()
        if target and (batch.parent / INDEX).is_file():
            handle = job.bind(target)
            try:
                if job.matches(target):
                    # 持有进程句柄直到这一轮退出。主程序激活与索引写入相邻时先等稳定，再读取短登记。
                    sleep(1)
                    require(job.windows() == target and job.matches(target), 'WINDOW_CHANGED')
                    batch.check()
                    return target, handle, _registration(batch.parent)
            except BaseException:
                job.close(handle)
                raise
            job.close(handle)
        sleep(0.1)
    raise ValueError('READY_TIMEOUT')


def _used(parent, count):
    """只统计本轮已消费目录的件数，不读取其中内容或返回名称。第二次启动需真正消费新许可，不能因启动前失败误判互斥。"""
    database, _ = _registration(parent)
    markers = list(database.parents[1].glob('.w19-*'))
    require(len(markers) == count, 'TICKETS')
    for marker in markers:
        require(re.fullmatch(r'\.w19-[a-f0-9]{64}\.used', marker.name), 'TICKETS')
        _identity(marker)


def _unused(child):
    """仅在本轮子程序自然退出后核对完整单帧。禁止出现题号、预留、核权或其他输出，不能以空管道冒充零投递。"""
    require(child.returncode == 0, 'EXIT')
    child.stdin.close()
    with child.stdout:
        require(child.stdout.read(256) == b'{"unused":true}\n', 'UNEXPECTED_REQUEST')


def _duplicate(batch, job, target, stamp):
    """首窗在场时再次走相同入口。第二启动必须自然成功退出，且耦合到原窗口，不允许通过主动关闭第二窗来制造通过。"""
    _used(batch.parent, 1)
    batch.check()
    duplicate = job.start(batch.node, batch.env)
    limit = monotonic() + 90
    while duplicate.poll() is None:
        require(monotonic() < limit, 'DUPLICATE_TIMEOUT')
        require(job.windows() == target and job.matches(target), 'DUPLICATE_WINDOW')
        sleep(0.08)
    # 原凭据不重用，索引和物理库不重建。单实例判断由原程序处理，这里只读结果。
    require(duplicate.returncode == 0 and job.windows() == target and job.matches(target), 'DUPLICATE_EXIT')
    _unused(duplicate)
    batch.check()
    require(_registration(batch.parent) == stamp, 'DUPLICATE_DATABASE')
    _used(batch.parent, 2)


def _round(batch, prior=None):
    """每轮新建观察作业。首启测单实例，第二轮复用登记，均只通过 WM_CLOSE 关闭本次已识别的主窗口。"""
    batch.check()
    if prior is not None:
        require(_registration(batch.parent) == prior, 'REOPEN')
    job = _Job(Path(batch.env['LOCALAPPDATA']) / APP / 'Bandi.exe')
    try:
        control = job.start(batch.node, batch.env)
        target, handle, stamp = _ready(job, control, batch)
        try:
            if prior is None:
                _duplicate(batch, job, target, stamp)
            else:
                require(stamp == prior, 'REOPEN')
                _used(batch.parent, 3)
            # 不向未知窗口发送关闭消息。即使核验失败，只有本批仍可精确核实的唯一主窗可执行正常关闭。
        finally:
            try:
                if control.poll() is None:
                    job.close_window(target)
            finally:
                job.close(handle)
        require(control.wait(timeout=90) == 0, 'EXIT')
        _unused(control)
        # 只有控制器完成安装复查、全部本批子程序自然退出后才只读本轮数据库。
        limit = monotonic() + 15
        while job.members() and monotonic() < limit:
            sleep(0.1)
        require(not job.members(), 'STILL_OPEN')
        batch.check()
        require(_registration(batch.parent) == stamp, 'DATABASE_CHANGED')
        _empty(stamp[0])
        require(_registration(batch.parent) == stamp, 'DATABASE_CHANGED')
        return stamp
    finally:
        job.close(job.handle)


def _exercise(folder, without_git):
    """同一隔离环境走两次正式入口和一次重复启动。前后复核安装树和 Git，记录本批业务计数，不推断全系统网络状态。"""
    batch = _prepare(folder, without_git)
    detected = _git_detected(batch, without_git)
    before = _candidate(batch.node, batch.env)
    batch.check()
    first = _round(batch)
    require(_round(batch, first) == first, 'REOPEN')
    # 无 Git 时仍须三份明确的未使用回执、原登记和原库。入口失败或工具中途消失不得补签成功。
    require(_candidate(batch.node, batch.env) == before, 'INSTALL_CHANGED')
    require(_git_detected(batch, without_git) is detected, 'GIT_CHANGED')
    (package, manifest), installed = before
    return dict(入口='w20-desk.mjs', 模式='无调试独立启动', 操作='脚本调用系统关闭消息', 包=package, 清单=manifest,
                检出Git=detected, 安装前后相同=True, 安装文件=installed['文件数'], 主窗启动=2, 重复启动自然退出=1, 同时可见主窗最大值=1,
                同一登记=True, 原库重开=True, 正常关闭=2, 手动通道未发起=3, 启动许可消费=3, 原库完整性通过=2, 默认对话=2,
                任职问答=0, 个人尝试=0, 业务任务=0, 审批=0, 队列调用=0, 自动传输计量=0, 范围='仅本批已知业务通道')


def _without_git(args):
    """仅接受无参数或唯一的无 Git 开关，拒绝调用方传入目录、环境或第二个重复用途。"""
    require(args in ([], ['--without-git']), 'DESK_ARGS')
    return bool(args)


def main():
    """按固定用途新建独占批次。任何异常只输出短错误分类，不打印进程号、凭据、环境、系统路径或原始异常。"""
    require(os.name == 'nt' and c.sizeof(c.c_void_p) == 8, 'PLATFORM')
    without_git = _without_git(sys.argv[1:])
    release = ROOT / 'release'
    release.mkdir(exist_ok=True)
    _identity(release)
    folder = Path(mkdtemp(prefix='bandi-w20-', dir=release))
    serial = _identity(folder)
    print('W20 批次', folder.name, 'desk-native-without-git' if without_git else 'desk-native', flush=True)
    try:
        result = _exercise(folder, without_git)
        require(_identity(folder) == serial, 'BATCH')
        with (folder / 'result.json').open('x', encoding='utf8') as handle:
            json.dump(result, handle, ensure_ascii=False, indent=2)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (Exception, KeyboardInterrupt) as error:
        reason = str(error) if type(error) is ValueError and re.fullmatch('[A-Z_]{2,36}', str(error)) else 'UNVERIFIED'
        # 失败不能删除待核实的新库，也不能查找其他程序继续关闭。保留独立失败分类供本批复查。
        if _identity(folder) == serial:
            with (folder / 'failed.json').open('x', encoding='utf8') as handle:
                json.dump({'阶段': reason, '补发': False}, handle, ensure_ascii=False)
        print('未核实', reason, flush=True)
        return 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (Exception, KeyboardInterrupt):
        print('准备或记录未核实。请保留本批目录，不要强制关闭其他窗口。')
        raise SystemExit(1)
