"""T13 普通工作区的单次双仓实测。只核对当批在途归属和班底原件，不打开外部历史，不授予续发资格。"""
from copy import deepcopy
from pathlib import Path
import re
from shutil import which

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_agy_input import project
from .project_delivery import Reviewer, _check, _proof
from .project_relay import RelayConfig
from .w20_login import _meter


def _links(value):
    """验证复核客户端的三个不重复盐化摘要，原生会话号、配置挑战及题号均不进入本机观察通道。"""
    require(type(value) is dict and set(value) == {'session', 'turn', 'installation'}, 'BINDING')
    require(all(type(item) is str and re.fullmatch('[0-9a-f]{64}', item) for item in value.values()), 'BINDING')
    require(len(set(value.values())) == 3, 'BINDING')
    return value.copy()


def _opinion(exchange, reviewer, packet, permit):
    """在本次复核正文首帧要求包外控制器核实原预留。观察不代替核权，只有同一正式回执才能交给原服务。"""
    seen = None
    attempt = packet['attemptId']

    def observed(links):
        """仅发送本机尝试号及当批摘要副本。先锁定一次通知，再等待本机观察，断管不补帧。"""
        nonlocal seen
        require(seen is None, 'OBSERVER')
        seen = _links(links)
        reply = exchange(dict(reviewFrame=attempt, links=seen.copy()))
        require(_strict(reply, dict(observed=attempt)), 'OBSERVER')
        return True

    opinion = reviewer.review(packet, permit, observed=observed)
    # 明确未登录不等于已经接收业务正文。原样交由既有服务处理未启动，绝不能把该批次判为归属通过。
    if seen is None and _strict(opinion, dict(attemptId=attempt, status='authentication_required')):
        exchange(dict(opinion=opinion))
        raise ValueError('IDENTITY')
    require(seen is not None and type(opinion) is dict and _strict(opinion, dict(attemptId=attempt,
            status='candidate', links=seen, columns=opinion.get('columns'), empty=opinion.get('empty'))), 'BINDING')
    require(type(opinion['columns']) is bool and type(opinion['empty']) is bool, 'OPINION')
    return opinion


def _preflight(exchange, ready, reservation):
    """按原预留重建二版投影及连续核权，返回当批复核器、原件和许可。两个挑战均在业务观察开始前完成。"""
    require(type(ready) is dict and set(ready) == {'manualReview'}, 'HANDOFF')
    packet = deepcopy(ready['manualReview'])
    project(packet)
    require(packet['attemptId'] != reservation['reserved'], 'HANDOFF')
    permit = _check(packet, exchange)

    def current():
        """每次挑战必须重新确认同一个工作区授权，不能由包外控制器代答。"""
        require(permit(packet) is True, 'REVOKED')

    current()
    binary = which('agy.exe')
    require(binary is not None, 'CLIENT')
    reviewer = Reviewer(Path(binary).resolve(strict=True), authorized=True)
    reviewer.preflight(current=current)
    return reviewer, packet, permit


def _submit(exchange, reviewer, opinion):
    """原生客户端确认完整结束才转交。签收后返回同一次交付和三项实报用量，首帧观察不能代替本人接受。"""
    result = exchange(dict(opinion=opinion))
    require(opinion['columns'] and opinion['empty'], 'OPINION')
    tokens = [row['实报用量']['totalTokens'] for row in reviewer.reports]
    require(len(tokens) == 3 and all(type(n) is int and n > 0 for n in tokens), 'METER')
    return result, tokens


def _review(exchange, ready, reservation):
    """沿用原归属核验顺序，只返回既有交付与用量；原模式不采额外时点，也不接收外部计量。"""
    reviewer, packet, permit = _preflight(exchange, ready, reservation)
    opinion = _opinion(exchange, reviewer, packet, permit)
    return _submit(exchange, reviewer, opinion)


def _ownership(result, tokens, meter):
    """重核包内开发和复核的原交付，额外交叉核对首帧、原库冷启和计量。输出不含任何线程号、摘要值或路径。"""
    require(type(result) is dict and set(result) == {'frames', 'bytes', 'settled', 'review', 'report', 'owner'}, 'HANDOFF')
    require(result['settled'] == 'done' and result['review'] == 'reviewed', 'HANDOFF')
    frames, received = result['frames'], result['bytes']
    require(type(frames) is int and 1 <= frames <= 32 and type(received) is int
            and frames <= received <= meter['响应字节'], 'PROGRESS')
    # 本地开发提议和二版独立复核是两次不同的原生调用，不能将本机补测算作第三次原生调用。
    approval, delivered = _proof(result['report'], 1280, desk=True)
    delivery = dict(操作='脚本代点', 开发用量=meter['实报Token'], 进度次数=frames, 响应字节=meter['响应字节'],
                    复核用量=tokens, 审批=approval, 交付=delivered, 手动补样入口=True, 仅核对一项时阻断提交=True,
                    重开只展开第二项=True, 首版只读可查=True)
    # 冷启只验证班底已保存的原回执。缺乏客户端重接证据必须保持未知，不能据此显示原会话可续接。
    owner = dict(开发在途绑定=True, 开发候选同源=True, 复核正文在途绑定=True, 复核候选同源=True,
                 本机尝试=3, 同库冷启=1, 原任务一致=True, 原尝试一致=True, 原复核回执一致=True, 原交付已验收=True,
                 冷启新增尝试=0, 冷启新增投递=0, 新增窗口=0, 原生续接=None, 原生停止=None)
    images = ['T13-冷启原交付-1280.png']
    require(_strict(result['owner'], dict(归属=owner, 截图=images)), 'BINDING')
    return dict(来源='本机 Codex 与已选第三方及 Antigravity', 场景='T13', 交接=delivery, 开发计量=meter, 归属=owner, 截图=images)


def _develop(exchange, target):
    """原服务开始后才预检、许可和单次开发。返回原服务的二版收件、预留和开发计量，不提供重试或重开入口。"""
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    start = exchange(dict(scenario='workbench', mode='w20-ownership'))
    require(type(start) is dict and set(start) == {'begin', 'build'} and start['begin'] is True
            and type(start['build']) is str and re.fullmatch('[0-9a-f]{64}', start['build']), 'WINDOW_SCOPE')
    # 提议仍由项目七项原生模板及原预留控制。跟踪只能观察已发送后的真实响应字节。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    ready, usage = live.tracked_round(developer, exchange, reservation)
    # 开发传输只能有原题的一次 POST，真实核对复核时才启动 Antigravity。
    meter = _meter(developer.relay.report, usage)
    return ready, reservation, meter


def run(exchange, target):
    """单题实装归属核验。开发、审批和二版复核均使用原通道，保持既有顺序、结果结构和冷启要求。"""
    ready, reservation, meter = _develop(exchange, target)
    result, tokens = _review(exchange, ready, reservation)
    return _ownership(result, tokens, meter)
