"""普通工作区原写入后的独立反向决定。只按同一次真实提议核对明确停止，失联或无回执不算通过。"""
import re

from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_review_drift import _develop


_BRANCHES = {'w20-desk-undo': '单独撤销', 'w20-desk-decline': '拒绝撤销'}


def _terminal(mode, window, progress):
    """按预定分支核对原服务结算及四个实窗时点。预览必须先稳定待批，不得把失联作废解释成本人拒绝。"""
    require(type(mode) is str and mode in _BRANCHES and type(window) is dict, 'WINDOW_SCOPE')
    require(window.get('settled') == 'stopped' and type(window.get('undo')) is dict, 'SETTLEMENT')
    span = window['undo'].get('静置毫秒')
    # 第七候选曾把待批反向申请当作非法命令并停止等待。超过轮询周期仍待本人决定，才可核对批准或拒绝。
    require(type(span) is int and 1200 <= span < 100000, 'TIMING')
    branch = _BRANCHES[mode]
    reverse = int(mode == 'w20-desk-undo')
    images = [f'{branch}-{stage}-1280.png' for stage in ('原申请', '写入成功', '预览静置', '终态')]
    # 两支都先有原写入及其回执。拒绝撤销不得产生第二次领取或抹掉已写内容，允许则必须收到关联的撤销回执。
    result = dict(场景='T07', 分支=branch, 原申请=1, 写入=1, 写入回执=1, 反向申请=1, 关联原写入=True,
                  静置毫秒=span, 静置面板='待授权', 反向批准=reverse, 反向拒绝=1-reverse, 反向领取=reverse,
                  反向回执=reverse, 撤销=reverse, 已写保留=not reverse, 备注保留=True, 原尝试='已停止',
                  保留占用=0, 命令=0, 复核=0, 补发=0, 故障=None)
    # 与真实开发最后一次可见进度逐项对照。窗口不能靠同样的总量替换进度帧、附加字段或借用另一分支的图。
    expected = dict(settled='stopped', frames=progress['frames'], bytes=progress['bytes'], undo=result,
                    images=images, extra=0)
    require(_strict(window, expected), 'SETTLEMENT')
    return result, images


def run(mode, exchange, target):
    """实装控制器显式选择一支，握手后只投递一份虚构开发题。失败原样退给原批留证，绝不补发或转交复核。"""
    require(type(mode) is str and mode in _BRANCHES, 'SCENARIO')
    require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    start = exchange(dict(scenario='workbench', mode=mode))
    require(type(start) is dict and set(start) == {'begin', 'build'} and start['begin'] is True
            and type(start['build']) is str and re.fullmatch('[0-9a-f]{64}', start['build']), 'WINDOW_SCOPE')
    # 只复用七项预检、同号预留、原许可和一次实际传输。题号与摘要只在本轮内存中，报告不包含材料、原号或路径。
    window, _, _, meter, progress = _develop(exchange, target)
    result, images = _terminal(mode, window, progress)
    return dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=meter['实报Token'],
                进度次数=progress['frames'], 进度字节=progress['bytes'], 响应字节=meter['响应字节'],
                请求字节=meter['请求字节'], 耗时毫秒=meter['耗时毫秒'], 费用=meter['费用'], 额外窗口=0, 结果=result, 截图=images)
