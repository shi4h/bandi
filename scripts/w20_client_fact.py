"""T13 独立原生能力核实。每个明确开关只建一条全新的虚构回合，不能接收账户、路径、原生号或旧执行记录。"""
import json
from pathlib import Path
from secrets import token_hex
import shutil
import sys
from tempfile import TemporaryDirectory
from time import monotonic

from . import codex_probe as c
from . import project_agy_lifecycle as acp
from . import project_guest as guest
from . import project_lifecycle as life
from .codex_context import _identifier, trial_context
from .project_acp import VERSION, _text, _update


MODEL = 'gpt-6.3-astra'
MODES = ('--codex-active', '--codex-stop', '--agy-stop')


def _start(channel):
    """在项目控制器刚初始化的唯一进程内开临时线程。专用旧探针使用持久线程，不能复用其启动或重开操作。"""
    home = channel.home
    home.check()
    work = home.root / 'work'
    c.require(not channel.reopened and channel.owner is None and home.model == MODEL, 'SCOPE_DENIED')
    # 与正式 _open_thread 的固定模板保持相同。没有配置读取、历史导入或关闭原生审批的选项。
    params = dict(model=MODEL, modelProvider='localcheck', cwd=str(work), approvalPolicy='on-request',
                  approvalsReviewer='user', sandbox='read-only', ephemeral=True, baseInstructions='仅回答本次资料问题，禁止执行任何操作。')
    c.send(channel.proc, dict(method='thread/start', id=2, params=params))
    opened = c.receive(channel.inbox, 2, channel.events)
    # 显式核实无来源、原权限、只读沙箱及空线程；绝不根据响应中的路径访问其他位置。
    c.require(opened['model'] == MODEL and opened['modelProvider'] == 'localcheck', 'MODEL')
    c.require(opened['approvalPolicy'] == 'on-request' and opened['approvalsReviewer'] == 'user', 'APPROVAL')
    sandbox, thread = opened['sandbox'], opened['thread']
    c.require(sandbox['type'] == 'readOnly' and sandbox['networkAccess'] is False, 'SANDBOX')
    c.require(opened['cwd'] == str(work) and opened['instructionSources'] == [], 'INSTRUCTIONS')
    # 使用原客户端分配的规范标识。一次业务回合结束前不再创建任何会话，原编号仅在本进程核实。
    c.require(thread['ephemeral'] is True and thread['cwd'] == str(work) and thread['turns'] == [], 'THREAD')
    identity = _identifier(thread['id'])
    turn = _identifier(c.start_turn(channel.proc, identity, home.prompt, channel.inbox, channel.events))
    c.require(identity != turn, 'TURN_SCOPE')
    channel.owner = life._Target(work, identity, turn)


def _active(channel):
    """仅对当前临时线程查在途状态，强制 includeTurns=false。无已加载线程、附带回合或不同工作区均不算成功。"""
    owner = channel.owner
    c.require(owner and not channel.reopened and owner.work == channel.home.root / 'work', 'SCOPE_DENIED')
    response = channel.control('thread/read', active=True)
    channel.inbox.verify(owner)
    # 不接受返回的另一份目标或额外业务对象，更不能按回执中的路径再读取任何文件。
    # 本机固定版本在临时线程查活时还返回空 readState。旧的一字段判据误拒实收，严格要求两键及空值，
    # 非空阅读记录、第三字段和正文仍一律拒绝，不能因一个额外字段而接受未知作用域。
    c.require(type(response) is dict and set(response) == {'thread', 'readState'} and response['readState'] is None,
              'READ_SCOPE')
    thread = response['thread']
    c.require(thread['id'] == owner.thread and thread['cwd'] == str(owner.work), 'READ_SCOPE')
    c.require(thread['ephemeral'] is True and thread['modelProvider'] == 'localcheck', 'READ_PROFILE')
    c.require(thread['status']['type'] == 'active' and thread['turns'] == [], 'NOT_ACTIVE')


def _input(channel, body, owner):
    """实收请求必须对应刚创建的原号和虚构题。核对完整七项、禁用记忆和原生启动通知后方可处置本次回合。"""
    home = channel.home
    home.check()
    c.require(channel.owner is owner and not channel.reopened and owner.work == home.root / 'work', 'SCOPE_DENIED')
    c.bind_local_request(body, owner.thread, owner.turn)
    trial_context(body, home.root, MODEL)
    c.verify_prompt(body, home.prompt, MODEL, [home.marker, 'PRESET_', 'REVOKED-'], home.root)
    # 独立停止组不能借用另一次查询的状态。先等同一条用户输入的完成通知，再核对原会话、回合及消息内容。
    if not any(kind == 'item/completed' for kind, _ in channel.events):
        c.receive(channel.inbox, 'item/completed', channel.events)
    life._check_prefix(channel)
    channel.inbox.verify(owner)


def _exchange(channel, server, mode):
    """只处理一份已签收的原生 POST。查状态组回本机合成结果；中断组只收原回合明确终态，不给合成答复。"""
    c.require(mode in MODES[:2] and channel.owner and not channel.reopened, 'SCOPE_DENIED')
    owner, stopping = channel.owner, mode == '--codex-stop'
    used = False

    def inspect(body):
        """来件校验失败也消费本次机会。中断成功用内部对象通知环回接收器，断管或其他异常均不能替代。"""
        nonlocal used
        c.require(not used, 'SPENT')
        used = True
        _input(channel, body, owner)
        if stopping:
            # 原生停止使用已核实的原线程、原回合，不能通过状态查询另取目标或以杀进程充当回执。
            life._interrupt(channel)
            raise life._NoReply()
        _active(channel)
        life._check_prefix(channel)
        return c.reply_stream(life._ANSWER, MODEL, life.USAGE)

    server.evaluate, server.failure, server.called, server.timeout = inspect, None, False, 12
    server.handle_request()
    if server.failure and type(server.failure) is not life._NoReply:
        raise server.failure
    c.require(server.called and used and channel.owner is owner, 'NO_POST')
    # 控制 RPC 的空回复不等于已中断。沿用原生事件全链校验，业务尾帧另由 _client 收尾检查。
    c.require((type(server.failure) is life._NoReply) == stopping, 'POST_STATE')
    if stopping:
        return 'interrupted'
    end = c.receive(channel.inbox, 'turn/completed', channel.events)
    c.require(c._native_result(life.CLIENT, end, channel.events, channel.home.prompt, False) == life._ANSWER, 'OUTPUT')
    return 'completed'


def _codex(binary, mode):
    """每次仅在独立临时根和原生进程内执行一个明确动作。无外部模型、无跨进程查询、无既存历史入口。"""
    c.require(mode in MODES[:2], 'SCENARIO')
    with TemporaryDirectory(prefix='bandi-w20-fact-') as temp:
        root = Path(temp).resolve()
        with life.HTTPServer(('127.0.0.1', 0), life._Receiver) as server:
            server.route = '/' + token_hex(24)
            marker = c.initialize(root, 'http://127.0.0.1:' + str(server.server_port) + server.route, MODEL, {})
            # 只向项目固定摘要客户端投递独立虚构题，临时 HOME 的跨会话记忆和模型重试都关闭。
            prompt = '本次虚构校对 ' + token_hex(12) + '，请仅回复“' + life._ANSWER + '”'
            home = life._Home(root, MODEL, marker, prompt, life._layout(root))
            with life._client(binary, home) as channel:
                _start(channel)
                life._negatives(channel.owner)
                result = _exchange(channel, server, mode)
            # 不读取线程文件，仅读本次新目录记忆库三项计数，核对后由上下文自动回收本轮样本。
            c.require(channel.exit_code == 0, 'CLIENT_EXIT')
            home.memory()
    return dict(来源='Codex 项目原生客户端本机环回，独立于安装版', 版本=life.CLIENT.version, 测试标识=MODEL,
                临时线程=True, 本机原生请求=1, 外部模型请求=0, 原生记忆未变=True, 错目录线程回合均拒绝=True,
                活动查询='active' if mode == '--codex-active' else None, 原生中断=result == 'interrupted',
                终态=result, 合成答复=result == 'completed', 实报用量=None, 远端停算=None, 原生续接=None, 补发=False)


def _prompt(peer, tag, report):
    """在新建空会话内只发一次本轮题。只有带原消息号的正文逐字命中本题随机前缀才可尝试一次取消。"""
    c.require(not peer.sent and peer.pipe.rows.empty(), 'EARLY')
    original, pipe = peer.session, peer.pipe
    updates = acp._Updates(peer)
    text = '虚构校对题。首行只写' + tag + '，下一行写一则约两百字的纸船与灯塔的虚构短故事。只用纯文字，不使用工具。'
    # 请求编号 4 属于同一会话初始化、选择模式后的唯一业务请求。先消费发送权，失败不能重投。
    peer.sent = True
    report['promptAttempts'] = 1
    pipe.send(4, 'session/prompt', dict(sessionId=original, prompt=[dict(type='text', text=text)]))
    prefix = ''
    while True:
        row = pipe.receive()
        c.require(peer.session == original and peer.pipe is pipe, 'SESSION')
        if 'id' in row:
            # 仅从原 prompt 的唯一响应取停止原因，明确区分自然结束、竞态与取消。缺原回执始终未知。
            acp._finish(row, updates, report)
            return
        kind = updates.check(row)
        if kind != 'agent_message_chunk' or report['action'] != 'none':
            continue
        # 标题、思考、计量、空文本都不是正文接收。至多保留短随机前缀，不留正文或任何客户端编号。
        chunk = _text(_update(row, original))
        prefix = (prefix + chunk)[:len(tag) + 1]
        c.require((tag + '\n').startswith(prefix), 'PREFIX')
        if prefix != tag + '\n' or not chunk:
            continue
        report['observed'] = True
        # 若已经有后续帧，优先逐帧核实，不能在可见终态后再要求停止。取消仅作用于本次原始句柄。
        if not pipe.rows.empty():
            continue
        acp._control(peer, report)


def _agy(binary):
    """沿用本机登录的独立计划模式和原审批沙箱。反向工具、登录写入及任何历史动作均不可执行。"""
    report = dict(scenario='cancel', action='none', observed=False, terminal='none', usage=None, promptAttempts=0)
    with guest.launch(binary, lambda: None, monotonic() + 85) as (home, peer):
        c.require(peer is not guest.AUTHENTICATION_REQUIRED, 'AUTHENTICATION_REQUIRED')
        home.audit()
        _prompt(peer, 'BOAT-' + token_hex(8).upper(), report)
    # 原控制器已核验无尾帧、进程组回收和专用目录。若自然结束先到，只留下实际终态，不自动改题重试。
    sent = report['action'] == 'cancel_sent'
    cancelled = sent and report['observed'] and report['terminal'] == 'cancelled'
    return dict(来源='Antigravity 本机登录的独立原生客户端，独立于安装版', 版本=VERSION,
                提问尝试=report['promptAttempts'], 带号正文与本题一致=report['observed'], 原会话已请求取消=sent,
                收到原请求取消回执=cancelled, 终态=report['terminal'], 实报用量=report['usage'],
                费用=None, 远端停算=None, 原生查询=None, 原生续接=None, 补发=False)


def main(args):
    """仅固定 Windows 单模式入口，缺证采用白名单错误，禁止回显路径、帧、原生身份、题号或配置。"""
    if sys.platform != 'win32' or len(args) != 1 or args[0] not in MODES:
        return 2
    mode = args[0]
    try:
        executable = shutil.which('agy.exe' if mode == '--agy-stop' else 'codex.exe')
        c.require(executable, 'CLIENT')
        binary = Path(executable).resolve(strict=True)
        c.require(binary.is_absolute() and not binary.as_posix().startswith('//'), 'BINARY_CHANGED')
        # 显式选择的一组不会触发其他探针，原生句柄不会跨场景、进程或试验根流转。
        result = _agy(binary) if mode == '--agy-stop' else _codex(binary, mode)
        ok = mode != '--agy-stop' or result['收到原请求取消回执']
    except Exception as error:
        known = ('CLIENT', 'BINARY_CHANGED', 'VERSION', 'PROFILE', 'THREAD', 'NO_POST', 'RPC_4', 'RPC_5',
                 'READ_SCOPE', 'READ_PROFILE', 'NOT_ACTIVE', 'INTERRUPT_REPLY', 'INTERRUPT_END', 'EARLY_EVENT',
                 'AUTHENTICATION_REQUIRED', 'PREFIX', 'SESSION', 'MESSAGE', 'ACTION', 'UNCLEAN', 'MEMORY_CHANGED')
        reason = str(error) if type(error) is ValueError and str(error) in known else 'UNVERIFIED'
        # 失败时连是否已送达也可能未知。仅 Codex 纯本机环回明确不含任何外部模型请求。
        result = dict(未核实=reason, 外部模型请求=None if mode == '--agy-stop' else 0,
                      补发=False, 远端停算=None, 原生续接=None)
        ok = False
    print(json.dumps(dict(探针=mode, **result), ensure_ascii=False, allow_nan=False))
    return 0 if ok else 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
