"""T13 的独立本机定向查询。仅允许两个固定试验组，不提供指定历史、工作区、任意模型或外发的入口。"""
import json
from pathlib import Path
import shutil
import sys

from . import project_lifecycle as life
from .codex_probe import require


def _readback(row, scenario):
    """只提取本批客户端返回的有限状态。断管后即使看到中断也不能声称已获得停止或完成回执。"""
    expected = 'unknown' if scenario == 'lost' else scenario
    checks = ('localInput', 'active', 'readOnly', 'memoryUnchanged',
              'wrongWorkspaceDenied', 'wrongThreadDenied', 'wrongTurnDenied')
    require(row['client'] == life.CLIENT.version and row['scenario'] == scenario, 'IDENTITY')
    require(all(row[key] is True for key in checks) and row['resent'] is False, 'REFUSED')
    # 当前进程和重开应答分别比对。重开未加载仅表明定向读取有效，不能代表恢复了执行权。
    require(row['result'] == expected and type(row['fullReadDeprecated']) is bool, 'RECEIPT')
    thread, turn = row['reopened']['threadStatus'], row['reopened']['turnStatus']
    require(thread in ('idle', 'notLoaded'), 'RECEIPT')
    if scenario == 'lost':
        require(row['live'] is None and turn in ('interrupted', 'failed', 'inProgress'), 'RECEIPT')
    else:
        require(row['live'] == dict(threadStatus='idle', turnStatus=scenario) and turn == scenario, 'RECEIPT')
    return dict(组别=scenario, 原回执=expected, 重开线程=thread, 重开回合=turn, 原生记忆未变=True,
                错目录线程回合均拒绝=True, 完整回合查询已提示弃用=row['fullReadDeprecated'], 补发=False)


def _measure(model):
    """沿用项目版安装入口和逐次摘要复核。每组独立临时 HOME，任何异常停止本批且不尝试换模型或客户端。"""
    source = shutil.which('codex.exe')
    require(bool(source), 'CLIENT')
    binary = Path(source).resolve(strict=True)
    rows = []
    # 固定公开的测试标识，不读取已选配置。七项策略不匹配就原样阻断，不替换成个人问答模板。
    for scenario in ('completed', 'interrupted', 'lost'):
        report = life.probe(binary, model, enabled=True, scenario=scenario)
        rows.append(_readback(report, scenario))
    return dict(来源='项目版原生客户端本机环回，独立于实装入口', 版本=life.CLIENT.version,
                结果=rows, 外部请求=0, 恢复执行=False, 第三方用量=None)


def main(args):
    """只在受信父控制器显式指定环回时输出一次脱敏结果。禁止打印失败原文、临时路径或任一会话标识。"""
    # 首组在七项策略返回 PROFILE，须保持失败。另组只有人工单独指定才可运行，不能用异常回退触发。
    groups = {'--loopback': 'gpt-5.4', '--loopback-astra': 'gpt-6.3-astra'}
    if len(args) != 1 or args[0] not in groups:
        return 2
    model = groups[args[0]]
    try:
        result = _measure(model)
    except Exception as error:
        # 固定状态外一律未知。未通过本次核对时不得引用往轮客户端结果填补。
        codes = ('CLIENT', 'BINARY_CHANGED', 'PROFILE', 'EXTRA_MESSAGE', 'NO_POST', 'CLIENT_TIMEOUT',
                 'TURN_POLICY', 'READ_SCOPE', 'READ_INPUT', 'READ_OUTCOME', 'RECEIPT', 'MEMORY_CHANGED')
        reason = str(error) if type(error) is ValueError and str(error) in codes else 'UNVERIFIED'
        print(json.dumps(dict(来源='项目版原生客户端本机环回', 测试标识=model, 未核实=reason, 补发=False), ensure_ascii=False))
        return 1
    print(json.dumps(dict(result, 测试标识=model), ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
