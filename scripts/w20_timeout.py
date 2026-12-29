"""第四候选普通工作区仅核原提议等待超时。无二次投递、审批执行、改时或重开。"""
import re

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


def _observation(row):
    """三个相对时间来自控制器和服务两处。保留原窗可能仍然可点的旧按钮，不把观察改写为即时撤下。"""
    require(type(row) is dict, 'OBSERVATION')
    span, lost, end = (row.get(key) for key in ('跟踪毫秒', '失联毫秒', '失效毫秒'))
    require(all(type(n) is int for n in (span, lost, end)), 'TIMING')
    # 原服务按单调时钟等 100 秒，提议管道的 105 秒控制器超时不能替代。原审批有效期仍是完整十分钟。
    require(100000 <= span < 105000 and 100000 <= lost <= span + 50 and lost - 50 <= end < 600000, 'TIMING')
    panel, pending, notice = (row.get(key) for key in ('静置面板', '重读前申请', '原页提示秒'))
    require(type(notice) is int and notice in (0, 100), 'OBSERVATION')
    require(panel in ('仍可点允许', '待批已锁定', '已失效') and pending == '已失效', 'OBSERVATION')
    require(abs(end - lost) <= 50, 'TIMING')
    # 过期后送一次明确无执行效果的旧拒绝意图。决议仍为零，不记为一次拒绝或一份停止回执。
    expected = dict(场景='T07', 原申请=1, 发送前提示秒=100, 原页提示秒=notice, 原申请有效毫秒=600000,
                    跟踪毫秒=span, 失联毫秒=lost, 失效毫秒=end, 静置面板=panel, 重读前申请=pending,
                    失效原因='步骤或授权已变化', 自然到期=False, 重开=0, 提议待核实=True, 开发结算='未收到',
                    旧入口='已失效', 旧拒绝意图='REVISION_CONFLICT', 外发意图='INVALID_REQUEST', 直接执行意图='INVALID_REQUEST',
                    未决尝试=1, 保留占用=1, 批准=0, 拒绝=0, 领取=0, 回执=0, 写入=0, 命令=0, 复核=0, 补发=0)
    require(_strict(row, expected), 'OBSERVATION')
    return expected


def _checked(window, transport, usage):
    """交叉核对原窗事实、原生用量与唯一真实传输。开发尝试仍未结算，不能因此扣除已完成收件的调用。"""
    require(type(window) is dict and set(window) == {'timeout', 'frames', 'bytes', 'images', 'extra'}, 'WINDOW_SCOPE')
    frames, size = window['frames'], window['bytes']
    require(type(frames) is int and 1 <= frames <= 32 and type(size) is int and frames <= size, 'PROGRESS')
    result = _observation(window['timeout'])
    # 固定图名和顺序。静置状态先留证，再由原服务重读，不能用其他样本或重开时的失效图代替。
    images = [f'T07-{name}-1280.png' for name in ('发送前时限', '原授权有效期', '超时后原面板', '重读原申请', '提议待核实')]
    require(_strict(window, dict(frames=frames, bytes=size, timeout=result, images=images, extra=0)), 'WINDOW_SCOPE')
    require(type(transport) is dict and type(transport.get('http')) is list and len(transport['http']) == 1, 'TRANSPORT')
    row, = transport['http']
    # 计时只记实际中转耗时，不含等待决定。初次投递后没有重试、复核或第二条实传。
    require(type(row) is dict and _strict([transport.get('attempts'), transport.get('completed'), row.get('index'),
                                          row.get('attempts'), row.get('status')], [1, 1, 0, 1, 200]), 'TRANSPORT')
    require({'verified', 'requestBytes', 'responseBytes', 'elapsedMs'} <= row.keys(), 'TRANSPORT')
    require(type(usage) is dict and 'total_tokens' in usage, 'METER')
    meter = _meter(transport, usage)
    require(size <= meter['响应字节'] <= 4194304 and meter['请求字节'] <= 65536, 'PROGRESS')
    require(meter['耗时毫秒'] + 1 >= (frames - 1) * 150, 'TIMING')
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=frames, 响应字节=meter['响应字节'], 请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'],
                费用=None, 额外窗口=0, 结果=result, 截图=images)


def run(exchange, target):
    """仅在本轮实装的普通工作区主动核准后接入原双仓单题通道。窗口等待和项目服务等待沿用各自原期限。"""
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    accepted = exchange(dict(scenario='workbench', mode='w20-timeout'))
    require(type(accepted) is dict and set(accepted) == {'begin', 'build'} and accepted['begin'] is True and
            type(accepted['build']) is str and re.fullmatch('[0-9a-f]{64}', accepted['build']), 'WINDOW_SCOPE')
    # 固定首题的申请、预留与进度，申请未决定时不会开始另一轮，也不会转交独立复核。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    window, usage = live.tracked_round(developer, exchange, exchange(dict(case=case)))
    return _checked(window, developer.relay.report, usage)
