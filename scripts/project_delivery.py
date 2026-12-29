"""W17 原任务双仓实窗。仅供本轮外层宿主注入已经核过的两个引擎，无自动运行、读取本机设置或发起登录入口。"""
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from .codex_probe import require
from .codex_trial import _strict
from .project_agy_host import Reviewer
from .project_codex import QUESTION, expected
from .project_trial import ApprovedRun, _archive, _bound_proposal, _confirmed, _controller, _round


STAGES = ('首版退回意见', '新版待补测', '本版补测回执', '独立复核回执', '提交待验收', '本版已验收')
CHANGED = ('服务变化拒绝验收', '变更后保留旧回执')


@dataclass(frozen=True)
class Route:
    """在启动实窗前指定宽度、可选问答题号及独立的原件变化组。复核结果不能动态改选验收路线。"""
    width: int
    question: str = ''
    drift: bool = False


def _select(question, developer, exchange, first, *, eligible):
    """只收本批问答题。按宿主各阶段回执复核选择，eligible 在等待前后重查独立复核资格，失效后不再推进。"""
    # 仅匹配题面会让开发题或登录题先进入原生流程。调用问答端前必须核实本题确实只返回一条建议。
    target = expected(question)
    require('goal' in target, 'QUESTION')
    require(_strict(first, dict(question=question, text=QUESTION)), 'DRAFT_CHANGED')
    require(eligible() is True, 'GATE')

    def checked(message):
        """每次请求前后检查同一复核端，等待许可、选择或预留期间过期都不能用上一轮真值继续。"""
        require(eligible() is True, 'GATE')
        reply = exchange(message)
        require(eligible() is True, 'GATE')
        return reply

    # 问答没有任务预留，仍须与开发、追加共用断管即失效的一次许可，不能跨回合借用原生关联。
    binding, receipt = _bound_proposal({'case': question}, developer, checked)
    require(_strict(receipt['answer'], target), 'BINDING')
    answered = checked(dict(binding, answer=receipt['answer']))
    require(_strict(answered, dict(asked=True, tasks=0, drafts=0, queued=0, attempts=0)), 'EARLY_TASK')
    # 本条选择和下一份未确认草案的默认值均由原分工服务核实，问答不持有任何任务名额。
    decided = checked(dict(choose=question))
    proof = dict(selected=1, tasks=1, queued=2, attempts=0, unselectedExcluded=True, override=True, defaults=True, nextDefault=True)
    require(_strict(decided, dict(proof=proof)), 'SELECTED')
    return checked(dict(proceed=True)), {'问答用量': receipt['usage'], '收到定稿': answered, '选择后': proof}


def _check(packet, exchange):
    """为本机单次收件创建连续核权回调，管道只发送原预留编号和序号。失效后不再回询或复用旧许可。"""
    expected, sequence, live = deepcopy(packet), 0, True

    def current(candidate):
        """收件不可变化，另一窗口抢先决定、撤权、原件变化或断管都要让本次复核停止。"""
        nonlocal sequence, live
        if not live or not _strict(candidate, expected):
            live = False
            return False
        sequence += 1
        # 先撤销再查询，因异常中断时不能延用上一轮的真值。
        live = False
        answer = exchange(dict(check=expected['attemptId'], sequence=sequence))
        live = _strict(answer, dict(eligible=True, sequence=sequence))
        return live

    return current


def _proof(report, width, *, drift=False, desk=False):
    """按原阶段分别核实审批和二版实窗。只接受已逐项核实的固定键值，拒绝额外诊断、旧凭据与同名截图。"""
    require(set(report) == {'evidence', 'settled', 'delivered'}, 'REPORT')
    approval = _confirmed('allow-command', dict(evidence=report['evidence'], settled=report['settled']), delivery_width=width, desk=desk)
    expected = dict(宽度=width, 高度=900, 窗口=1, 布局核对=True, 原任务不变=True, 分工版=1,
                    写入=1, 命令启动=1, 命令正常退出=1, 用户备注保留=True, 服务约定未变=True, 虚构用例单独新增=True,
                    首版=dict(阶段='已退回', 测试项=1, 原回执一致=True, 独立复核=False, 已提交=False),
                    二版=dict(阶段='已验收', 测试项=2, 复核引擎='Antigravity', 复核次数=1,
                            意见核对=['01', '02'], 先提交后验收=True),
                    计量=dict(尝试=3, 额度=3, 已用=3, 占用=0, 模拟事件=0),
                    截图=[f'双仓交付-{stage}-{width}.png' for stage in STAGES])
    if drift:
        # 本人改动是预定反例。即使两项已核对也不能签收，须保留原件新内容和此前核实过的旧回执。
        expected.update(服务约定未变=False, 用户修改保留=True, 截图=[f'双仓交付-{stage}-{width}.png' for stage in CHANGED])
        expected['二版'].pop('先提交后验收')
        expected['二版'].update(阶段='旧依据失效', 已提交=True, 已验收=False, 旧验收已拒绝=True,
                            原测试和复核保留=True, 重新核对无可用决定=True)
    require(_strict(report['delivered'], expected), 'DELIVERY_PROOF')
    return approval, report['delivered']


def exercise(case, developer, reviewer, *, route, output=None):
    """同一主窗走完受控开发、退回、二版补测、独立复核和逐项验收。只有两条真实适配器能进入本次实测。"""
    require(type(route) is Route and type(route.drift) is bool and type(route.question) is str, 'ROUTE')
    width = route.width
    require(type(width) is int and width in (1024, 1280, 1440) and (not route.drift or width == 1440), 'WIDTH')
    require(type(developer) is ApprovedRun and type(reviewer) is Reviewer and reviewer.eligible(), 'GATE')
    batch = developer.batch
    require(case in batch.prepared and case not in batch.consumed and case.startswith('W17-') and len(case) == 20, 'CASE')
    request = {'scenario': 'drift-1440' if route.drift else 'delivery-' + str(width), 'case': case}
    if route.question:
        # 首次外发前要求两个题号各自预检。防止开发或登录题借问答路径开工。
        require(route.question in batch.prepared and route.question not in batch.consumed and
                'goal' in expected(route.question), 'QUESTION')
        request['question'] = route.question
    count = len(reviewer.reports)
    selected = {}
    with TemporaryDirectory(prefix='bandi-handoff-') as tmp:
        root = Path(tmp).resolve()
        with _controller(root) as exchange:
            reservation = exchange(request)
            if route.question:
                reservation, selected = _select(route.question, developer, exchange, reservation, eligible=reviewer.eligible)
            require(reviewer.eligible(), 'GATE')
            ready, usage = _round(case, developer, exchange, reservation)
            # 下游材料只从原服务发来，且不能以同一次开发身份自审。原工作及新收件的关联由服务再次校验。
            require(set(ready) == {'review'} and ready['review']['attemptId'] != reservation['reserved'], 'HANDOFF')
            packet = ready['review']
            conclusion = reviewer.review(packet, _check(packet, exchange))
            report = exchange({'opinion': conclusion})
        # 只有两方正常终态和本地验收一致才能归档。不把确认收件、模型自报或申请获准当作实际结果。
        require(len(reviewer.reports) == count + 1 and conclusion['columns'] is True and conclusion['empty'] is True, 'REVIEW')
        approval, delivered = _proof(report, width, drift=route.drift)
        if output is not None:
            _archive(root, case, approval['截图'] + delivered['截图'], output)
        return {**selected, '开发用量': usage, '审批窗口': approval, '复核观测': reviewer.reports[-1], '交付窗口': delivered}
