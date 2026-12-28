"""W17 专用的本机环回生命周期核对。只查本轮自建的临时线程，不对外提供命令行、账号或历史入口。"""
import queue
import re
import secrets
import sqlite3
import subprocess
import threading
from contextlib import closing, contextmanager
from dataclasses import dataclass, replace
from hashlib import sha256
from http.server import HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from . import codex_context as context
from . import codex_probe as c
from .project_codex import CLIENT, USAGE


_ANSWER = "已核对虚构样本。"
_SCENARIOS = ("completed", "interrupted", "lost")
# 本版定向读回合时提示分页替代方案。只核对已实测的固定通知，不能依据提示启用列表方法。
_FULL_READ_NOTICE = "a24e392b96b5c87a29f3fea33374bead05cfd33e442f294a30e708e39401c058"


def _identity(path):
    """仅对本轮临时对象取本机身份。链接、同名替换和父目录重定向都不能继续沿用已登记的读取范围。"""
    c.require(not path.is_symlink() and path.resolve(strict=True) == path, "ROOT_CHANGED")
    info = path.stat()
    c.require(info.st_ino != 0, "ROOT_CHANGED")
    return info.st_dev, info.st_ino


def _checked_file(path):
    """仅允许新根内无其他硬链接的常规文件，拒绝重定向至外部配置、摘要或数据库。"""
    _identity(path)
    c.require(path.is_file() and path.stat().st_nlink == 1, "ROOT_CHANGED")
    return path


def _layout(root):
    """登记本轮根、工作区和私有状态目录。重开前同时核对防止另一个进程换目录或修改宿主策略。"""
    keys = tuple(_identity(root / name) for name in (".", "work", "codex", "state", "codex/memories"))
    c.require(not any((root / "work").iterdir()), "WORK_CHANGED")
    config = _checked_file(root / "codex/config.toml").read_bytes()
    return keys, config


@dataclass(frozen=True)
class _Home:
    """本次临时安装的不可变归属和唯一虚构题，实例只活到本次核对结束。"""
    root: Path
    model: str
    marker: str
    prompt: str
    layout: tuple

    def check(self):
        """重新核实根身份、空工作区、配置和虚构摘要。失败后不得向新目录打开客户端或发送查询。"""
        c.require(_layout(self.root) == self.layout, "ROOT_CHANGED")
        for name in ("memory_summary.md", "MEMORY.md"):
            path = _checked_file(self.root / "codex/memories" / name)
            c.require(path.read_text(encoding="utf-8") == self.marker, "MEMORY_CHANGED")

    def memory(self):
        """仅在两次客户端关闭后只读核对本轮记忆计数，不查看任何会话索引或用户数据库。"""
        self.check()
        path = _checked_file(self.root / "state/memories_1.sqlite")
        # 同一临时 SQLite 可能留有边车文件，不能让这些入口绕过对主文件的范围检查。
        for suffix in ("-wal", "-shm", "-journal"):
            side = Path(str(path) + suffix)
            if side.exists() or side.is_symlink():
                _checked_file(side)
        # 沿用只读问答的三项基线。只看计数，不加载或导出任何摘要正文。
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            tables = ("stage1_outputs", "jobs", "consolidation_progress")
            counts = [db.execute("SELECT count(*) FROM " + name).fetchone()[0] for name in tables]
            c.require(counts == [0, 0, 1], "MEMORY_CHANGED")


@dataclass(frozen=True)
class _Target:
    """原进程核准的工作区、原生线程和回合；不接受配置、命令行或历史搜索提供的目标。"""
    work: Path
    thread: str
    turn: str


def _command(owner, target, method, active=False):
    """只为原目标重建读取或中断指令。比较必须先于写管道，不接受原生路径、外部历史或附加参数。"""
    c.require(owner == target, "SCOPE_DENIED")
    if method == "turn/interrupt":
        return dict(id=5, method=method, params=dict(threadId=owner.thread, turnId=owner.turn))
    # 只读按原编号取得唯一一次回合，不重新加载执行权，也不发送任何重试输入。
    c.require(method == "thread/read", "HOST_DENIED")
    return dict(id=4 if active else 6, method=method, params=dict(threadId=owner.thread, includeTurns=not active))


def _negatives(owner):
    """只在内存检查错工作区、错线程、错回合均被拒绝。即便发生回归也不把错误编号交给真实进程。"""
    for wrong in (replace(owner, work=owner.work.parent / "tmp"), replace(owner, thread=str(uuid4())),
                  replace(owner, turn=str(uuid4()))):
        try:
            # 只认明确的归属拒绝，其他异常不能充当已通过的隔离反例。
            _command(owner, wrong, "thread/read")
        except ValueError as error:
            c.require(str(error) == "SCOPE_DENIED", "NEGATIVE")
            continue
        raise ValueError("NEGATIVE")


class _Inbox(queue.Queue):
    """沿用原客户端的严格解码与请求拒绝逻辑，另外限制等待时间和消息数，避免迟到通知造成无限等待。"""

    def __init__(self):
        """每次进程单独保存少量生命周期通知，不能把首个客户端的读状态移用到重开后的查询。"""
        super().__init__()
        self.notices, self.remaining = [], 256

    def put(self, item, block=True, timeout=None):
        """只分离新版持久线程的两种无请求号通知。反向调用、附加字段及超量通知仍交给原严格拒绝路径。"""
        # 持久线程另带实测的整毫秒时点。只接收完整通知外壳，不把带请求号的反向调用错当成普通状态。
        if (type(item) is dict and set(item) == {"emittedAtMs", "method", "params"} and len(self.notices) < 16
                and type(item["emittedAtMs"]) is int and item["emittedAtMs"] >= 0
                and item["method"] in ("thread/readState/changed", "deprecationNotice")):
            self.notices.append((item["method"], item["params"]))
            return
        # 含额外字段的同名消息仍需走完整业务校验，不能因为方法名相同就被忽略。
        super().put(item, block, timeout)

    def verify(self, owner):
        """按本轮原线程与回合复查已读标记。只认本机已核实的静态弃用提示，不能忽略其他权限警告。"""
        for method, data in tuple(self.notices):
            if method == "deprecationNotice":
                c.require(set(data) == {"details", "summary"} and data["details"] is None, "NOTICE")
                # 固定序列化顺序，避免把 JSON 键顺序变化当成另一条警告。
                text = c.encode(dict(details=None, summary=data["summary"]))
                c.require(sha256(text).hexdigest() == _FULL_READ_NOTICE, "NOTICE")
                continue
            # 已读变化不代表交付或用户接收。只核对本回合，未知结构、其他线程或回合一律拒绝。
            c.require(set(data) == {"threadId", "readState"} and data["threadId"] == owner.thread, "READ_STATE")
            state = data["readState"]
            c.require(set(state) == {"revision", "firstUnread"} and
                      state["firstUnread"] == dict(type="turn", turnId=owner.turn), "READ_STATE")
            # 只核对已读修订号的形状，不把它当作工作或回合编号输出。
            c.require(type(state["revision"]) is str and re.fullmatch(
                r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", state["revision"]), "READ_STATE")

    def get(self, block=True, timeout=None):
        """每次至多等十二秒，拒绝伪编号或同时含结果和错误的响应；无消息时不发第二次请求。"""
        c.require(self.remaining > 0, "EVENT_LIMIT")
        self.remaining -= 1
        row = super().get(block, min(12, timeout or 12) if block else None)
        # 布尔值与整数编号比较可能相等，必须先按协议类型排除伪造的应答。
        if row is not None and "id" in row:
            c.require(type(row["id"]) is int and "method" not in row, "UNEXPECTED_REQUEST")
            c.require(not ("error" in row and "result" in row), "BAD_RESPONSE")
        return row


class _Channel:
    """一次独立进程通道。首次仅允许新建一条线程，重开通道只读该次登记，不向客户端暴露宿主通用发送器。"""

    def __init__(self, proc, home, owner):
        """绑定宿主进程和本轮根；已有原始归属时只能读取，不能再次开题或中断其他运行。"""
        self.proc, self.home, self.owner = proc, home, owner
        self.reopened = owner is not None
        self.events, self.inbox = [], _Inbox()
        self.reader = threading.Thread(target=c.listen, args=(proc, self.inbox), daemon=True)
        self.reader.start()

    def initialize(self):
        """只核对已固定程序的版本和独立 HOME。响应中的路径一律按文本比较，不向返回的路径发起磁盘访问。"""
        info = dict(name="bandi_local_check", version="1.0.0")
        c.send(self.proc, dict(id=1, method="initialize",
                               params=dict(clientInfo=info, capabilities=dict(experimentalApi=True))))
        init = c.receive(self.inbox, 1, self.events)
        # 两个进程都须独立核对版本与安装目录，不能凭首次成功略过重开验证。
        c.require(CLIENT.matches(init["userAgent"]) and init["codexHome"] == str(self.home.root / "codex"), "VERSION")
        c.send(self.proc, dict(method="initialized"))

    def start(self):
        """只在全新临时根建立可跨进程核对的一条记录。历史保存和跨会话记忆仍关闭，沿用原生只读与本人审批。"""
        c.require(not self.reopened and self.owner is None, "SCOPE_DENIED")
        work = self.home.root / "work"
        # 仅本轮线程需保存回合以便重开核对，原问答的短期线程约束不变。
        params = dict(model=self.home.model, modelProvider="localcheck", cwd=str(work), ephemeral=False,
                      approvalPolicy="on-request", approvalsReviewer="user", sandbox="read-only",
                      baseInstructions="仅回答本次资料问题，禁止执行任何操作。")
        c.send(self.proc, dict(id=2, method="thread/start", params=params))
        row = c.receive(self.inbox, 2, self.events)
        # 临时线程的持久性只用于同一次试验的重开检查，不能更换模型、扩大目录或加载指令。
        c.require(row["model"] == self.home.model and row["modelProvider"] == "localcheck", "MODEL")
        c.require(row["approvalPolicy"] == "on-request" and row["approvalsReviewer"] == "user", "APPROVAL")
        c.require(row["sandbox"]["type"] == "readOnly" and row["sandbox"]["networkAccess"] is False, "SANDBOX")
        c.require(row["cwd"] == str(work) and row["instructionSources"] == [], "INSTRUCTIONS")
        # 线程自身还须声明确切工作区且没有既有回合，防止外层配置正确却误用旧线程。
        thread = row["thread"]
        c.require(thread["ephemeral"] is False and thread["cwd"] == str(work) and thread["turns"] == [], "THREAD")
        # 只允许客户端刚分配的规范编号。所有回合通过原入口再次明确使用只读策略。
        identity = context._identifier(thread["id"])
        turn = c.start_turn(self.proc, identity, self.home.prompt, self.inbox, self.events)
        self.owner = _Target(work, identity, context._identifier(turn))
        c.require(identity != turn, "TURN_SCOPE")

    def control(self, method, active=False):
        """只发送本轮专用的两种控制消息。重开仅核实既有状态，旧问答的 c.send 白名单保持不变。"""
        self.home.check()
        c.require(self.owner and (method == "thread/read" or not self.reopened), "SCOPE_DENIED")
        request = _command(self.owner, replace(self.owner, work=self.home.root / "work"), method, active)
        # 控制消息全部由封闭构造器生成。不得将调用者提供的对象直接写入管道。
        self.proc.stdin.write(c.encode(request) + b"\n")
        self.proc.stdin.flush()
        return c.receive(self.inbox, request["id"], self.events)

    def close(self):
        """优先正常关管。超时只终止本次进程且记失败，不会终止其他客户端或创建第二次发送。"""
        try:
            self.proc.stdin.close()
            code = self.proc.wait(timeout=5)
        except (subprocess.TimeoutExpired, BrokenPipeError):
            # 关闭失败不算正常结束。只回收当前进程，不按程序名称查找其他进程。
            self.proc.kill()
            self.proc.wait(timeout=5)
            raise ValueError("CLOSE_TIMEOUT") from None
        finally:
            # 先等读端收完最后一行，避免关闭句柄截去迟到的审批或第二条终态。
            self.reader.join(timeout=3)
            self.proc.stdout.close()
        return code


@contextmanager
def _client(binary, home, owner=None):
    """以项目固定摘要每次重验宿主传入的本机程序，环境只由复用的隔离启动器创建。异常退出不自动续发。"""
    home.check()
    channel = _Channel(CLIENT.launch(binary, home.root), home, owner)
    try:
        # 即便初始化时就收到无效回执，也要确保关闭刚创建的进程。
        channel.initialize()
        yield channel
    finally:
        channel.exit_code = channel.close()
    # 输入被拒时未处理的原通知不属于迟到响应。仅在正常处理完毕后检查尾帧，避免掩盖最初的拒绝原因。
    c._finished_pipe(channel.reader, channel.inbox)
    channel.inbox.verify(channel.owner)
    home.check()


def _thread(channel, active=False):
    """按自建线程号查询，核对工作区和本机提供方；启动中只取状态，完成后或重开才取本次唯一回合。"""
    thread = channel.control("thread/read", active)["thread"]
    owner = channel.owner
    channel.inbox.verify(owner)
    # 响应只用于等值比较，不得据此切换范围或打开返回的路径。
    c.require(thread["id"] == owner.thread and thread["cwd"] == str(owner.work), "READ_SCOPE")
    c.require(thread["ephemeral"] is False and thread["modelProvider"] == "localcheck", "READ_PROFILE")
    status = thread["status"]["type"]
    if active:
        # 启动核对没有要历史正文，若客户端主动附带旧回合则不继续响应。
        c.require(status == "active" and not thread["turns"], "NOT_ACTIVE")
    return thread, status


def _snapshot(channel, scenario):
    """核对唯一原回合和本轮随机题。重开未加载只证明可查询，失联即使有历史标签也不能推算完成或停止。"""
    thread, status = _thread(channel)
    c.require(status in (("idle", "notLoaded") if channel.reopened else ("idle",)), "READ_STATUS")
    c.require(len(thread["turns"]) == 1, "READ_COUNT")
    turn = thread["turns"][0]
    c.require(turn["id"] == channel.owner.turn and turn.get("rootTurnId", turn["id"]) == turn["id"], "READ_TURN")
    # 不允许另一份问题、工具或不同来源的助手消息混入当前回合。
    expected = ["userMessage", "agentMessage"] if scenario == "completed" else ["userMessage"]
    items = turn["items"]
    c.require([row["type"] for row in items] == expected, "READ_ITEMS")
    c.require(items[0]["content"] == [dict(type="text", text=channel.home.prompt, text_elements=[])], "READ_INPUT")
    if scenario == "completed":
        # 正常组唯一答案来自本机固定文本，不能从任一历史记录借用另一份回复。
        c.require(items[1]["text"] == _ANSWER and items[1].get("memoryCitation") is None, "READ_OUTPUT")
    # 失联后的历史观察与主动停止的双重回执分开报告，不把系统整理出的状态当作业务事实。
    state = turn["status"]
    if scenario == "lost":
        c.require(state in ("interrupted", "failed", "inProgress"), "READ_LOST")
    else:
        # 正常完成和主动中断已有明确回执，历史状态必须与该回执一致。
        c.require(state == scenario and turn.get("error") is None, "READ_OUTCOME")
    return dict(threadStatus=status, turnStatus=state)


def _check_prefix(channel):
    """中断或失联前核对已收启动通知和原问题，避免把错投、提前作答或工具动作记为有效启动。"""
    owner = dict(threadId=channel.owner.thread, turnId=channel.owner.turn)
    starts, user = [], []
    for kind, data in channel.events:
        c.require(all(data.get(key, value) == value for key, value in owner.items()), "EVENT_SCOPE")
        # 客户端主动发出的状态通知不提供业务证明，不据此发起任何操作。
        if kind in ("remoteControl/status/changed", "account/rateLimits/updated"):
            continue
        # 线程通知用内嵌编号，不能借用后续回合通知补证。
        if kind == "thread/started":
            c.require(data["thread"]["id"] == owner["threadId"], "EVENT_SCOPE")
            starts.append(kind)
            continue
        # 业务通知只能绑定当前线程。启动中的回合还不能有终态、助手回答或其他副作用。
        c.require(data["threadId"] == owner["threadId"], "EVENT_SCOPE")
        if kind == "thread/status/changed":
            continue
        # 回合号位于启动通知的嵌套字段，不能只核对外层线程号。
        if kind == "turn/started":
            c.require(data["turn"]["id"] == owner["turnId"], "EVENT_SCOPE")
            starts.append(kind)
            continue
        # 在环回端给出回答前，只允许当前用户消息的原始起止通知。
        c.require(kind in ("item/started", "item/completed") and data["turnId"] == owner["turnId"], "EARLY_EVENT")
        c._project_envelope(kind, data, owner)
        user.append((kind, data["item"]))
    c.require(starts == ["thread/started", "turn/started"], "NOT_STARTED")
    c.require([kind for kind, _ in user] == ["item/started", "item/completed"], "INPUT_EVENTS")
    c._project_message(user[0][1], user[1][1], "userMessage", channel.home.prompt)


def _interrupt(channel):
    """只在核实当前回合活动后请求停止。回复与终态次序可交错，两者齐备且归属一致才确认中断。"""
    reply = channel.control("turn/interrupt")
    c.require(reply == {}, "INTERRUPT_REPLY")
    ends = [data for kind, data in channel.events if kind == "turn/completed"]
    end = ends[0] if ends else c.receive(channel.inbox, "turn/completed", channel.events)
    # 结束时不应出现任何助手正文或工具。复用项目端对所有业务通知、时点和唯一终态的核对。
    turn = end["turn"]
    c.require(turn["status"] == "interrupted" and turn.get("error") is None and turn["items"] == [], "INTERRUPT_END")
    owner = dict(threadId=channel.owner.thread, turnId=channel.owner.turn)
    rows = c._project_events(channel.events, owner)
    c.require(len(rows) == 2, "INTERRUPT_EVENTS")


class _NoReply(Exception):
    """本轮故意中断或失联的内存标记，不能被客户端消息伪造，不能当作客户端停止证明。"""


class _Receiver(c.Receiver):
    """复用本机 POST 白名单及严格报文解析。中断组只关闭本次请求，不发送虚构完成消息。"""
    timeout = 5

    def send_error(self, code, message=None, explain=None):
        """先中断的连接可能已经关闭，禁止回显请求或把拒绝原因发给客户端。失败由宿主单独核对。"""
        self.close_connection = True


def _exchange(channel, server, scenario):
    """环回端验证本次七项模板与主动回执。仅正常组返回固定纯文本，其他组在响应前停止或断开进程。"""
    owner, home = channel.owner, channel.home

    def inspect(body):
        """接到唯一原生输入时复核线程、回合及原生记忆限制，禁止任何外部回调、追加或真实模型访问。"""
        c.bind_local_request(body, owner.thread, owner.turn)
        context.trial_context(body, home.root, home.model)
        c.verify_prompt(body, home.prompt, home.model, [home.marker, "PRESET_", "REVOKED-"], home.root)
        _thread(channel, active=True)
        _check_prefix(channel)
        # 对同一份已收请求分支。中断组不给模型响应，失联组只终止本次专用客户端，不对外重投。
        if scenario == "completed":
            return c.reply_stream(_ANSWER, home.model, USAGE)
        if scenario == "interrupted":
            _interrupt(channel)
        else:
            # 定向断开本进程，保留失联状态，不对其他客户端发出停止指令。
            channel.proc.kill()
            channel.proc.wait(timeout=5)
        raise _NoReply()

    server.evaluate, server.failure, server.called, server.timeout = inspect, None, False, 12
    server.handle_request()
    c.require(server.called, "NO_POST")
    if server.failure and not isinstance(server.failure, _NoReply):
        raise server.failure
    # 不能用套接字关闭代替原生完成事件。正常组保留项目端现有的逐消息、摘要与增量校验。
    c.require(bool(server.failure) == (scenario != "completed"), "POST_STATE")
    if scenario == "lost":
        return None
    if scenario == "completed":
        end = c.receive(channel.inbox, "turn/completed", channel.events)
    # 查询期间仍可能收到错投或重复终态。等查询结束再校验整条事件链，不允许迟到消息被读取应答遮盖。
    live = _snapshot(channel, scenario)
    if scenario == "completed":
        c.require(c._native_result(CLIENT, end, channel.events, home.prompt, False) == _ANSWER, "OUTPUT")
    else:
        # 读取期间若有新增业务消息，原本的两帧用户消息也不能证明本次中断完整。
        rows = c._project_events(channel.events, dict(threadId=owner.thread, turnId=owner.turn))
        c.require(len(rows) == 2, "INTERRUPT_EVENTS")
    return live


def _run(binary, model, root, scenario):
    """每次独占一个随机环回端和新 HOME。关闭后只用原编号重新读取，不允许枚举、执行续接或追加。"""
    with HTTPServer(("127.0.0.1", 0), _Receiver) as server:
        server.route = "/" + secrets.token_hex(24)
        url = "http://127.0.0.1:" + str(server.server_port) + server.route
        marker = c.initialize(root, url, model, {})
        # 题号只在本次进程和临时线程间核对，避免另一份同文样本被误认成本次输入。
        text = "本次虚构样本 " + secrets.token_hex(12) + "，请仅回复“" + _ANSWER + "”"
        home = _Home(root, model, marker, text, _layout(root))
        with _client(binary, home) as first:
            first.start()
            # 先在内存确认三类错投都被阻断；有一例误放行就不向本次客户端回送答案。
            _negatives(first.owner)
            live = _exchange(first, server, scenario)
        c.require((first.exit_code == 0) == (scenario != "lost"), "CLIENT_EXIT")
    # 关闭收件端后才允许重开。无下一次投递权，原模型、工作区和安装目录均不能由调用者替换。
    with _client(binary, home, first.owner) as reopened:
        read = _snapshot(reopened, scenario)
        c.require(not any(kind not in ("remoteControl/status/changed", "account/rateLimits/updated")
                          for kind, _ in reopened.events), "REOPEN_EVENT")
    # 只在进程退出后读取本轮记忆计数，报告不含原生标识、路径、题号或用量。
    c.require(reopened.exit_code == 0, "REOPEN_EXIT")
    home.memory()
    notices = first.inbox.notices + reopened.inbox.notices
    return dict(client=CLIENT.version, scenario=scenario, result="unknown" if scenario == "lost" else scenario,
                localInput=True, active=True, live=live, reopened=read, readOnly=True, memoryUnchanged=True,
                fullReadDeprecated=any(kind == "deprecationNotice" for kind, _ in notices),
                wrongWorkspaceDenied=True, wrongThreadDenied=True, wrongTurnDenied=True, resent=False)


def probe(binary, model, *, enabled=False, scenario="completed"):
    """仅显式授权的宿主注入已核实程序和型号。一次一组，返回脱敏观察；失败只报固定码，不重试或打开旧库。"""
    c.require(enabled is True, "DISABLED")
    c.require(isinstance(binary, Path) and binary.is_absolute() and not binary.as_posix().startswith("//"), "BINARY")
    c.require(type(model) is str and re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", model), "MODEL")
    c.require(type(scenario) is str and scenario in _SCENARIOS, "SCENARIO")
    try:
        # 每一组从新目录起步，不接受调用者指定的历史位置或配置目录。
        with TemporaryDirectory(prefix="bandi-project-e06-") as folder:
            return _run(binary, model, Path(folder).resolve(), scenario)
    except queue.Empty:
        raise ValueError("CLIENT_TIMEOUT") from None
    except Exception as error:
        # 不透出程序、目录、回包、原题或标识。宿主只能按固定原因判断是否需要另行核对。
        code = str(error) if type(error) is ValueError else ""
        raise ValueError(code if re.fullmatch("[A-Z][A-Z_0-9]{1,40}", code) else "UNVERIFIED") from None
