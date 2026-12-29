"""A10 本人于 2026-12-28 确认的 W19 Windows 本机预算。仅读取本次已脱敏归档，绝不补跑测量。"""
from hashlib import sha256
import json
from pathlib import Path
import sys

from . import win_accept_report as report


EVIDENCE = Path(__file__).resolve().parents[1] / 'docs' / 'evidence'
PACKAGE = '7ebc3feacc285891d86b755d48ca4c2efa3dfd7665fc66872fde806ca58ea1f3'
MEMORY = {0: 700, 1: 850, 4: 1300}
LOCAL = dict(CPU百分比=15, 启动至草稿可见毫秒=1000, 逐字毫秒=25, 六字读回毫秒=60, 首击至同步毫秒=1100)
TASK = dict(排队至预留毫秒=50, 预留至启动毫秒=1000, 提议到卡片显示毫秒=100)


def _data(path):
    """仅读固定归档的单一普通文件。拒绝别名、链接和重复字段，不能用另一批的成功摘要替换原件。"""
    report._check(path.resolve(strict=True) == path and path.is_file() and path.stat().st_nlink == 1)
    return path.read_bytes()


def _parse(path):
    """按严格 UTF-8 读取已脱敏 JSON，保留原数值精度供同版比较。"""
    return json.loads(_data(path).decode('utf8'), object_pairs_hook=report._unique)


def _standard(value):
    """用规范 JSON 比较原件与重算值，区分布尔与整数，同时兼容汇总轮换次序的元组序列化。"""
    return json.dumps(value, allow_nan=False, sort_keys=True)


def _candidate(root, proof):
    """用实装登记和安装前清单约束本次预算。只对本人核准的一件包作结论，不从运行中的程序取数。"""
    folder = root / 'p4-win-msi-accept-checked'
    static = _parse(folder / '静态核验.json')
    install = _parse(root / 'p4-win-accept-state' / '安装核对.json')
    digest = sha256(_data(folder / 'manifest.json')).hexdigest()
    # 相同产品名和版本号可能对应多次构建。安装包、原件清单、运行构建和组件登记必须同时匹配。
    report._check(PACKAGE == proof['包'] == static['校验']['msiSha256'] == install['包'])
    report._check(proof['清单'] == digest == static['清单摘要'] == install['清单'])
    report._check(proof['构建'] == static['构建']['sha256'] and static['校验']['ok'] is True)
    report._check(_standard(proof['安装']) == _standard(install['实装']))
    # 只有已完成、无需重启的独立本机安装才能评估。目录预验和旧试用的测量不适用。
    report._check(report._int(install['安装退出码']) == 0 and install['请求重启'] is False)
    report._check(install['独立产品编号'] is True and install['当前用户非提权'] is True)


def _measure(row, count, *, candidate=False):
    """按指定实装产品与档位重验原始窗口和传输，返回未舍入的本机峰值和单列观察，两个产品共用同一预算口径。"""
    record = report._record(row, count, candidate=candidate)
    pairs, values = record['pairs'], record['values']
    memory, cpu = report.resource_series(pairs, tuple(pairs[0][1]))
    peaks = dict(工作集MiB=max(memory), CPU百分比=max(cpu), 启动至草稿可见毫秒=record['brief']['启动至草稿可见毫秒'])
    # 只读到正文不足以证明最后选字已保存，九组须同时满足当前题保稿和在观测区间内同步。
    report._check(record['brief']['窗口内同步'] is True)
    peaks['逐字毫秒'] = max(values['首字含预编辑毫秒'] + values['后五字逐字毫秒'])
    for name in ('六字读回毫秒', '首击至同步毫秒'):
        peaks[name] = max(values[name])
    if not count:
        return peaks, {}
    # 控制器交付提议之后才开始本机卡片计时。外部末块到显示还含原生端退出、校验和控制器等待，另列观察。
    peaks.update({key: max(values[key]) for key in TASK})
    data = row['结果']
    lanes = data['transmission']['lanes']
    gaps = [t['shownMs'] - lanes[t['index']]['receivedMs'] for t in data['window']['timing']]
    observation = dict(排队至完成显示毫秒=max(values['排队至完成显示毫秒']), 末块至显示约毫秒=max(gaps),
                       跨端握手上界毫秒=data['clockBoundMs'])
    return peaks, observation


def _compare(count, measures):
    """按三轮中最慢的一次或最大的原始样本逐项比较。等于上限可接受，任一超出都列出，不按平均值冲抵。"""
    limits = dict(工作集MiB=MEMORY[count], **LOCAL)
    if count:
        limits.update(TASK)
    report._check(len(measures) == 3 and all(set(m) == set(limits) for m, _ in measures))
    metrics = {}
    for name, cap in limits.items():
        # 原始数据在 A09 已逐项核验。输出同时保留轮次和峰值，不能用单个观察代替三轮。
        values = [m[name] for m, _ in measures]
        metrics[name] = dict(上限=cap, 三轮最大值=values, 最大=max(values), 达标=max(values) <= cap)
    result = dict(任务=count, 指标=metrics, 达标=all(metric['达标'] for metric in metrics.values()))
    if count:
        result['单列观察'] = [obs for _, obs in measures]
    return result


def evaluate(root=EVIDENCE):
    """从固定九份实装原件重算，对照当时的完整测量汇总，再应用事后本人确认的预算。返回值仅代表 A10。"""
    order = sum(report.ORDERS, ())
    rows = [report._read(root / 'p4-win-accept' / f'a09-{index:02}-{count}' / 'result.json')
            for index, count in enumerate(order, 1)]
    summary = report.summarize(rows)
    report._check(summary['有效'] is True)
    # 汇总必须能从同一批九份原始值逐字段复现，不能靠编辑摘要获得达标结论。
    saved = _parse(root / 'p4-win-accept-state' / '三轮负载.json')
    report._check(_standard(summary) == _standard(saved))
    _candidate(root, rows[0]['原件'])
    groups = [_compare(n, [_measure(row, n) for row, count in zip(rows, order) if n == count]) for n in MEMORY]
    return dict(本人确认日期='2026-12-28', 范围='本机同版三轮各档最大值，含中转总耗时单列观察', 包=PACKAGE,
                原件重算一致=True, 实传请求数=summary['实传请求数'], 档位=groups, 本机达标=all(g['达标'] for g in groups))


def main(args):
    """默认只读重算并显示，--check 还要求与已归档预算一致。证据无效和实测超线使用不同退出码。"""
    if args not in ([], ['--check']):
        return 2
    try:
        result = evaluate()
        if args:
            saved = _parse(EVIDENCE / 'p4-win-accept-state' / '性能预算.json')
            report._check(_standard(saved) == _standard(result))
    except (OSError, RuntimeError, TypeError, ValueError, LookupError, OverflowError):
        print('原件、测量汇总或本人确认的预算不符，不能判定。')
        return 2
    # 校验时只输出结论，防止在异常时误将旧文件当作当轮结果。
    if not args:
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    else:
        print('三轮重算一致，本机预算' + ('达标' if result['本机达标'] else '超线'))
    return 0 if result['本机达标'] else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
