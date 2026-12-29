"""同版虚构登录追加。控制器只交换两次受控投递及独立的方案确认，不发送项目资料或短信。"""
from pathlib import Path
import secrets
from shutil import which
from time import monotonic

from . import codex_probe as probe
from . import project_codex as project
from . import project_trial as trial
from .codex_probe import require
from .codex_trial import LIMIT, _strict
from .project_relay import Relay


def _meter(receipt, usage):
    """从原单题通道核实唯一真实传输和原生用量。只保留计数和时长，不记录题号、身份、模型、配置及正文。"""
    require(receipt['attempts'] == receipt['completed'] == len(receipt['http']) == 1, 'TRANSPORT')
    row, = receipt['http']
    require(row['index'] == 0 and row['status'] == 200 and row['attempts'] == 1 and row['verified'] is True, 'TRANSPORT')
    # 用量仅取原生完整终态，不根据消息长度估算。费用没有独立来源。
    size, received, elapsed = row['requestBytes'], row['responseBytes'], row['elapsedMs']
    tokens = usage['total_tokens']
    require(all(type(n) is int and n > 0 for n in (size, received, tokens)), 'METER')
    require(type(elapsed) is int and elapsed >= 0, 'TIMING')
    return dict(状态=200, 传输次数=1, 请求字节=size, 响应字节=received, 耗时毫秒=elapsed, 实报Token=tokens, 费用=None)


def _live():
    """仅在实装控制器已核实本次用途后调用。沿用项目专用原生批次，两个用途分别预检，不能借个人问答的证明。"""
    from .codex_selected import selected
    source = which('codex.exe')
    require(source, 'CLIENT')
    binary, target = Path(source).resolve(strict=True), selected()
    batch = project.Batch(binary, target.model, 2, login=True)
    for case in batch.cases:
        batch.preflight(case)
    controls = dict(blocked=list(probe.BLOCKED_METHODS), writtenBytes=0, reverseRequestBlocked=True)
    require(_strict(probe.host_controls(), controls), 'HOST_DENIED')
    # 本机选择是单题额度，两份白名单分别只接受一次、只含本轮一个投影。原生批次共同检查两份身份及响应不复用。
    require(target.limit == 1, 'RELAY_LIMIT')
    channels = {name: Relay(target, {name: packet}, enabled=True) for name, packet in batch.approved.items()}
    deadline = monotonic() + LIMIT
    metrics = []

    def propose(name, permit):
        """按审批次序消费本题。消息在原窗口获准后，还要重核程序、选择及期限，失效或失联不再尝试。"""
        require(len(metrics) < 2 and name == batch.cases[len(metrics)], 'CASE')
        relay = channels[name]

        def send(actual, packet):
            """同一受限单题通道只接受已选中转的最小投影；预检期后的变更不能自动改投另一目标。"""
            entry = which('codex.exe')
            require(entry and Path(entry).resolve(strict=True) == binary and selected() == target
                    and monotonic() < deadline, 'PROJECT_REVOKED')
            return relay.send(actual, packet)

        result = batch.propose(name, permit, send)
        metrics.append(_meter(relay.report, result['usage']))
        # 每道题一次预检、一次真实投递，四个临时根和十二个原生身份都必须独立。
        contexts = batch.contexts
        runs = 2 + len(metrics)
        require(len(contexts.roots) == runs and len(contexts.identities) == runs * 3
                and len(contexts.responses) == len(metrics), 'CONTEXT_REUSE')
        return result

    return batch.cases, propose, metrics


def _exercise(exchange, cases, propose):
    """先走原登录准备的写入审批，命令待批后才送另一题。只在原任职明确签收、仍是第一版时独立模拟用户确认。"""
    first, second = cases
    require('columns' in project.expected(first) and 'received' in project.expected(second), 'CASE')
    start = exchange(dict(case=first))
    pending, _ = trial._round(first, propose, exchange, start)
    require(_strict(pending, dict(pending=True)), 'LOGIN_PROGRESS')
    # 不得以同一预留或首题的投递许可证明已经收到追加内容。
    follow = exchange(dict(next=second))
    require(follow != start, 'RESERVATION')
    received, _ = trial._round(second, propose, exchange, follow)
    require(_strict(received, dict(received=True, version=1)), 'LOGIN_PROGRESS')
    window = exchange(dict(confirm=True))
    require(set(window) == {'report', 'views', 'verified', 'extraWindows', 'simulation', 'handoff'}, 'WINDOW_SCOPE')
    require(_strict({k: v for k, v in window.items() if k not in ('report', 'simulation', 'handoff')},
                    dict(views=3, verified=0, extraWindows=0)), 'LOGIN_WINDOW')
    # 严格按原 W17-L 契约复核五张图、旧命令失效、另一项目未动和六项本机规则检查。
    trial._login_checks(window['report'])
    # 在确认方案之外另由原卡启动本机表单模拟。字段和验证码共十一项，不能拿命令或外部投递来凑数。
    require(_strict(window['simulation'], dict(版本=2, 检查=11, 已验证='仅模拟', 原命令仍失效=True,
            新增执行=0, 截图=['登录-模拟表单-1280.png'])), 'LOGIN_FORM')
    # 改派须独立确认，旧版表单的模拟结果仅留在历史中，不能把它沿用成第三版验收。
    require(_strict(window['handoff'], dict(原交付='小林', 现任='小禾', 改派版=3, 旧命令='已失效未领取', 旧回执保留=True,
            私聊排除=True, 沿用验证=0, 新增调用=0, 截图=['登录-独立改派-1280.png', '登录-原版历史-1280.png'])), 'LOGIN_HANDOFF')
    return window['report'], window['simulation'], window['handoff']


def run(exchange, *, live=False):
    """只接受 W20 许可入口提供的单次通道。实装与离线严格分开，禁止真实失败后降级为合成答复。"""
    require(type(live) is bool, 'MODE')
    mode = 'w20-login' if live else 'w20-login-offline'
    require(_strict(exchange(dict(scenario='w20', mode=mode)), dict(ready=True, count=2)), 'WINDOW')
    if live:
        cases, propose, metrics = _live()
    else:
        cases = ('W17-' + secrets.token_hex(8), 'W17-L-' + secrets.token_hex(8))
        propose, metrics = trial._rehearsal, []
    report, simulation, handoff = _exercise(exchange, cases, propose)
    require(len(metrics) == (2 if live else 0), 'METER')
    # 六项结果是受控时钟的本机边界检查，不能充当外部测试命令、计划验证事件或用户验收。
    return dict(来源='本机 Codex 与已选第三方' if live else '本机合成对照', 操作='脚本代点写入并单独确认新版',
                外发=len(metrics), 逐题传输=metrics, 用途=['表头准备提议', '独立回合接收登录补充'],
                原任务=report, 同一进度=['主会话', '任务详情', '项目会话'], 本机规则检查=6,
                计划成果验证=0, 模拟表单=simulation, 改派=handoff, 调用短信服务=0, 额外窗口=0)
