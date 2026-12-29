"""W19 同一 Windows 候选验收。每轮新库、独占证据目录，按显式场景出题，不自动补发。"""
from contextlib import nullcontext
from datetime import datetime, timezone
from math import ceil
import json
from pathlib import Path
import re
import shutil
import sys
from tempfile import TemporaryDirectory
from threading import Lock
from time import monotonic

from . import project_delivery as delivery
from . import project_trial as trial
from . import win_parallel
from . import workbench_live as bench
from .codex_probe import require
from .codex_selected import selected
from .codex_trial import _strict
from .win_parallel_metrics import Metrics


def _tasks(exchange, count, mode, live):
    """窗口核对同一批独立原任务。上级仅串行收发短小确认帧，所有真实请求和回包在各自线程上并行。"""
    begin = exchange(dict(scenario='parallel', count=count, mode=mode))
    system_input = mode in ('ime', 'native', 'native-offline')
    if system_input or mode in ('compose', 'compose-live'):
        require(_strict(begin, dict(waiting=True)), 'INPUT')
        print('同窗已就绪，等待预编辑。', flush=True)
        begin = exchange(dict(observe=True))
    require(_strict(begin, dict(ready=True, count=count)), 'READY')
    # 系统输入停在等待预编辑时外发尚未开始。只报告检查节点，不能输出用户输入或候选。
    if system_input:
        print('已识别本轮预编辑，开始核实两项任务。', flush=True)
    # 两端单调时钟以一次短握手对齐，记录整个往返作为误差上界。不得根据本机进程数量推断已并发。
    start = monotonic()
    require(_strict(exchange(dict(measure=True)), dict(measuring=True)), 'MEASURE')
    # 握手延时向上取整，不能因四舍五入少算误差，误把卡在传输边缘的一次按键记作全程在途。
    bound = ceil((monotonic() - start) * 1000)
    lock, failure = Lock(), []

    def channel(row):
        """只串行本机同一条管道的一问一答，失联后立即停止交给该控制端的任何后续投递。"""
        with lock:
            require(not failure, 'PIPE')
            try:
                return exchange(row)
            except Exception as error:
                failure.append(error)
                raise

    with Metrics(start) as metrics:
        try:
            run = win_parallel.run(count, channel, live=live, started=start, on_process=metrics.observe)
        except Exception:
            if failure:
                raise failure[0] from None
            raise
    # 本地完成必须匹配唯一尝试和任务，不能用全部 HTTP 成功掩盖少一张卡或重复核销。
    if system_input:
        # 选词失败时也要交代真实调用，用量仅打印本轮两笔整数，不能让候选错误触发补投。
        if live and len(run['lanes']) == 2 and all(type(row['tokens']) is int for row in run['lanes']):
            print('本次两题用量', *(row['tokens'] for row in run['lanes']), flush=True)
        print('两项提议已上屏，等待选词和草稿同步。', flush=True)
    window = exchange(dict(finish=True))
    require(window.get('extraWindows') == 0 and window['running']['occupied'] == count and
            window['complete']['done'] == count and window['complete']['occupied'] == 0, 'QUEUE')
    require(len(window['timing']) == count and {row['index'] for row in window['timing']} == set(range(count)), 'CARDS')
    return dict(window=window, transmission=run, clients=metrics.report(run), clockBoundMs=bound)


def _command(exchange, mode):
    """只传递合成提议，安装前走到首版结算，实装过期对照停在测试待授权。两种模式均不联系外部服务。"""
    import secrets
    require(mode in ('command', 'expiry'), 'WINDOW_SCOPE')
    begin = exchange(dict(scenario='workbench', mode=mode))
    require(begin.get('begin') is True, 'WINDOW_SCOPE')
    case = 'W17-' + secrets.token_hex(8)
    attempt = exchange(dict(case=case))['reserved']
    # 合成身份只在本次新库使用，窗口须按原通道领用，回报只提供一帧数字。
    proof, result = trial._bound_proposal(dict(case=case, attemptId=attempt), trial._rehearsal, exchange)
    ack = exchange(dict(case=case, attemptId=attempt, progress=dict(seq=1, bytes=100)))
    require(_strict(ack, dict(seq=1, tracking=True)), 'TRACKING')
    report = exchange(dict(proof, answer=result['answer']))
    if mode == 'expiry':
        # 真实写入与许可失效分开记账。重开后只能核实一次过期、零次命令和原尝试占用，不能当作开发成功。
        expected = dict(writes=1, commands=0, receipts=1, expired=1, reopened=True,
                        oldRefExpired=True, oldAnswerRejected=True, unknown=1, call='started')
        require(_strict(report, expected), 'EXPIRY')
        return dict(来源='合成提议', 外发=0, 过期核对=report)
    return dict(来源='合成提议', 外发=0, 独立复核=False,
                首版=trial._confirmed('allow-command', report, delivery_width=1280))


# 三种拒测决定各自只允许一次已核准的虚构开发。主聊天两档不持有这个项目外发对象。
REFUSALS = ('w20-refusal-keep', 'w20-refusal-undo', 'w20-refusal-command')
DIRECT_CHATS = ('qchat-one', 'qchat-two')
# 普通工作区手选目录、拆单和重开只核对本机行为。统一在获取中转配置前阻止真实运行时。
LOCAL_DESK = ('desk-order', 'desk-inbox', 'desk-roots', 'desk-split')


def _execute(options, exchange, target, reviewer, *, candidate=False):
    """按 options 选择验收目标并返回原窗 exchange 的回执。显式确认模式与外发条件，防止本机简报借用真实任务。"""
    mode, count, live = options
    if mode in ('w20-cut-before', 'w20-cut-during', 'w20-cut-after'):
        # 三个时点各用独立新题。真实提议与本机测试分段核实，断开前后不得另领一次外发。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_cut import run
        return run(mode, exchange, target)
    if mode == 'w20-late':
        # 已收齐的原始答复只送到尚在等候的原管道一次。停止后的任何新目标、补发或执行许可均不属于本组。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_late import run
        return run(exchange, target)
    if mode == 'w20-changes':
        # 原件漂移只允许新建本批的实际单次提议。新许可取代旧许可时不允许重新询问客户端。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_changes import run
        return run(mode, exchange, target)
    if mode in ('w20-block-write', 'w20-block-test', 'w20-block-undo'):
        # 三类真实提议各占独立新库，只允许已安装同版的原审批卡处理，绝不在合成场景复用。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_block import run
        return run(mode, exchange, target)
    if mode in ('w20-login', 'w20-login-offline'):
        # 登录追加沿用原 W17-L 审批库和两项独立确认。旧写入收据不为补充授权，安装前不接触本人登录。
        require((candidate and live) if mode == 'w20-login' else not live, 'WINDOW_SCOPE')
        from .w20_login import run
        return run(exchange, live=live)
    if mode in ('w20-pair', 'w20-pair-offline'):
        # 双路停止必须在两次真正出站期间观测。预检没有真实传输，不能借用已安装候选的证明。
        require((candidate and live) if mode == 'w20-pair' else not live, 'WINDOW_SCOPE')
        from .w20_delivery_pair import run
        return run(exchange, live=live)
    if mode in REFUSALS:
        # 未识别的拒测分支曾落入通用操作。仅分给已装程序的单题代理，不预先构造测试许可或复核器。
        require(candidate is True and live is True and type(count) is int and count == 0 and reviewer is None, 'WINDOW_SCOPE')
        from .w20_desk_refusal import run
        return run(mode, exchange, target)
    if mode in ('w20-desk-undo', 'w20-desk-decline'):
        # 普通工作区仅在实装后独立观察两种撤销决定，旧演练、模拟指令或预建复核器都不能代本人通道作答。
        require(candidate is True and live is True and type(count) is int and count == 0 and reviewer is None, 'WINDOW_SCOPE')
        from .w20_desk_undo import run
        return run(mode, exchange, target)
    if mode == 'w20-review-time':
        # 计时只观察原生三次结束记录。禁止外部提供复核器、放大名额或借目录预演取得实装许可。
        require(candidate is True and live is True and type(count) is int and count == 0 and reviewer is None, 'WINDOW_SCOPE')
        from .w20_review_time import run
        return run(exchange, target)
    if mode == 'w20-review-drift':
        # 只有独立实装组会在真实复核已经完成、原帧未转交时修改本批虚构原件。冷启只能核对，不能再取复核许可。
        require(candidate is True and live is True and type(count) is int and count == 0 and reviewer is None, 'WINDOW_SCOPE')
        from .w20_review_drift import run
        return run(exchange, target)
    if mode == 'w20-ownership':
        # 同一交付的开发和独立复核都要有本轮在途归属。冷启仅认原件，不能以程序重新启动代替原生会话恢复。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_ownership import run
        return run(exchange, target)
    if mode == 'w20-timeout':
        # 同窗不退出，等待普通项目服务自行回收原交付。仅观察真实到点和拒绝结果，不改变许可或连接时限。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_timeout import run
        return run(exchange, target)
    if mode == 'w20-pending-exit':
        # 只允许原始已装候选的一次真实待批提议。关窗后不补发，重开不能继承上一进程未决的项目能力。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_pending_exit import run
        return run(exchange, target)
    if mode == 'w20-visit':
        # 在本轮普通工作区提出一份写入申请。七处核对同一申请，重入后只拒绝，绝不批准写测。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_visit import run
        return run(exchange, target)
    if mode in ('h-cross-10', 'h-cross-100', 'h-cross-1000'):
        # 按阶段绑定主会话历史档位。专用项目通道、真实复核和名额均不能混入个人问答的计时。
        # 两个数值 1 或空值也可能通过同一性比较。这里只认阶段产生的布尔值，不能借相同的伪标记构造真实批次。
        require(type(candidate) is bool and live is candidate and type(count) is int and count == 0
                and target is None and reviewer is None, 'WINDOW_SCOPE')
        return exchange(dict(scenario='w20', mode=mode))
    if mode in ('export-expire', *DIRECT_CHATS):
        # 指定已装工作区的文档过期及第四句个人问答，不传递任何项目操作资格，不得回退到队列合成答复。
        require(candidate is True and live is True and type(count) is int and count == 0
                and target is None and reviewer is None, 'WINDOW_SCOPE')
        return exchange(dict(scenario='w20', mode=mode))
    if mode == 'org-expire':
        # 只核对当前任职两次四证，不能取得项目复核器或任务调用名额。预演必须全程使用本地控制器。
        require(type(candidate) is bool and live is candidate and type(count) is int and count == 0
                and target is None and reviewer is None, 'WINDOW_SCOPE')
        return exchange(dict(scenario='w20', mode=mode))
    if mode in LOCAL_DESK:
        # 仅核实普通桌面上的前序恢复和待办跳转。没有已选收件方、项目执行器或复核器。
        require(candidate is True and type(count) is int and count == 0 and live is False
                and target is None and reviewer is None, 'WINDOW_SCOPE')
        return exchange(dict(scenario='w20', mode=mode))
    if mode == 'brief-desk':
        # 本人工作区只核实三项目的本机简报。代表事项、手调和权限失效均不得触发派发、引擎或复核。
        require(type(count) is int and count == 0 and live is False and target is None and reviewer is None, 'WINDOW_SCOPE')
        return exchange(dict(scenario='w20', mode=mode))
    if mode == 'w20-brief-live':
        # 普通桌面的简报只观察本次提议产生的待批事实。拒绝后不得再进入写入、测试或复核。
        require(candidate and live, 'WINDOW_SCOPE')
        from .w20_brief_live import run
        return run(exchange, target)
    if mode in ('w20-accept', 'w20-changed', 'w20-stale', 'w20-desk-accept', 'w20-desk-fail') or candidate and mode == 'manual':
        require(candidate and live, 'WINDOW_SCOPE')
        return bench._run(mode, exchange, target, reviewer, installed=True)
    if mode in ('roots', 'qexpand', 'qlead', 'h10', 'h100', 'h1000', 'org', 'memory', 'paper', 'paper-full', 'qread', 'qone', 'qtwo', 'org-roots', 'qrule', 'qchain', 'qcut', 'qhold',
                'qgate', 'qgate-file', 'queue-expire', 'doc-expire', 'qhead', 'qtransfer', 'qproposals', 'qamend', 'qamend-next', 'qwire', 'qwire-next', 'qmemory', 'qreceive', 'qquota', 'paper-conflict', 'paper-native', 'qstop', 'brief', 'lead', 'plan', 'rules', 'exit', 'desk-check', 'desk-material', 'desk-relocate', 'queue-blocked', 'asklost', 'w20-deny-write',
                'w20-deny-command', 'w20-drift', 'w20-undo', 'w20-recovery', 'w20-queue',
                'w20-dependency', 'w20-schedule', 'w20-receipt', 'w20-replay', 'w20-preflight-accept', 'w20-preflight-changed', 'w20-preflight-stale', 'w20-preflight-desk', 'w20-preflight-cold', 'w20-preflight-return', 'w20-preflight-visit',
                'w20-preflight-brief', 'w20-preflight-fail', 'qisolate', 'qisolate-local', 'qplan', 'qplan-local', 'qsuccession', 'qsuccession-local',
                'docdesk', 'docdesk-full', 'docdesk-nogit', 'docdesk-local', 'docdesk-full-local', 'docdesk-nogit-local', 'qstop-local'):
        return exchange(dict(scenario='w20', mode=mode))
    if mode in ('command', 'expiry'):
        return _command(exchange, mode)
    if mode in ('drift', 'qdenied', 'qversion', 'qscope'):
        # 反例仅由本批创建的本机收件端核对，禁止复用已选中转。
        require(not live, 'OFFLINE_ONLY')
        return target.verify(exchange)
    if mode in ('basic', 'checkout'):
        return exchange(dict(scenario=mode))
    if mode in ('probe', 'load', 'ime', 'compose', 'compose-live', 'native', 'native-offline'):
        return _tasks(exchange, count, mode, live)
    if mode in ('disconnect', 'disconnect-offline'):
        from .win_disconnect import disconnect, offline_disconnect
        return disconnect(exchange, target) if live else offline_disconnect(exchange)
    return bench._run(mode, exchange, target, reviewer, installed=mode == 'verify')


def _session(options, stage, folder, *, reopen=False):
    """按 options 和阶段 stage 在独占 folder 启窗。返回脱敏回执，仅手动组准许原库重开，本地简报无外发或复核。"""
    mode, _, live = options
    if mode in ('h-cross-10', 'h-cross-100', 'h-cross-1000', 'org-expire'):
        # 绑定原角色及安装阶段。任职过期仅允许当批重新选规则，不能借其他服务、已开库或手工提供的外发目标。
        require(stage in ('candidate', 'candidate-stage') and live is (stage == 'candidate') and not reopen
                and type(options[1]) is int and options[1] == 0, 'WINDOW_SCOPE')
    if mode in ('w20-review-time', 'w20-review-drift', 'w20-desk-undo', 'w20-desk-decline', 'export-expire', *REFUSALS, *DIRECT_CHATS):
        # 交接计时、真实交接、反向操作及覆盖到期都须先验当前安装入口与精确用途。旧包、手动重开和目录预检不得读取运行时。
        require(stage == 'candidate' and live is True and not reopen and type(options[1]) is int
                and options[1] == 0, 'WINDOW_SCOPE')
    if mode in LOCAL_DESK:
        # 原库重开须由同一批控制器验证，外部不得传已有工作区，亦不能用安装前演练充当实装。
        require(stage == 'candidate' and live is False and reopen is False and type(options[1]) is int
                and options[1] == 0, 'WINDOW_SCOPE')
    if mode == 'brief-desk':
        # 双仓实时提议和普通项目的本机事项用途不同。控制器尚未取得任何客户端或工作区，误用在此停止。
        require(stage in ('candidate-stage', 'candidate') and options == (mode, 0, False) and not reopen, 'WINDOW_SCOPE')
    target = reviewer = None
    runtime = dict.fromkeys(('home', 'python', 'cli', 'node', 'repo', 'binary'), 'offline')
    if live and mode in ('w20-cut-before', 'w20-cut-during', 'w20-cut-after', 'w20-late'):
        # 仅父进程持有所选中转。断点在本机服务，窗口传入的六项均保持 offline，避免重开后补发。
        require(stage == 'candidate', 'INSTALLED_ONLY')
        target = selected()
    if live and mode in ('verify', 'stop', 'disconnect', 'manual', 'w20-accept', 'w20-changed', 'w20-stale', 'w20-desk-accept',
                         'w20-block-write', 'w20-block-test', 'w20-block-undo', 'w20-changes', 'w20-desk-fail', 'w20-brief-live', 'w20-visit', 'w20-pending-exit', 'w20-timeout', 'w20-ownership', 'w20-review-time', 'w20-review-drift',
                         'w20-desk-undo', 'w20-desk-decline', *REFUSALS):
        runtime = bench._runtime()
        target = selected()
    if live and mode in ('h10', 'h100', 'h1000', 'h-cross-10', 'h-cross-100', 'h-cross-1000', 'org', 'memory', 'paper', 'paper-full', 'qread', 'qone', 'qtwo', *DIRECT_CHATS, 'asklost', 'org-roots', 'qrule', 'qchain', 'qcut', 'qhold',
                         'qgate', 'qgate-file', 'qhead', 'qtransfer', 'qproposals', 'qamend', 'qamend-next', 'qwire', 'qwire-next', 'qmemory', 'qreceive', 'qquota', 'paper-conflict', 'paper-native', 'queue-expire', 'doc-expire', 'org-expire', 'export-expire', 'qstop', 'qisolate', 'qplan', 'qsuccession', 'docdesk', 'docdesk-full', 'docdesk-nogit'):
        runtime = bench._runtime()
    if mode == 'verify':
        # 仅二版交付拥有两次独立配置挑战，其他场景绝不启动复核。实装版本先由控制器静态核实。
        reviewer = delivery.Reviewer(Path(shutil.which('agy.exe')).resolve(strict=True), authorized=True)
    isolated = nullcontext()
    closed = ('paper', 'paper-full', 'paper-conflict', 'paper-native', 'org', 'org-expire', 'memory', 'qread', 'qone', 'qtwo',
              'org-roots', 'w20-preflight-fail', 'qplan-local', 'qsuccession-local', 'docdesk-local', 'docdesk-full-local', 'docdesk-nogit-local', 'qstop-local')
    if stage == 'candidate-stage' and mode in closed:
        # 环回仅在安装前主动选择，不能以实传失败触发回退。验证与普通题都不装载原有登录和收件配置。
        require(not live, 'STAGE_ONLY')
        from .w20_loop import session as closed_session
        # 仍用普通桌面和原生选框。合成答复由独立本机监听器给出，未接入用户所选中转。
        paper = mode in ('paper-full', 'paper-conflict', 'paper-native', 'docdesk-local', 'docdesk-full-local', 'docdesk-nogit-local')
        isolated = closed_session('paper' if paper else mode)
    if mode in ('qdenied', 'qversion'):
        # 只允许临时主目录和隔离的原生程序。配置串用和版本不符必须在外发前独立拒绝。
        require(stage in ('candidate', 'candidate-stage') and not live, 'OFFLINE_ONLY')
        from .w20_denied import session
        isolated = session(mode)
    if mode == 'qscope':
        # 仅对隔离的两份原生预检应答，第二份回带前题独有标记。禁止接入个人凭据或调用所选中转。
        require(stage in ('candidate', 'candidate-stage') and not live, 'OFFLINE_ONLY')
        from .w20_scope import session as scoped_session
        isolated = scoped_session()
    if mode == 'drift':
        # 反例只构造本机监听和独占的假配置，不能借已选中转或个人目录制造变更。
        from .win_accept_drift import session
        isolated = session()
    # 三批实答在点击停止前结束，只有终态不能判断是传输分块还是预览策略所致。复用原提问观察守卫，
    # 仅在实装 qstop 增加计数。普通启动、安装前环回和验证题不观察，绝不依据观察结果重新发题。
    diagnose = mode == 'qstop' and stage == 'candidate' and live
    measured = mode in ('qwire', 'qwire-next') or diagnose
    require(not measured or stage == 'candidate' and live, 'INSTALLED_ONLY')
    prefix = 'bandi-w20-t05-' if measured else 'bandi-questions-'
    with TemporaryDirectory(prefix=prefix) as scratch, isolated as example:
        if example is not None:
            # 任职到期预演的环回只由主进程启动，个人问答不能携带外部操作对象，否则会被误认作项目通道。
            target, runtime = None if mode == 'org-expire' else example, example.runtime
        location = Path(scratch).resolve()
        require(trial.ROOT not in location.parents and not any(location.iterdir()), 'WINDOW_SCOPE')
        if measured:
            from .w20_wire import arm
            arm(location)
        if diagnose:
            from .w20_wire import arm_stats, read_stats
            arm_stats(location)
        runtime['scratch'] = str(location)
        # 只有明确指定的系统输入组才等待外部操作者；控制器自身永不产生操作系统按键。
        wait_input = mode in ('manual', 'ime', 'native', 'native-offline')
        # 新组只让实窗控制器看到系统工具。文档实传、模拟预检和无引擎保稿仍各用原独立运行时。
        no_git = mode in ('desk-material', 'docdesk-nogit', 'docdesk-nogit-local')
        with trial._controller(folder, manual=wait_input, workbench=runtime, windows=stage, without_git=no_git) as exchange:
            if reopen:
                # 使用独立控制帧，不把重开混入工作台模式。这样首次窗口始终走本人核对、审批与退出的手动路径。
                require(mode == 'manual' and stage == 'installed' and reopen is True, 'WINDOW_SCOPE')
                require(_strict(exchange(dict(reopen=True)), dict(ready=True)), 'REOPEN')
            if reviewer:
                require(_strict(exchange(dict(preflight=True)), dict(verified=True)), 'BEFORE_REVIEW')
                reviewer.preflight()
            # 仅此实装组锁定本批临时目录的虚构样本。锁与正控均由父进程持有，不能由页面选择其他目录。
            if mode == 'roots-boundary':
                require(stage == 'candidate' and not live and not reopen and reviewer is None, 'WINDOW_SCOPE')
                from .w20_history_boundary import run
                result = run(exchange, folder)
            else:
                result = _execute(options, exchange, target, reviewer, candidate=stage == 'candidate')
        if diagnose:
            # 必须在原宿主退出后核实唯一完整统计。中途停止、无收尾均为未知，不能影响业务回执或替代服务终态。
            stats = read_stats(location)
            with (folder / 'stream-check.json').open('x', encoding='utf8') as output:
                json.dump(dict(批次=folder.name, 流式观察=stats), output, ensure_ascii=False, allow_nan=False)
    # 监听器完全收尾才知道是否有额外连接。合成流的占位用量一律撤下，不能冒充真实 Token 或费用。
    if stage == 'candidate-stage' and mode in closed:
        result = _local_only(result)
        result['环回计数'] = example.report
    return result


def _local_only(value):
    """环回输出仅保留原生行为和本机测量，递归清除所有层次的用量占位。"""
    if isinstance(value, list):
        return [_local_only(row) for row in value]
    if isinstance(value, dict):
        return {k: None if 'token' in k.lower() or '费用' in k else _local_only(v) for k, v in value.items()}
    return value


def _write(folder, options, stage, result):
    """成功退出后才读取同批原件复核记录。报告禁止路径、认证和回合标识，保留原始测量数字。"""
    proof = json.loads((folder / 'candidate.json').read_text(encoding='utf8'))
    require(proof['来源'] == ('当前用户实装' if stage in ('installed', 'candidate') else '安装输入树') and proof['原件复核'] is True, 'BUILD')
    report = dict(时间=datetime.now(timezone.utc).isoformat(), 场景=options[0], 实际外发模式=options[2], 原件=proof, 结果=result)
    data = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
    require(not re.search(r'[a-z]:[\\/]|https?:|authorization|bearer |api[_-]?key|access[_-]?token|sessionId|'
                          r'bandi-(?:org|win)-|"pid"|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}', data, re.I), 'PRIVACY')
    with (folder / 'result.json').open('x', encoding='utf8') as receipt:
        receipt.write(data + '\n')
    # 终端只显示脱敏小结。完整性能序列、截图经尺寸和内容核对后再归档。
    if 'transmission' in result:
        run = result['transmission']
        return {key: run[key] for key in ('source', 'count', 'requests', 'peak', 'overlapMs', 'inFlightMs')}
    return dict(新库=proof['profiles'], 启动=proof['starts'], 程序=proof['来源'])


def main(args):
    """只认固定操作名，目录预演和实装分别列举。任何阶段错误都结束本轮，不覆盖历史结果，不试第二个接收者。"""
    cases = {'stage-two': ('probe', 2, False), 'stage-four': ('probe', 4, False),
             'stage-command': ('command', 0, False), 'expiry': ('expiry', 0, False),
             'stage-live-two': ('probe', 2, True), 'stage-live-four': ('probe', 4, True),
             'stage-compose': ('compose', 2, False), 'stage-offline': ('offline', 0, False),
             'stage-drift': ('drift', 0, False), 'drift': ('drift', 0, False),
             'stage-disconnect': ('disconnect-offline', 0, False), 'stage-basic': ('basic', 0, False),
             'checkout': ('checkout', 0, False), 'basic': ('basic', 0, False),
             'offline': ('offline', 0, False), 'verify': ('verify', 0, True),
             # 真实两题的合成对照与本人输入独立起库，不得在本人窗口失败后自动切到另一种输入。
             'ime': ('ime', 2, True), 'compose': ('compose', 2, False), 'compose-live': ('compose-live', 2, True),
             'native-offline': ('native-offline', 2, False), 'native': ('native', 2, True),
             'stop': ('stop', 0, True),
             'disconnect': ('disconnect', 0, True), 'manual': ('manual', 0, True)}
    for n in (0, 1, 4):
        cases['load-' + str(n)] = ('load', n, n > 0)
    reopen = args == ['manual', '--reopen']
    if not reopen and (len(args) != 1 or args[0] not in cases):
        return 2
    stage = 'stage' if args[0].startswith('stage-') else 'installed'
    options = cases[args[0]]
    if args[0] == 'manual':
        print('同版验收仅限虚构材料。主动验证会外发四道虚构题，核对后发送的问题或项目提议另计真实用量。', flush=True)
        print('本批首次正常退出后重开原库一次，第二次退出回收。' if reopen else '本次为独立临时库，退出后不续接。', flush=True)
    try:
        root = trial.ROOT / 'release'
        root.mkdir(exist_ok=True)
        require(root.resolve() == root and not root.is_symlink(), 'WINDOW_SCOPE')
        # 本次专用工作区保留供核对，手动入口退出后仅回收本轮临时样本。
        with TemporaryDirectory(prefix='bandi-accept-', dir=root, delete=args[0] == 'manual') as path:
            folder = Path(path)
            print('验收批次', folder.name, args[0], flush=True)
            result = _session(options, stage, folder, reopen=reopen)
            summary = _write(folder, options, stage, result)
            if args[0] == 'manual':
                # 一次本人操作只能使用同一物理库。重开只核实另一次启动，不能把个人问答误列作新的项目。
                require(summary['新库'] == 1 and summary['启动'] == 1 + int(reopen), 'REOPEN')
            print(json.dumps(summary, ensure_ascii=False))
        return 0
    except (Exception, KeyboardInterrupt) as error:
        reason = str(error) if type(error) is ValueError else ''
        safe = reason if re.fullmatch('[A-Z_]{2,40}(_[0-9]{1,4})?', reason) else 'UNVERIFIED'
        # 手动临时库会在退出后回收。不能承诺异常时已撤回、未计费或仍能跨批找回。
        notice = '手动验收未核实，退出后不续接，已发请求可能计费。' if args[0] == 'manual' else '本轮未核实，保留本批核对目录。'
        print(notice, '未自动重发。', safe)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
