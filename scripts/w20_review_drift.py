"""R7 普通工作区复核签收前原件变化。仅使用本轮虚构开发及独立复核，不提供单独命令行或补发入口。"""
import re

from . import project_live as live
from . import project_trial as trial
from . import w20_ownership as owner
from .codex_probe import require
from .codex_stream import _Rejected, _usage
from .codex_trial import MAX_STREAM, _strict
from .project_relay import RelayConfig
from .w20_login import _meter


def _transport(report, usage):
    """按开发端唯一一次真实传输重算用量。计数不能由布尔值顶替，费用未知，拒绝附加正文或原始身份。"""
    require(type(report) is dict and set(report) == {'attempts', 'completed', 'http'}
            and type(report['http']) is list and len(report['http']) == 1, 'TRANSPORT')
    row, = report['http']
    require(type(row) is dict and set(row) == {'index', 'status', 'attempts', 'verified', 'requestBytes',
                                               'responseBytes', 'elapsedMs'}, 'TRANSPORT')
    # 原解析器复验实际分项与总量，异常只换成固定计量短码，不对外导出原始字段或推算缺失值。
    try:
        require(_strict(usage, _usage(usage)), 'METER')
    except _Rejected:
        raise ValueError('METER') from None
    meter = _meter(report, usage)
    require(meter['请求字节'] <= 65536 and meter['响应字节'] <= MAX_STREAM and meter['实报Token'] < 2**53, 'METER')
    # 原中转回执只包含单笔数字和协议核验结果，不得混入其他题、其他端点或第二次请求。
    expected = dict(index=0, status=200, attempts=1, verified=True, requestBytes=meter['请求字节'],
                    responseBytes=meter['响应字节'], elapsedMs=meter['耗时毫秒'])
    require(_strict(report, dict(attempts=1, completed=1, http=[expected])), 'TRANSPORT')
    return meter


def _develop(exchange, target):
    """沿用项目原生七项预检、单次预留和真实开发。对照同帧许可与进度，只留最后一个可见序号及累计字节。"""
    developer = live._prepare(target)
    require(type(developer) is trial.ApprovedRun and callable(developer.recheck), 'PROJECT_CHANNEL')
    case, = developer.batch.cases
    require(type(case) is str and re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    # 原 tracked_round 负责预留格式、首次业务许可和候选同源。本层另外核对冷启后返回的帧数未被调换。
    frames = received = 0
    claimed = None

    def forwarded(row):
        """观察已核准的同题业务，不代答授权。每个进度须属于本次原尝试，完整候选不替代任何缺失帧。"""
        nonlocal frames, received, claimed
        require(row['case'] == case and row['attemptId'] == reservation['reserved'], 'BINDING')
        if 'progress' in row:
            step = row['progress']
            size = step['bytes']
            # 末帧可能因限频小于总字节。只核实际展示过的累计值，不把最终用量伪作最后一帧。
            require(claimed and frames < 32 and type(size) is int and size > received and
                    _strict(step, dict(seq=frames + 1, bytes=size)), 'PROGRESS')
            frames, received = frames + 1, size
        elif 'answer' not in row:
            links = row['links']
            require(claimed is None and set(links) == {'thread', 'turn', 'installation'}, 'BINDING')
            claimed = set(links.values())
            require(len(claimed) == 3 and all(re.fullmatch('[0-9a-f]{64}', item) for item in claimed), 'BINDING')
        return exchange(row)

    ready, usage = live.tracked_round(developer, forwarded, reservation)
    meter = _transport(developer.relay.report, usage)
    # 首帧即时报告，此后两帧相隔至少 150 毫秒。计时取整最多相差一毫秒，不允许伪造进度。
    require(0 < frames <= received <= meter['响应字节'] and meter['耗时毫秒'] + 1 >= (frames - 1) * 150, 'PROGRESS')
    return ready, reservation, claimed, meter, dict(frames=frames, bytes=received)


def _review(exchange, ready, reservation, claimed):
    """复用两个空会话挑战和唯一正式复核。首帧与终帧须来自同一独立身份，原文件仍由窗口在转交前才改变。"""
    require(type(ready) is dict and set(ready) == {'manualReview'}, 'HANDOFF')
    source = ready['manualReview'].get('input') if type(ready['manualReview']) is dict else None
    require(type(source) is dict and _strict(source.get('planVersion'), 1) and type(source.get('test')) is dict
            and source['test'].get('attemptId') != reservation['reserved'], 'HANDOFF')
    sent = False

    def once(row):
        """不替代原服务核权。只有明确肯定的原候选可触发本轮反例；认证失败仍按原号一次交还未启动事实。"""
        nonlocal sent
        require(not sent, 'SPENT')
        if 'reviewFrame' in row:
            require(claimed.isdisjoint(row['links'].values()), 'BINDING')
        if 'opinion' in row:
            sent = True
            opinion = row['opinion']
            # 原认证失败分支由 owner._opinion 通知后抛出 IDENTITY，不得据此登记已收到候选。
            if opinion['status'] != 'authentication_required':
                require(opinion['status'] == 'candidate' and opinion['columns'] is True
                        and opinion['empty'] is True, 'OPINION')
        return exchange(row)

    result, tokens = owner._review(once, ready, reservation)
    require(sent and type(tokens) is list and len(tokens) == 3 and
            all(type(n) is int and 0 < n < 2**53 for n in tokens), 'METER')
    return result, tokens


def _delivery(report):
    """按实装工作区的四个审批时点和两版交付检查。复核前改动使本次依据失效，不能套用已验收或提交后变化的结果。"""
    require(type(report) is dict and set(report) == {'evidence', 'settled', 'delivered'}, 'REPORT')
    approval = trial._confirmed('allow-command', dict(evidence=report['evidence'], settled=report['settled']),
                                delivery_width=1280, desk=True)
    images = ['首版退回意见', '新版待补测', '本版补测回执', '复核未签收', '旧依据失效', '冷启仍失效']
    # 二版审批与补测已经发生，原复核只可保留未决尝试。不得生成正式复核回执、退还名额或覆盖用户修改。
    expected = dict(宽度=1280, 高度=900, 窗口=1, 布局核对=True, 原任务不变=True, 分工版=1,
                    写入=1, 命令启动=1, 命令正常退出=1, 用户备注保留=True, 服务约定未变=False,
                    用户修改保留=True, 虚构用例单独新增=True,
                    首版=dict(阶段='已退回', 测试项=1, 原回执一致=True, 独立复核=False, 已提交=False),
                    二版=dict(阶段='旧依据失效', 测试项=2, 意见核对=['01'], 复核尝试=1, 复核回执=0,
                            已提交=False, 已验收=False, 核对意见均失效=True),
                    计量=dict(尝试=3, 额度=3, 已用=2, 预留=1, 占用=1, 模拟事件=0),
                    截图=[f'双仓交付-{stage}-1280.png' for stage in images])
    require(_strict(report['delivered'], expected), 'DELIVERY_PROOF')
    return approval, expected


def _proof(result, tokens, meter, progress):
    """只认原管道转交后明确返回的未决状态和冷启回查。断线、成功、迟到或额外字段均不生成通过证据。"""
    require(type(result) is dict and set(result) == {'frames', 'bytes', 'settled', 'review', 'report', 'drift'}, 'HANDOFF')
    require(result['settled'] == 'done' and result['review'] == 'unknown', 'HANDOFF')
    require(_strict({key: result[key] for key in progress}, progress), 'PROGRESS')
    approval, delivered = _delivery(result['report'])
    # 只有服务未签收且原状态经同库冷启保留才通过，不能用进程退出或自行断管代替业务判定。
    drift = dict(开发在途绑定=True, 复核正文在途绑定=True, 原肯定候选同源=True, 首次交付前等长改动=1, 正式回包转交=1,
                 服务结果='unknown', 本机尝试待核实=1, 同库冷启=1, 冷启新增尝试=0, 冷启新增投递=0, 额外窗口=0)
    require(_strict(result['drift'], drift), 'REVIEW_DRIFT')
    return dict(来源='本机 Codex 与已选第三方及 Antigravity', 场景='T09', 操作='脚本代点', 开发计量=meter,
                开发用量=meter['实报Token'], 进度次数=progress['frames'], 进度字节=progress['bytes'],
                响应字节=meter['响应字节'], 复核用量=tokens, 复核费用=None, 审批=approval, 交付=delivered, 变化=drift)


def run(exchange, target):
    """仅由外层实装控制器注入一次性目标与单行通道。无备用客户端、原件写入或补发路径，失败交外层按原批留档。"""
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    start = exchange(dict(scenario='workbench', mode='w20-review-drift'))
    require(type(start) is dict and set(start) == {'begin', 'build'} and start['begin'] is True
            and type(start['build']) is str and re.fullmatch('[0-9a-f]{64}', start['build']), 'WINDOW_SCOPE')
    # 原生预检和唯一业务均需本批原窗在场。只有开发完整结算并取得原任务收件后才可进入独立复核。
    ready, reservation, claimed, meter, progress = _develop(exchange, target)
    result, tokens = _review(exchange, ready, reservation, claimed)
    return _proof(result, tokens, meter, progress)
