"""普通工作区单批独立复核计时。仅外层已授权实装控制器调用，不接收回放、外部时钟或补发指令。"""
from copy import deepcopy
from time import monotonic_ns

from . import w20_ownership as owner
from .codex_probe import require
from .codex_trial import _strict
from .project_acp import COUNTERS


_STAGES = ('空会话核验1', '空会话核验2', '二版独立复核')


def _row(stage, report):
    """按预期阶段检查原复核器关管后的整条记录。只返回阶段、实报用量和耗时，费用没有来源保留未知。"""
    require(type(report) is dict and type(report.get('实报用量')) is dict, 'REVIEW_METER')
    usage, elapsed = report['实报用量'], report.get('毫秒')
    require(type(elapsed) is int and elapsed >= 0, 'REVIEW_TIMING')
    expected = dict(环节=stage, 毫秒=elapsed, 实报用量=usage, 全新会话=True, 专用配置命中=True,
                    工具请求=0, 原生模式='plan', 配置与空目录未变=True, 独立作业结束=True)
    # 已经由 ACP 核实终态；这里只按记录中真正保留的六个原生计数复算，不补造原始通知和停止原因。
    require(_strict(report, expected), 'REVIEW_METER')
    require(set(usage) == COUNTERS and all(type(n) is int and n >= 0 for n in usage.values()), 'REVIEW_METER')
    incoming, outgoing = usage['inputTokens'], usage['outputTokens']
    require(incoming > 0 and outgoing > 0 and incoming + outgoing == usage['totalTokens']
            and usage['thoughtTokens'] <= outgoing, 'REVIEW_METER')
    return dict(环节=report['环节'], 毫秒=elapsed, 实报Token=usage['totalTokens'], 费用=None)


def _timed_opinion(exchange, reviewer, packet, permit):
    """同一单调时钟观察原复核入口、有效正文通知和完整返回。只透传原动作，首次通知仍需原服务同号核实。"""
    first = None

    def forward(frame):
        """仅原 observed 校验过本批三个摘要后才会交出 reviewFrame；先记时再等窗口，未登录通知不计正文。"""
        nonlocal first
        if 'reviewFrame' in frame:
            require(first is None and frame['reviewFrame'] == packet['attemptId'], 'OBSERVER')
            first = monotonic_ns()
        return exchange(frame)

    # 数据库中的启动与签收可能同一事务落账。以实际调用为界，不含前两次挑战、转交及后续冷启时间。
    started = monotonic_ns()
    opinion = owner._opinion(forward, reviewer, packet, permit)
    finished = monotonic_ns()
    return opinion, (started, first, finished)


def _measurement(reports, clocks, tokens):
    """核对三个原始时点和逐笔用量。两项观察由同一起点向下取整，原生记录保留其原有的毫秒取整。"""
    require(type(reports) is list and len(reports) == len(_STAGES), 'REVIEW_METER')
    rows = [_row(stage, report) for stage, report in zip(_STAGES, reports)]
    require(_strict([row['实报Token'] for row in rows], tokens), 'REVIEW_METER')
    started, first, finished = clocks
    require(all(type(t) is int for t in clocks) and started <= first <= finished, 'REVIEW_TIMING')
    # 第三次原生启动和退出都在外层观察期内，原记录四舍五入可能比截断值多一毫秒。
    total = (finished - started) // 1_000_000
    require(rows[-1]['毫秒'] <= total + 1, 'REVIEW_TIMING')
    return dict(复核计时=rows, 首次正文观察毫秒=(first - started) // 1_000_000, 复核观察总毫秒=total)


def run(exchange, target):
    """从原窗口取得本轮唯一开发预留和真实二版交接。原归属证明完整通过后，只追加本轮独立复核计时。"""
    ready, reservation, meter = owner._develop(exchange, target)
    reviewer, packet, permit = owner._preflight(exchange, ready, reservation)
    challenges = deepcopy(reviewer.reports)
    require(type(challenges) is list and len(challenges) == 2, 'REVIEW_METER')
    # 使用同一复核器，不从窗口取计量，不对已签收的候选重开复核。时钟不介入原资格和许可判断。
    opinion, clocks = _timed_opinion(exchange, reviewer, packet, permit)
    reports = deepcopy(reviewer.reports)
    result, tokens = owner._submit(exchange, reviewer, opinion)
    data = owner._ownership(result, tokens, meter)
    # 原挑战不能被第三轮覆盖，交付与冷启也不得改写同一批用量；不凭异批相同总数补齐缺失记录。
    require(_strict(reports[:2], challenges) and _strict(reports, reviewer.reports), 'REVIEW_METER')
    return {**data, **_measurement(reports, clocks, data['交接']['复核用量'])}
