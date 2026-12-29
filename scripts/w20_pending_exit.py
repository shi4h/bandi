"""仅实装 T12 的待批退出对照。原生开发提议已完整接收，未做写入决定，不把退出当成停止回执。"""
import re

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


def _pending(window):
    """逐项检查首窗、主动退出和冷启。窗口只返回观测结果，不可补报未收到的项目结算或把过期当作用户拒绝。"""
    require(type(window) is dict and set(window) == {'frames', 'bytes', 'pending', 'images', 'extra'}, 'WINDOW_SCOPE')
    frames, size = window['frames'], window['bytes']
    require(type(frames) is int and 1 <= frames <= 32 and type(size) is int and frames <= size, 'PROGRESS')
    # 旧命令从未提交，更换印记与旧总览无目标只证明旧入口失效，不宣称另有一次服务拒绝。
    images = ['T12-取消退出仍待批-1280.png', 'T12-重开原申请失效-1280.png']
    result = dict(场景='T12', 原申请=1, 关闭面板后待批=1, 取消退出=1, 未保存提示=1, 取消后原稿保留=True,
                  明确退出=1, 同库冷启=1, 重开失效=1, 自然过期=False, 旧入口='已失效', 原印记更换=True,
                  旧决定提交=0, 开发结算='未收到', 未决尝试=1, 保留占用=1, 批准=0, 拒绝=0, 写入=0, 命令=0, 复核=0, 重开新增投递=0)
    expected = dict(frames=frames, bytes=size, pending=result, images=images, extra=0)
    require(_strict(window, expected), 'RECOVERY')
    return expected


def _checked(window, transport, usage):
    """交叉核对本次单题进度与中转原始计量。只有完整提议才有用量，末次进度字节不代替实际响应大小。"""
    proof = _pending(window)
    require(type(transport) is dict and type(transport.get('http')) is list and len(transport['http']) == 1, 'TRANSPORT')
    row, = transport['http']
    # 重发、错误码、超时与合成帧均不能作为本批实际投递。拒绝真假值替代请求次数。
    require(type(row) is dict and _strict([transport.get('attempts'), transport.get('completed'), row.get('index'),
                                          row.get('attempts'), row.get('status')], [1, 1, 0, 1, 200]), 'TRANSPORT')
    require({'verified', 'requestBytes', 'responseBytes', 'elapsedMs'} <= row.keys(), 'TRANSPORT')
    require(type(usage) is dict and 'total_tokens' in usage, 'METER')
    meter = _meter(transport, usage)
    # 当前跟踪端首块即报，后续限频。实际传输按本轮完整计量，不根据重开占用数重新入账。
    require(proof['bytes'] <= meter['响应字节'] <= 4194304 and meter['请求字节'] <= 65536, 'PROGRESS')
    require(meter['耗时毫秒'] + 1 >= (proof['frames'] - 1) * 150, 'TIMING')
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=proof['frames'], 响应字节=meter['响应字节'], 请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'],
                费用=None, 额外窗口=0, 结果=proof['pending'], 截图=proof['images'])


def run(exchange, target):
    """仅实装主控交入单题目标。等待本人入口明确核对虚构样本，沿用项目预检、唯一预留和接收，不交接复核。"""
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    accepted = exchange(dict(scenario='workbench', mode='w20-pending-exit'))
    require(type(accepted) is dict and set(accepted) == {'begin', 'build'} and accepted['begin'] is True and
            type(accepted['build']) is str and re.fullmatch('[0-9a-f]{64}', accepted['build']), 'WINDOW_SCOPE')
    # 单次真实控制器与 qsim 分开。冷启仅在本机复查未决占用，不再为原题建立新批次。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    window, usage = live.tracked_round(developer, exchange, reservation)
    return _checked(window, developer.relay.report, usage)
