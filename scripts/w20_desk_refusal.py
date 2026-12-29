"""普通实装工作区的三条拒测路线。每批只复用一次真实提议，原审批及后续决定由原主窗处理。"""
import re

from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_review_drift import _develop


_BRANCHES = {
    'w20-refusal-keep': ('拒测保留', 1440),
    'w20-refusal-undo': ('拒测后撤销', 1280),
    'w20-refusal-command': ('拒测后重提', 1024),
}


def _terminal(mode, window, progress):
    """只接受本批预先选定的后续效果和五个时点。原命令始终拒绝，不能用重提成功替换原拒绝事实。"""
    require(type(mode) is str and mode in _BRANCHES and type(window) is dict, 'WINDOW_SCOPE')
    name, width = _BRANCHES[mode]
    command, undo = mode == 'w20-refusal-command', mode == 'w20-refusal-undo'
    extra = int(command or undo)
    # 即使没有继续申请，也要在原窗保留已写差异，不能仅凭拒绝按钮消失就判断工作已经结束。
    require(type(window.get('refusal')) is dict, 'SETTLEMENT')
    span = window['refusal'].get('静置毫秒')
    require(type(span) is int and 1200 <= span < 100000, 'TIMING')
    steps = ('写入申请', '已写回执', '拒绝测试', '另批静置' if extra else '保留差异', '终态')
    images = [f'{name}-{step}-{width}.png' for step in steps]
    # 一份拒绝决定与其选择的后续申请原子登记，不能凭空再造一条窗口提议或给新动作一次隐式批准。
    result = dict(场景='T07', 分支=name, 宽度=width, 写入=1, 原命令拒绝=1, 原命令领取=0, 原命令回执=0,
                  原拒绝可查=True, 申请=2+extra, 决定记录=3+extra, 静置毫秒=span, 新号待批=extra, 旧号拒绝冲突=extra,
                  新号批准=extra, 领取=1+extra, 实际回执=1+extra, 关联原写入=True, 撤销=int(undo), 命令=int(command),
                  命令退出码=0 if command else None, 已写保留=not undo, 备注保留=True, 原尝试='已完成' if command else '已停止',
                  保留占用=0, 补样=0, 复核=0, 补发=0)
    # 原控制器收到 done 后须在未补样的原管道正常结束，拒绝和反向许可只允许原服务签发 stopped。
    expected = dict(settled='done' if command else 'stopped', frames=progress['frames'], bytes=progress['bytes'],
                    refusal=result, images=images, extra=0)
    if command:
        expected['review'] = 'unused'
    require(_strict(window, expected), 'SETTLEMENT')
    return result, images


def run(mode, exchange, target):
    """仅在一份新批中确认一种分支。核验首帧后复用单题控制器，不连接复核端，不按失败结果重试。"""
    require(type(mode) is str and mode in _BRANCHES, 'SCENARIO')
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    start = exchange(dict(scenario='workbench', mode=mode))
    require(type(start) is dict and set(start) == {'begin', 'build'} and start['begin'] is True and
            type(start['build']) is str and re.fullmatch('[0-9a-f]{64}', start['build']), 'WINDOW_SCOPE')
    # 原通道核验同题、唯一额度、原生进度和完整用量。应用侧只收本次固定结果，费用未知保持空值。
    window, _, _, meter, progress = _develop(exchange, target)
    result, images = _terminal(mode, window, progress)
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=progress['frames'], 进度字节=progress['bytes'], 响应字节=meter['响应字节'],
                请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'], 费用=meter['费用'], 额外窗口=0, 结果=result, 截图=images)
