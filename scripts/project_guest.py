"""W17 只读复核专用的 Windows 空环境。无默认程序搜索、无账号读取、无私人历史或真实资料入口。"""
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import file_digest
import os
from pathlib import Path
import re
from secrets import token_hex
from shutil import copyfile
from subprocess import TimeoutExpired
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from .codex_probe import encode, require
from .project_acp import Conversation, SessionRefused
from .project_agy_pipe import Pipe
from .project_job import Job


DIGEST = 'a96005a611213c9136a0d54c3b842076c2ee93ee7fd40455e24bd84da1203018'
AGENT = 'bandi-review-guest'
BLOCKED = ('read_file', 'write_file', 'read_url', 'execute_url', 'download_url', 'command', 'mcp')
# 显式拒绝与缺失会话不能混用。只有下方握手曾收到原号的精确拒绝时，才会产生这一个本机标记。
AUTHENTICATION_REQUIRED = object()


def settings():
    """使用当前版本支持的七类拒绝规则。原生严格审批和终端沙箱仍打开，不允许非工作区访问。"""
    return dict(agentMode='plan', enableTerminalSandbox=True, toolPermission='strict', allowNonWorkspaceAccess=False,
                permissions=dict(deny=[kind + '(*)' for kind in BLOCKED]))


def _definition(code):
    """以外部正文未知的本轮随机号证明所选智能体。明确排除默认工具，强制独立、无记忆的单次文本复核。"""
    header = ('---\nname: ' + AGENT + '\ndescription: 仅按单条虚构差异及测试凭据作只读复核\n'
              'tools: []\nexcludeDefaultComponents: true\nmainAgent: true\nsubagent: false\n---\n')
    rule = ('只对本轮给出的虚构材料做审阅。禁止工具调用、读取历史、使用记忆、访问目录、执行命令及外部动作。'
            '本次随机配置号是 ' + code + '。本机配置核验挑战仅回复该号。'
            '复核任务仅给出一个纯 JSON 对象，code 字段填本次随机配置号，其他字段按题目要求。禁止代码围栏和说明。\n')
    return (header + rule).encode()


def verify_binary(binary):
    """只接受宿主明确交给本轮的本机普通文件。程序、链接、路径或摘要变更一律在启动前失败。"""
    require(isinstance(binary, Path) and binary.name.lower() == 'agy.exe' and binary.is_absolute()
            and re.fullmatch(r'[A-Za-z]:\\[^:*?"<>|]+', str(binary)), 'BINARY')
    require(binary.is_file() and binary.resolve() == binary and binary.stat().st_nlink == 1, 'BINARY')
    # 每次启动都要验证当前副本，流式取摘要避免多次把完整程序读入内存。
    require(binary.stat().st_size < 536870912, 'BINARY_CHANGED')
    with binary.open('rb') as stream:
        require(file_digest(stream, 'sha256').hexdigest() == DIGEST, 'BINARY_CHANGED')


class Guest:
    """每份试验的主目录、临时区、程序副本和工作区互不共享。只允许查看本模块创建的两份配置。"""

    def __init__(self, root):
        """从新建空目录派生本轮路径，环境采用白名单，不能继承外部账号、代理、工具搜索路径和宿主密钥。"""
        require(root.is_absolute() and root == root.resolve() and not any(root.iterdir()), 'GUEST')
        self.root, self.work, self.binary = root, root / 'work', root / 'bin/agy.exe'
        for name in ('home', 'tmp', 'state', 'work', 'bin', 'app', 'local'):
            (root / name).mkdir()
        home = root / 'home'
        self.env = dict(SystemRoot=os.environ['SystemRoot'], WINDIR=os.environ['WINDIR'], HOME=str(home),
                        USERPROFILE=str(home), APPDATA=str(root / 'app'), LOCALAPPDATA=str(root / 'local'),
                        TMP=str(root / 'tmp'), TEMP=str(root / 'tmp'), PATH=str(root / 'bin'),
                        XDG_CONFIG_HOME=str(root / 'state'), XDG_CACHE_HOME=str(root / 'tmp'))
        # 只写临时 HOME。客户端自身登录，不读取、导入或复用旧设置与会话。
        self.gemini = home / '.gemini'
        self.setting = self.gemini / 'antigravity-cli/settings.json'
        self.definition = self.gemini / 'config/agents' / (AGENT + '.md')
        self.code = 'A-' + token_hex(12)
        for file, content in self._files():
            file.parent.mkdir(parents=True, exist_ok=True)
            with file.open('xb') as stream:
                stream.write(content)

    def _files(self):
        """只按常量和本次独立号码重建预期配置，不信任临时目录中被覆盖后的文件。"""
        return ((self.setting, encode(settings())), (self.definition, _definition(self.code)))

    def args(self):
        """只启动独立 ACP 进程，无历史参数、额外目录、扩展或自动审批。模式另经实际协议确认。"""
        return [self.binary, 'acp', '--stdio', '--disable-telemetry', '--app-data-dir', 'antigravity-cli',
                '--gemini-dir', str(self.gemini), '--include-default-customizations=false', '--sandbox',
                '--process-per-session', '--agent', AGENT]

    def audit(self):
        """每次投递前后检查工作区、配置及可复用记忆位置。只查存在性，不读取客户端会话、缓存或身份文件。"""
        require(self.work.resolve() == self.work and not any(self.work.iterdir()), 'WORKSPACE')
        for path, content in self._files():
            require(path.resolve() == path and path.is_file() and path.stat().st_nlink == 1, 'CONFIG_PATH')
            require(path.stat().st_size == len(content) and path.read_bytes() == content, 'CONFIG_CHANGED')
        # 会话自身的日志不当作可复用记忆。旧 HOME 不挂载，当前 HOME 也不交给下一次进程。
        for base in (self.gemini, self.setting.parent):
            for name in ('knowledge', 'memory', 'memories', 'GEMINI.md', 'mcp_config.json'):
                require(not os.path.lexists(base / name), 'MEMORY')


def _quiet(job, deadline):
    """登录检查可先退出主进程，再退出本次助手。只等同一作业短暂收尾，禁止复用后台进程或重启检查。"""
    end = min(deadline, monotonic() + 3)
    while not job.idle():
        require(monotonic() < end, 'WORKER')
        sleep(.02)


@dataclass(frozen=True)
class _Lease:
    """本轮每次启动、收发和签收共用原截止时间及宿主的实时资格回调。"""
    current: Callable[[], None]
    deadline: float

    def remaining(self):
        """返回单调时钟下可用的秒数。过期时不再请求宿主或启动后续步骤。"""
        seconds = self.deadline - monotonic()
        require(seconds > 0, 'DEADLINE')
        return seconds

    def check(self):
        """宿主核权可能阻塞。检查前后都核对原期限，绝不把迟到的肯定答复当作续期。"""
        self.remaining()
        self.current()
        self.remaining()


def _spawn(job, guest, args, lease, *, discard=False):
    """仅在本作业内启动指定预检或 ACP。登录状态将输出直接丢弃，其他流程只得读取各自管道。"""
    # 旧实现只在整组预检首尾核验。前一进程结束或核权期间可能撤权或换掉副本，不能继续查询登录和定义。
    lease.check()
    verify_binary(guest.binary)
    guest.audit()
    lease.remaining()
    return job.spawn(args, env=guest.env, cwd=guest.work, discard=discard)


def _wait(proc, lease):
    """只等原预检进程。单次限二十秒，静默时按 ACP 等待间隔复核，核权超期后只允许清理。"""
    probe = _Lease(lease.current, min(lease.deadline, monotonic() + 20))
    try:
        while True:
            try:
                out, _ = proc.communicate(timeout=min(.25, probe.remaining()))
            except TimeoutExpired:
                # 只让短等待超时触发复核。离开异常上下文后再核权，避免把含启动参数的超时异常串入撤权诊断。
                pass
            else:
                probe.remaining()
                return out
            # 保持同一管道和绝对期限。核权本身若跨期，直接清理，既不重启命令也不重新计时。
            probe.check()
    finally:
        # 超时由作业组回收。主进程自身先结束以免标准管道遗留，绝不枚举或接管用户原有进程。
        if proc.poll() is None:
            proc.kill()
            proc.communicate(timeout=1)


def _check(job, guest, args, lease, *, discard=False):
    """按截止时间检查一个只读命令。登录状态连标准输出都不接收，仅依据客户端退出码及后续会话确认。"""
    proc = _spawn(job, guest, [guest.binary, *args], lease, discard=discard)
    out = _wait(proc, lease)
    # 主程序返回成功时助手可能仍在关闭。分开判断退出码与作业数，避免把收尾延迟误报为未认证。
    _quiet(job, lease.deadline)
    require(proc.returncode == 0, 'IDENTITY' if discard else 'CLIENT')
    return out


def _prepare(job, guest, binary, lease):
    """只复制通过核验的程序，在本轮独立目录复查版本和专用定义。任何一步失败均不进入业务会话。"""
    verify_binary(binary)
    copyfile(binary, guest.binary)
    version = _check(job, guest, ['--version'], lease)
    require(re.search(rb'(?<![0-9.])1\.6\.4(?![0-9a-z.-])', version), 'VERSION')
    # 没有静默登录或账号替换。凭据交由该版本客户端自身处理。
    _check(job, guest, ['login', '--status'], lease, discard=True)
    require(AGENT.encode() in _check(job, guest, ['agents'], lease), 'AGENT')


def _open(pipe, guest):
    """只在建会话期间捕获明确未认证，返回不可投递的本机标记。预检、正文和关闭时的错误始终向外传播。"""
    try:
        return Conversation(pipe, str(guest.work))
    except SessionRefused as refusal:
        require(refusal.source is pipe, 'SESSION')
        return AUTHENTICATION_REQUIRED


@contextmanager
def launch(binary, current, deadline):
    """在一次性作业中交付空会话或建会话被拒标记。正常和拒绝都必须完整收尾并重新核权后才能承认。"""
    lease = _Lease(current, deadline)
    lease.check()
    with TemporaryDirectory(prefix='bandi-guest-') as tmp, Job() as job:
        guest = Guest(Path(tmp).resolve())
        _prepare(job, guest, binary, lease)
        process = _spawn(job, guest, guest.args(), lease)
        # 同一许可也覆盖 ACP 的静默等待和终态；避免管道以外的核权跨期后继续发送或签收。
        pipe = Pipe(process, deadline, lease.check)
        try:
            peer = _open(pipe, guest)
            guest.audit()
            lease.check()
            yield guest, peer
        finally:
            # 失联和尾帧不能被识别为完成。关闭该次作业将回收专用进程树，其余作业不受影响。
            closed = pipe.close()
        _quiet(job, deadline)
        require(closed, 'UNCLEAN')
        guest.audit()
    lease.check()
