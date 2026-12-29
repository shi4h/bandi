"""W20 实装三轮预算。版本开关在最前，其后可加 --check 汇总文件，再给安装核对.json 与 014/140/401 九份结果。"""
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

from . import win_accept_budget as budget
from . import win_accept_report as report


PIN = Path(__file__).resolve().with_name('w20-first.mjs')
SECOND_PIN = PIN.with_name('w20-second.mjs')
THIRD_PIN = PIN.with_name('w20-third.mjs')
FOURTH_PIN = PIN.with_name('w20-fourth.mjs')
FIFTH_PIN = PIN.with_name('w20-fifth.mjs')
SIXTH_PIN = PIN.with_name('w20-sixth.mjs')
SEVENTH_PIN = PIN.with_name('w20-candidate.mjs')
EIGHTH_PIN = SEVENTH_PIN
EIGHTH_ARCHIVE = budget.EVIDENCE / 'p4-w20-r8-msi-checked'
SEVENTH_ARCHIVE = budget.EVIDENCE / 'p4-w20-r7-msi-checked'
SIXTH_ARCHIVE = budget.EVIDENCE / 'p4-w20-r6-msi-checked'
FIFTH_ARCHIVE = budget.EVIDENCE / 'p4-w20-r5-msi-checked'
FOURTH_ARCHIVE = budget.EVIDENCE / 'p4-w20-r4-msi-checked'
THIRD_ARCHIVE = budget.EVIDENCE / 'p4-w20-r3-msi-checked'
SECOND_ARCHIVE = budget.EVIDENCE / 'p4-w20-r2-msi-checked'
ARCHIVE = budget.EVIDENCE / 'p4-w20-msi-checked'
SOURCE = 'W20 受控实装登记、静态核验或清单与运行原件不符'
OPTIONS = {'--r2': 'second', '--r3': 'third', '--r4': 'fourth', '--r5': 'fifth',
           '--r6': 'sixth', '--r7': 'seventh', '--r8': 'eighth'}


def _edition(second=False, **versions):
    """按互斥的版别选项返回产品、登记及静态原件。保留原 second 调用，新增版别不得改变未指定时的首包。"""
    choices = {
        'second': (report.W20_R2, SECOND_PIN, SECOND_ARCHIVE),
        'third': (report.W20_R3, THIRD_PIN, THIRD_ARCHIVE),
        'fourth': (report.W20_R4, FOURTH_PIN, FOURTH_ARCHIVE),
        'fifth': (report.W20_R5, FIFTH_PIN, FIFTH_ARCHIVE),
        'sixth': (report.W20_R6, SIXTH_PIN, SIXTH_ARCHIVE),
        'seventh': (report.W20_R7, SEVENTH_PIN, SEVENTH_ARCHIVE),
        'eighth': (report.W20_R8, EIGHTH_PIN, EIGHTH_ARCHIVE),
    }
    # 统一核对函数和命令行参数。即使传入假值，未知参数也不能无声降级到旧档。
    flags = dict(versions, second=second)
    report._check(all(key in choices and type(flag) is bool for key, flag in flags.items()), SOURCE)
    selected = [key for key, enabled in flags.items() if enabled]
    report._check(len(selected) <= 1, SOURCE)
    return choices[selected[0]] if selected else (True, PIN, ARCHIVE)


def _declarations(pin, *, joint):
    """只读一个登记快照，按指定文件结构校验所有具名声明并返回摘要。只认静态字面量，不执行脚本。"""
    lines = budget._data(pin).decode('utf-8-sig').splitlines()
    declaration = '\n'.join(line for line in lines if not line.lstrip().startswith('//'))
    # 七、八版共用文件时逐个匹配具名声明和顺序。旧版仍只允许单个声明，禁止从额外内容中截取摘要。
    names = ('seventhPackage', 'w20Package') if joint else ('w20Package',)
    pattern = (r"export\s+const\s+%s\s*=\s*Object\.freeze\(\s*\{\s*"
               r"package\s*:\s*'([0-9a-f]{64})'\s*,\s*manifest\s*:\s*'([0-9a-f]{64})'"
               r"\s*,?\s*\}\s*\)\s*;?")
    match = re.fullmatch(r'\s+'.join(pattern % name for name in names), declaration.strip())
    report._check(match, 'W20 候选尚未登记或登记格式无效')
    return {name: match.group(2 * i + 1, 2 * i + 2) for i, name in enumerate(names)}


def _digest_pair(pin):
    """第一至六版各有一个冻结文件，仍以原来的唯一实名声明及两个不同摘要核验。"""
    pair = _declarations(pin, joint=False)['w20Package']
    report._check(pair[0] != pair[1], 'W20 候选尚未登记或登记格式无效')
    return pair


def _joint_pair(pin, selector):
    """第七包只读冻结值。第八包须另有两条非占位、与冻结包不交叉的摘要，不能由文件名选择版次。"""
    records = _declarations(pin, joint=True)
    older = records['seventhPackage']
    placeholder = {'0' * 64, '1' * 64}
    report._check(older[0] != older[1] and placeholder.isdisjoint(older), SOURCE)
    # 新版建立前或尚未登记时，历史核对仍仅认原包和原清单。不能以另一套身份重新签发其资格。
    if selector is report.W20_R7:
        return older
    current = records['w20Package']
    report._check(selector is report.W20_R8 and current[0] != current[1] and placeholder.isdisjoint(current)
                  and set(older).isdisjoint(current), SOURCE)
    return current


def _registered(second=False, **versions):
    """核实所选候选包和清单摘要。第四批起逐一排除此前登记，历史批次只读当时已有的原件。"""
    selector, pin, _ = _edition(second, **versions)
    joint = selector is report.W20_R7 or selector is report.W20_R8
    current = _joint_pair(pin, selector) if joint else _digest_pair(pin)
    # 相邻产品同版号。按指定身份取前置登记，不能由路径反推轮次，即使新指针误指旧文件也必须拒绝。
    # 第八包与第七包已在同一登记快照中排除重用，余下六份原件保持分文件复核。
    prior = {report.W20_R4: 3, report.W20_R5: 4, report.W20_R6: 5, report.W20_R7: 6, report.W20_R8: 6}
    older = (PIN, SECOND_PIN, THIRD_PIN, FOURTH_PIN, FIFTH_PIN, SIXTH_PIN)
    for previous in older[:prior.get(selector, 0)]:
        report._check(set(current).isdisjoint(_digest_pair(previous)), SOURCE)
    return current


def _receipt(path):
    """仅读安装核对及汇总两个导出件。Windows 保存 UTF-8 时可能附带字节序标记，仅这里容纳它，清单仍按原始字节核对。"""
    return json.loads(budget._data(path).decode('utf-8-sig'), object_pairs_hook=report._unique)


def _candidate(installation, proof, versions):
    """按同一组选项核对安装登记、首份原件与静态报告。验包与测量不可分属不同候选，其余八份已由汇总器核实。"""
    package, digest = _registered(**versions)
    _, _, archive = _edition(**versions)
    raw = budget._data(archive / 'manifest.json')
    static = budget._parse(archive / '静态核验.json')
    verified, build = static['校验'], static['构建']
    # 清单按原始字节计算。使用同一份内存内容核件数与字节数，不依赖报告自报的合计。
    report._check(package == proof['包'] == verified['msiSha256'] and verified['ok'] is True, SOURCE)
    report._check(digest == proof['清单'] == static['清单摘要'] == sha256(raw).hexdigest(), SOURCE)
    manifest = json.loads(raw.decode('utf8'), object_pairs_hook=report._unique)
    report._check(build['sha256'] == proof['构建'] and verified['arch'] == 'x64' and verified['scope'] == 'per-user', SOURCE)
    # 当前用户查验器直接输出安装对象，未含安装退出码等现场外信息。布尔与数字不能互换。
    report._check(installation.name == '安装核对.json', SOURCE)
    state = _receipt(installation)
    report._check(budget._standard(state) == budget._standard(proof['安装']), SOURCE)
    report._check(manifest['version'] == verified['version'] == build['version'] == state['版本'], SOURCE)
    # 复用启动前和退出后的登记约束，拒绝少验一件或交叉借用另一产品的安装目录。
    files = manifest['files']
    report._check(type(files) is list and verified['root'] == state['安装位置'], SOURCE)
    report._check(len(files) == report._int(verified['files']) == report._int(verified['verified']) == state['文件数'], SOURCE)
    report._check(sum(report._int(f['size']) for f in files) == report._int(verified['bytes']) == state['总字节'], SOURCE)


def _group(rows, measured, selector):
    """根据已核实的任务数分档。沿用 W19 三次最大值，附带逐轮实传计量，空载不制造请求和客户端消耗。"""
    count = measured['任务']
    selected = [row for row in rows if row['结果']['transmission']['count'] == count]
    group = budget._compare(count, [budget._measure(row, count, candidate=selector) for row in selected])
    # 上游要求本次真实响应明确给出非负整数 Token。空档无引擎，不登记伪造的零用量。
    for row, observation in zip(selected, measured['三轮'], strict=True):
        lanes = row['结果']['transmission']['lanes']
        observation['Token'] = sum(lane['tokens'] for lane in lanes) if lanes else None
    group['Token'] = sum(r['Token'] for r in measured['三轮']) if count else None
    return {**measured, **group}


def evaluate(installation, paths, **versions):
    """只读一份安装登记及九份原始结果。沿用原关键字选版，版本先核再读，按本人确认的 24 项预算汇总。"""
    report._check(len(paths) == 9, '须按三轮顺序明确提供九份测量')
    # 只有调用人可以选定版本号相同的某套登记，不从测量值、原件的产品名或失败原因推测应换版本。
    selector, _, _ = _edition(**versions)
    rows = [report._read(path) for path in paths]
    summary = report.summarize(rows, candidate=selector)
    if not summary['有效']:
        return summary
    # 不接受目录预演、W19、另一份同名候选或未经登记的包。三档实传次数再与原始队列和客户计数交叉约束。
    proof = rows[0]['原件']
    _candidate(Path(installation).absolute(), proof, versions)
    groups = [_group(rows, measured, selector) for measured in summary['档位']]
    report._check([group['外发次数'] for group in groups] == [0, 3, 12])
    # 本机只判逐帧合计与各项最慢值。中转收发时长留在交互统计和观察项，未取得账单不估费。
    return dict(summary, 阶段='W20 当前用户实装', 本人确认日期='2026-12-28', 包=proof['包'], 清单=proof['清单'],
                构建=proof['构建'], 档位=groups, 本机达标=all(group['达标'] for group in groups),
                Token=sum(group['Token'] for group in groups if group['任务']), 费用=None)


def main(args):
    """识别开头唯一版别及可选 --check，输出脱敏 JSON。退出码 0 达标、1 超线、2 缺证或不符，永不触发补测。"""
    # 只认首项的精确开关，未选沿用首包。剩余开关一律在读文件前拒绝，不能重复选版或夹在核对文件之后。
    versions = {}
    if args and args[0] in OPTIONS:
        versions[OPTIONS[args[0]]] = True
        args = args[1:]
    compare = args[:1] == ['--check']
    try:
        report._check(len(args) == (12 if compare else 10), '请给出安装核对和依次轮换的九份结果')
        report._check(not any(str(arg).startswith('--') for arg in args[int(compare):]), SOURCE)
        result = evaluate(args[-10], args[-9:], **versions)
        if compare and result['有效']:
            saved = _receipt(Path(args[1]).absolute())
            report._check(budget._standard(saved) == budget._standard(result), '汇总与九份原件重算不一致')
    except report.Invalid as error:
        result = dict(有效=False, 原因=[dict(序号=0, 原因=str(error))])
    except (OSError, RuntimeError, ValueError, LookupError, TypeError, OverflowError):
        # 解析异常可能包含本机路径、原字段及正文。调用端仅见固定说明，不以残缺组填入预算。
        result = dict(有效=False, 原因=[dict(序号=0, 原因='无法核实本批完整原件、登记或测量')])
    print(json.dumps(result, allow_nan=False, ensure_ascii=False, indent=2))
    return (0 if result['本机达标'] else 1) if result['有效'] else 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
