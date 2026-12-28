"""W17 专用 Antigravity 1.6.4 取消与丢管探针。没有命令行入口，不查询、恢复或重发任何回合。"""
from time import monotonic

from .codex_probe import encode, require
from .project_acp import COUNTERS, _text, _turn_meter, _update
from .project_agy import _response
from .project_agy_host import CHALLENGES
from .project_guest import launch


class _Updates:
    """仅跟踪本次原生会话的活动类型、消息归属和用量。取消前后均不接收权限、工具或历史请求。"""

    def __init__(self, peer):
        """沿用已核实的空会话与容量，保留核对末帧必需的计数，不留标题、思考或答复正文。"""
        self.session, self.capacity = peer.session, peer.capacity
        self.message, self.titled, self.length = None, False, 0
        self.used, self.counters = None, None

    def check(self, row):
        """逐帧复用正式通道的通知、用量和文本校验。只返回已知活动类型，不把标题当作模型计算证明。"""
        notice = _update(row, self.session)
        kind = notice['sessionUpdate']
        if kind == 'usage_update':
            used, size, counters = _turn_meter(notice)
            require(size == self.capacity and used >= (self.used or 0) and self.counters is None, 'METER')
            self.used, self.counters = used, counters
        elif kind == 'session_info_update':
            # 这类更新只能说明客户端处理了该会话。标题不参与取消判断之外的任何用途。
            require(not self.titled and set(notice) == {'sessionUpdate', 'title'} and type(notice['title']) is str, 'TITLE')
            self.titled = True
        else:
            # 终态前可能有已在途的同一条正文片段，不能因此接纳第二份答复或反向指令。
            require(kind in ('agent_message_chunk', 'agent_thought_chunk'), 'ACTION')
            self.length += len(_text(notice))
            if kind == 'agent_message_chunk':
                require(self.message in (None, notice['messageId']) and self.length <= 512, 'MESSAGE')
                self.message = notice['messageId']
        return kind

    def usage(self, result):
        """取消可发生在产生首个输出前，只保留实际报告的六项整数。缺少用量时返回空值，绝不补零。"""
        if 'usage' not in result:
            return None
        counts = result['usage']
        require(type(counts) is dict and set(counts) == COUNTERS, 'USAGE')
        require(all(type(v) is int and 0 <= v < 2**53 for v in counts.values()), 'USAGE')
        # 与正常复核不同，取消时输入或输出可能确为零。合计、思考量及已有通知仍须彼此相符。
        require(counts['inputTokens'] + counts['outputTokens'] == counts['totalTokens'], 'TOTAL')
        require(counts['thoughtTokens'] <= counts['outputTokens'], 'THOUGHT')
        require(self.used in (None, counts['totalTokens']) and self.counters in (None, counts), 'METER')
        return counts.copy()


def _finish(row, updates, report):
    """只消费原提问的唯一回包。取消通知本身没有请求号，错误或其他方法的响应不能确认停止。"""
    # 依据 https://agentclientprotocol.com/protocol/v1/prompt-turn#cancellation 由原 prompt 提供停止原因。
    result = _response(row, 4)
    require(set(result) in ({'stopReason'}, {'stopReason', 'usage'}), 'TERMINAL')
    reason = result['stopReason']
    require(reason in ('cancelled', 'end_turn', 'max_tokens', 'max_turn_requests', 'refusal'), 'STOP')
    report['usage'] = updates.usage(result)
    report['terminal'] = reason


def _control(peer, report):
    """仅处置本次专有管道。丢管只关宿主输入，取消只发原会话的固定通知；短写时结果未知。"""
    pipe = peer.pipe
    pipe.current()
    require(pipe.deadline > monotonic(), 'DEADLINE')
    stream = pipe.process.stdin
    report['action'] = 'unknown'
    if report['scenario'] == 'lost':
        # 已主动放弃回执，关闭与作业回收交给原 launch。即使进程后来正常退出也不再读结果。
        stream.close()
        report['action'] = 'pipe_closed'
        return
    # ACP v1 的取消通知没有 id。独立构造唯一允许的无编号帧，普通 Pipe.send 仍只接受带号请求。
    params = dict(sessionId=peer.session)
    frame = encode(dict(jsonrpc='2.0', method='session/cancel', params=params)) + b'\n'
    require(len(frame) <= 256 and stream.write(frame) == len(frame), 'SHORT_WRITE')
    stream.flush()
    report['action'] = 'cancel_sent'


def _exercise(peer, report):
    """仅用空配置挑战发起一次提问。看到同会话更新才尝试中断，若终态已到达就不再发送。"""
    require(not peer.sent and peer.pipe.rows.empty(), 'EARLY')
    peer.sent = True
    updates = _Updates(peer)
    report['phase'] = 'prompt'
    # 原 Conversation 在发送前已经完成前三个握手请求。这里只用其唯一提问编号，绝不在失联后复用。
    peer.pipe.send(4, 'session/prompt', dict(sessionId=peer.session, prompt=[dict(type='text', text=CHALLENGES[0])]))
    report['phase'] = 'await_activity'
    while True:
        row = peer.pipe.receive()
        if 'id' in row:
            _finish(row, updates, report)
            return
        # 已排队的原提问终态可能先于取消。先按顺序核对可见帧，避免把自然结束误归因于控制动作。
        kind = updates.check(row)
        if report['firstUpdate'] == 'none':
            report['firstUpdate'] = kind
        if report['action'] != 'none' or not peer.pipe.rows.empty():
            continue
        # 只在首轮同会话活动后处置一次。失联组此后不再消费业务帧，正常组等原提问自己的取消终态。
        report['phase'] = 'control'
        _control(peer, report)
        if report['scenario'] == 'lost':
            return
        report['phase'] = 'await_terminal'


def probe(binary, scenario='cancel', *, enabled=False):
    """仅由本次已授权宿主传入确定的程序和场景。返回脱敏观察，不能用作业务准入、远端停算或恢复依据。"""
    require(enabled is True, 'AUTHORIZATION')
    require(type(scenario) is str and scenario in ('cancel', 'lost'), 'SCENARIO')
    report = dict(scenario=scenario, status='unknown', phase='open', firstUpdate='none', action='none',
                  terminal='none', cleanup='unknown', usage=None)
    started = monotonic()
    try:
        # 沿用同一空目录、专用定义、计划模式、审批沙箱和作业组。没有宿主凭据或外部会话输入。
        with launch(binary, lambda: None, started + 85) as (_, peer):
            _exercise(peer, report)
            report['phase'] = 'close'
        report.update(cleanup='verified', phase='done')
        # 只把收到原提问取消回执且作业已干净结束的主动取消记为成功。失联永远保留未知。
        if report['action'] == 'cancel_sent' and report['terminal'] == 'cancelled':
            report['status'] = 'cancelled'
    except Exception:
        # 失败阶段已在本地枚举中。异常可能含路径、程序参数或原文，不带出诊断，也不采信未收尾的计量。
        report['usage'] = None
    report['elapsedMs'] = round(1000 * (monotonic() - started))
    return report
