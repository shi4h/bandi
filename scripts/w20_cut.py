"""T12 真实提议后的命令中断。每批只领一个新题，窗口重开只查原件与原计量。"""
import re

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


_POINTS = {'w20-cut-before': (1440, ['写入', '批准未领取']),
           'w20-cut-during': (1280, ['写入', '启动']),
           'w20-cut-after': (1024, ['写入', '启动', '正常退出'])}


def _expected(mode):
    """按断点 mode 独立核对许可领取、原物理探针和重开效果。启动或正常退出均不能替代缺失的命令回执。"""
    require(type(mode) is str and mode in _POINTS, 'WINDOW_SCOPE')
    width, marks = _POINTS[mode]
    before = mode == 'w20-cut-before'
    result = dict(宽度=width, 中断时='已授权' if before else '已领取', 重开='已失效' if before else '待核实',
                  观察=marks, 写入=1, 命令回执=0, 旧待办失效=True, 旧决定被拒=True, 原回合待核实=True,
                  重开新增执行=0, 取消退出保留原窗=True)
    # 第二档必须在输入写完但 EOF 尚未发出时失联，且重开前检查器已退出。旧空输入演练不作为证据。
    if mode == 'w20-cut-during':
        result.update(输入写完未关闭=True, 失联后检查器已退出=True)
    return result


def _checked(mode, window, transport, usage):
    """比对原窗返回、唯一原生请求与实报用量。只投影固定动作、计数和图名，拒绝混用其他断点或目录预检结果。"""
    result = _expected(mode)
    images = [f"实提议-{name}-{result['宽度']}.png" for name in ('待批写入', '重开核对')]
    require(type(window) is dict and set(window) == {'mode', 'frames', 'bytes', 'result', 'images', 'extra'}, 'WINDOW_SCOPE')
    frames, size = window['frames'], window['bytes']
    require(type(frames) is int and 1 <= frames <= 32, 'PROGRESS')
    require(_strict(window, dict(mode=mode, frames=frames, bytes=size, result=result, images=images, extra=0)), 'SETTLEMENT')
    # 布尔值不得替代单次计数或序号。完整流独立于界面抽样，响应字节与实际用量均取原来传输。
    require(type(transport) is dict and type(transport.get('http')) is list and len(transport['http']) == 1, 'TRANSPORT')
    row, = transport['http']
    require(type(row) is dict and _strict([transport.get('attempts'), transport.get('completed'), row.get('index'),
                                          row.get('attempts'), row.get('status')], [1, 1, 0, 1, 200]), 'TRANSPORT')
    meter = _meter(transport, usage)
    require(type(size) is int and 0 < size <= meter['响应字节'], 'PROGRESS')
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=frames, 响应字节=meter['响应字节'], 请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'],
                费用=None, 额外窗口=0, 结果=result, 截图=images)


def run(mode, exchange, target):
    """仅在已装候选的原窗核对后，按 target 的单题范围准备真实开发提议。通过 exchange 收回重开结果，不二次领用。"""
    require(type(mode) is str and mode in _POINTS and type(target) is RelayConfig, 'WINDOW_SCOPE')
    require(type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    start = exchange(dict(scenario='w20', mode=mode))
    require(_strict(start, dict(begin=True, mode=mode, installed=True)), 'WINDOW_SCOPE')
    # 服务无问答运行时。仅原项目宿主持有本机选择，沿用固定七项预检、对照原生身份、按次放行与最终重验。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    window, usage = live.tracked_round(developer, exchange, reservation)
    return _checked(mode, window, developer.relay.report, usage)
