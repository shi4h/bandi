"""T15 普通工作区实传一题。在原申请仍待授权时只查简报，最后单独拒绝，不申请测试、复核或第二次投递。"""
import re

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


def _checked(window, transport, usage):
    """核对本次原窗、原申请与唯一真实传输。各项状态、类型和截图逐一比对，拒绝以合成进度或读取次数代替原件。"""
    require(type(window) is dict and set(window) == {'settled', 'frames', 'bytes', 'brief', 'images', 'extra'}, 'WINDOW_SCOPE')
    frames, size = window['frames'], window['bytes']
    require(type(frames) is int and 1 <= frames <= 32 and type(size) is int and size > 0, 'PROGRESS')
    # 甲的现任只有前端权限，仅可见部分；乙真实空项目；未选的丙不得有查询或待决计数。
    images = [f'T15-{label}-1280.png' for label in ('明选两项', '单项待授权', '返回原申请')]
    result = dict(场景='T15', 明选项目=2, 查询次数=[1, 1, 0], 字段=['待决定数', '等待方'], 甲='仅可见部分', 甲待授权=1,
                  甲等待方='等我', 乙待决定=0, 丙未选=True, 原步骤一致=True, 原申请一致=True, 待批未执行=True,
                  独立拒绝=1, 任务尝试=1, 开发结算='已停止', 写入=0, 命令=0, 复核=0, 聊天新增=0, 记忆新增=0)
    require(_strict(window, dict(settled='stopped', frames=frames, bytes=size, brief=result, images=images, extra=0)), 'SETTLEMENT')
    # 双仓提议只认原生投递与完整中转回执，不根据最后一帧估算用量或费用。
    require(type(transport) is dict and type(transport.get('http')) is list and len(transport['http']) == 1, 'TRANSPORT')
    row, = transport['http']
    require(type(row) is dict and _strict([transport.get('attempts'), transport.get('completed'), row.get('index'),
                                          row.get('attempts'), row.get('status')], [1, 1, 0, 1, 200]), 'TRANSPORT')
    require({'verified', 'requestBytes', 'responseBytes', 'elapsedMs'} <= row.keys(), 'TRANSPORT')
    require(type(usage) is dict and 'total_tokens' in usage, 'METER')
    meter = _meter(transport, usage)
    require(size <= meter['响应字节'], 'PROGRESS')
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=frames, 响应字节=meter['响应字节'], 请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'],
                费用=None, 额外窗口=0, 结果=result, 截图=images)


def run(exchange, target):
    """仅接受实装主控的单题目标。先等本人入口确认本题，再经双仓原生预检、同一预留和服务核权，失联不重试。"""
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    accepted = exchange(dict(scenario='workbench', mode='w20-brief-live'))
    require(type(accepted) is dict and set(accepted) == {'begin', 'build'} and accepted['begin'] is True and
            type(accepted['build']) is str and re.fullmatch('[0-9a-f]{64}', accepted['build']), 'WINDOW_SCOPE')
    # 预检与出站复用同一项目宿主，个人问答、合成回执或历史报告均不能放行本题。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    window, usage = live.tracked_round(developer, exchange, reservation)
    return _checked(window, developer.relay.report, usage)
