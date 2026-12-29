"""T14 普通工作区实装专用。仅一份虚构双仓提议，换任和重入时只核原申请，最后单独拒绝。"""
import re

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


def _progress(window):
    """核实原窗控制帧，返回实收帧数、最后一次进度和按序图名。拒绝与批准、断开或等待未知必须区分。"""
    require(type(window) is dict and set(window) == {'settled', 'frames', 'bytes', 'visit', 'images', 'extra'}, 'WINDOW_SCOPE')
    frames, size = window['frames'], window['bytes']
    require(type(frames) is int and 1 <= frames <= 32 and type(size) is int and frames <= size, 'PROGRESS')
    # 同窗目录返回不旋转印记。其余六次应在相同申请上各自重新核权，换任不能替代改派。
    images = ['T14-换任待批-1280.png', 'T14-重入原申请-1280.png']
    result = dict(场景='T14', 原申请=1, 核对次数=7, 新印记=6, 目录返回保持=True, 换任交付不变=True, 离开拒绝读取=True,
                  独立拒绝=1, 任务尝试=1, 开发结算='已停止', 写入=0, 命令=0, 复核=0, 额外窗口=0)
    expected = dict(settled='stopped', frames=frames, bytes=size, visit=result, images=images, extra=0)
    require(_strict(window, expected), 'SETTLEMENT')
    return expected


def _checked(window, transport, usage):
    """只核本次原生完整响应及一笔真实投递。进度帧可能早于最后一块，字节与用量取 transport 和 usage 原值。"""
    proof = _progress(window)
    require(type(transport) is dict and type(transport.get('http')) is list and len(transport['http']) == 1, 'TRANSPORT')
    row, = transport['http']
    # 布尔值不能代替尝试次数。核完用途和状态才允许复用原生单题计量，不补造时长或费用。
    require(type(row) is dict and _strict([transport.get('attempts'), transport.get('completed'), row.get('index'),
                                          row.get('attempts'), row.get('status')], [1, 1, 0, 1, 200]), 'TRANSPORT')
    require({'verified', 'requestBytes', 'responseBytes', 'elapsedMs'} <= row.keys(), 'TRANSPORT')
    require(type(usage) is dict and 'total_tokens' in usage, 'METER')
    meter = _meter(transport, usage)
    # 复查限频和原生传输上限。最后一个跟踪帧不能大于已完整收下的响应。
    require(proof['bytes'] <= meter['响应字节'] <= 4194304 and meter['请求字节'] <= 65536, 'PROGRESS')
    require(meter['耗时毫秒'] + 1 >= (proof['frames'] - 1) * 150, 'TIMING')
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=proof['frames'], 响应字节=meter['响应字节'], 请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'],
                费用=None, 额外窗口=0, 结果=proof['visit'], 截图=proof['images'])


def run(exchange, target):
    """只由实装主控传入目标和管道。等待普通入口确认后用原双仓预检与唯一预留发题，未决、中断均不补发。"""
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    accepted = exchange(dict(scenario='workbench', mode='w20-visit'))
    require(type(accepted) is dict and set(accepted) == {'begin', 'build'} and accepted['begin'] is True and
            type(accepted['build']) is str and re.fullmatch('[0-9a-f]{64}', accepted['build']), 'WINDOW_SCOPE')
    # 仅允许项目提议端，不能借个人问答四证或合成通道代替首次取权。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    window, usage = live.tracked_round(developer, exchange, reservation)
    return _checked(window, developer.relay.report, usage)
