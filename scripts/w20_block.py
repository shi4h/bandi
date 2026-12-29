"""W20 已装双仓单次许可对照。只允许本轮一题真实表头提议，决定和账本由原窗口独立核对。"""
import re

from . import project_live as live
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


_ENDING = {'w20-block-write': '拒绝写入', 'w20-block-test': '拒绝测试', 'w20-block-undo': '单独撤销'}


def _expected(mode):
    """按独立场景返回准确的本机效果。撤销是另一次写入，不能解释为拒写、完成测试或原回合已结束。"""
    require(mode in _ENDING, 'WINDOW_SCOPE')
    if mode == 'w20-block-undo':
        return dict(写入=2, 命令=0, 回执=2, 独立反向许可=True, 原操作及时间可查=True, 原备注保留=True,
                    并发批准请求=4, 原回合待核实=True)
    # 获准写入的两个并发决定，必须只有一次生效。拒绝测试后不能用撤销把差异抹掉。
    writes = int(mode == 'w20-block-test')
    result = dict(写入=writes, 命令=0, 拒绝=1, 回执=writes, 结算='stopped', 旧待办失效=True, 重交冲突=True,
                  并发批准请求=2 * writes)
    # 两个不同请求争用旧印记与重交同一请求属于不同校验。拒测前须保留原写入唯一性和明确的异义冲突。
    if writes:
        result['同号核验'] = dict(同号重读=True, 同号异义拒绝=True, 写入=1, 命令=0, 允许=1, 已领取=1, 回执=1)
    return result


def _checked(mode, window, transport, usage):
    """核实本次窗口结果、进度与唯一完整中转响应。只输出固定枚举、计数和图片短名，费用无依据保留空值。"""
    expected = _expected(mode)
    require(type(window) is dict and set(window) == {'mode', 'frames', 'bytes', 'result', 'images', 'extra'}, 'WINDOW_SCOPE')
    images = ['实提议-待批写入-1280.png', '实提议-' + _ENDING[mode] + '-1280.png']
    frames, size = window['frames'], window['bytes']
    # 拒绝用真假值代替单次计数或零号位置。Python 普通比较把 True 当成 1，会误收错误类型的汇总。
    require(type(transport) is dict and type(transport.get('http')) is list and len(transport['http']) == 1, 'TRANSPORT')
    row, = transport['http']
    require(type(row) is dict and _strict([transport.get('attempts'), transport.get('completed'),
                                          row.get('index'), row.get('attempts')], [1, 1, 0, 1]), 'TRANSPORT')
    # 采用双仓预留所属的原生计量。进度帧经过抽样，最后一帧不能代替完整字节数。
    meter = _meter(transport, usage)
    require(type(frames) is int and 1 <= frames <= 32, 'PROGRESS')
    require(type(size) is int and 0 < size <= meter['响应字节'], 'PROGRESS')
    require(_strict(window, dict(mode=mode, frames=frames, bytes=size, result=expected, images=images, extra=0)), 'SETTLEMENT')
    # 拒绝或反向操作的批准次数是本机操作计数，不能合入外部调用，原复核与个人问答均不启动。
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=frames, 响应字节=meter['响应字节'], 请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'],
                费用=None, 额外窗口=0, 结果=expected, 截图=images)


def run(mode, exchange, target):
    """仅由已安装候选控制器调用。匹配本次原窗决定，按 target 独立预检、预留及出站，再查审批。失败不重试。"""
    require(type(mode) is str and mode in _ENDING and type(target) is RelayConfig, 'WINDOW_SCOPE')
    require(type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    accepted = exchange(dict(scenario='w20', mode=mode))
    require(_strict(accepted, dict(begin=True, mode=mode, installed=True)), 'WINDOW_SCOPE')
    # 使用原项目宿主，绝不借用个人问答的四证或安装前的合成凭据。真正出站时仍重验已选配置与原生程序。
    developer = live._prepare(target)
    case, = developer.batch.cases
    require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    window, usage = live.tracked_round(developer, exchange, reservation)
    return _checked(mode, window, developer.relay.report, usage)
