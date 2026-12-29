"""T07 真实双仓提议后的原件漂移。仅限一题和既有单次审批，不申请测试、独立复核或个人问答。"""
import re

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


_MODE = 'w20-changes'


def _checked(mode, window, transport, usage):
    """按本次实装窗口的原始回报和唯一传输核对漂移结果，仅返回脱敏计数与固定图名。"""
    require(type(mode) is str and mode == _MODE, 'WINDOW_SCOPE')
    require(type(window) is dict and set(window) == {'mode', 'frames', 'bytes', 'result', 'images', 'extra'}, 'WINDOW_SCOPE')
    frames, size = window['frames'], window['bytes']
    require(type(frames) is int and 1 <= frames <= 32 and type(size) is int and size > 0, 'PROGRESS')
    # 两次后续编辑只用于检查原件变化，不计入模型写入或审批执行。旧提议没有可结算的开发终态。
    images = [f'实提议-{label}-1280.png' for label in ('待批写入', '重提写入', '反向失效')]
    result = dict(写入=1, 命令=0, 失效=2, 重提新许可=True, 后续编辑保留=2, 回执=1, 旧待办失效=True,
                  原回合待核实=True, 下游未启动=1)
    require(_strict(window, dict(mode=mode, frames=frames, bytes=size, result=result, images=images, extra=0)), 'SETTLEMENT')
    # 原服务的回合仍未知，项目提议本身须只有一次完整传输。拒绝重复、未验收回包或用真假值伪装次数。
    require(type(transport) is dict and type(transport.get('http')) is list and len(transport['http']) == 1, 'TRANSPORT')
    row, = transport['http']
    require(type(row) is dict and _strict([transport.get('attempts'), transport.get('completed'), row.get('index'),
                                          row.get('attempts'), row.get('status')], [1, 1, 0, 1, 200]), 'TRANSPORT')
    # 进度末帧只是一份采样。字节、用量和时长都采用完整回执，不估算费用。
    require({'verified', 'requestBytes', 'responseBytes', 'elapsedMs'} <= row.keys(), 'TRANSPORT')
    require(type(usage) is dict and 'total_tokens' in usage, 'METER')
    meter = _meter(transport, usage)
    require(size <= meter['响应字节'], 'PROGRESS')
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=frames, 响应字节=meter['响应字节'], 请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'],
                费用=None, 额外窗口=0, 结果=result, 截图=images)


def run(mode, exchange, target):
    """使用受控双仓的单题原生预检和投递。仅收到本轮实装原窗开始凭据后准备，失败不重发或改投。"""
    require(type(mode) is str and mode == _MODE and type(target) is RelayConfig, 'WINDOW_SCOPE')
    require(type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    accepted = exchange(dict(scenario='w20', mode=mode))
    require(_strict(accepted, dict(begin=True, mode=mode, installed=True)), 'WINDOW_SCOPE')
    # 始终由双仓宿主复核原生身份、配置和关联，不从个人问答借四证，也没有合成提议回退。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    window, usage = live.tracked_round(developer, exchange, reservation)
    return _checked(mode, window, developer.relay.report, usage)
