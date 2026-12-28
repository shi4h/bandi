"""W19 预览目录树或已安装单窗原件与本机环回的同步读数。不安装软件，不访问外部服务或业务库。"""
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
from queue import Queue
import re
from shutil import which
from subprocess import DEVNULL, PIPE, Popen, TimeoutExpired
from tempfile import TemporaryDirectory
from threading import Thread

from .codex_probe import require, _unique
from .codex_trial import _strict
from .project_codex import CLIENT
from .win_client_load import measure


ROOT = Path(__file__).resolve().parents[1]
ORDERS = ('014', '140', '401')
DRIVER = ROOT / 'scripts/win-load-window.mjs'
VERSIONS = dict(electron='45.8.2', node='24.24.0', chrome='156.0.8078.159', application='0.1.0')
ROLES = {'Browser': 'Browser', 'GPU': 'GPU', '网络服务': 'Utility', 'Tab': 'Tab', '本地服务': 'Utility'}
# 实机只接受本轮已验的单窗构建。上一版同为 0.1.0 且文件数相同，它的身份只保留于离线归档测试。
SINGLE_TRIAL = dict(安装包摘要='c0580c103a9f1dbdc8ce8879f1d95c710ac72c763a7538b005476190309acc4f',
                    清单摘要='c66b785e8195ba143e81284cfee582843357fe0905787b2a7bcdcca7651ca5d9',
                    逐件一致=104, 新建配置=2, 启动次数=2)


def _group(order, installed):
    """按入口和受控换序选择互斥的归档名。普通预览沿用原目录，旧实装组不再有任何写入入口。"""
    require(type(order) is str and order in ORDERS, 'ORDER')
    require(type(installed) is bool, 'MODE')
    prefix = 'p4-win-single-load' if installed else 'p4-win-load'
    return prefix + ('' if order == ORDERS[0] else '-' + order)


def _lines(source, incoming):
    """仅收本次窗口的六个有界结果与结束标记，标准输出不作诊断或文件路径使用。"""
    try:
        for _ in range(7):
            line = source.readline(32769)
            if not line:
                break
            require(len(line) <= 32768 and line.endswith(b'\n'), 'FRAME')
            # CPU 为受控的有限小数。禁止 JSON 重复键，遇到非有限数值在重新编码时拒收。
            message = json.loads(line.decode('utf-8'), object_pairs_hook=_unique)
            require(type(message) is dict, 'FRAME')
            incoming.put(message)
    except Exception:
        incoming.put(False)
    finally:
        incoming.put(None)


def _environment(root, *, installed):
    """为 Node 父控制器构造最小环境。仅安装查验保留系统程序目录和本地安装根，实际窗口仍用独立许可。"""
    env = dict.fromkeys(('TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'), str(root))
    # Windows 下启动器会借助 cmd 定位子程序，空搜索路径曾使窗口尚未显示就退出。
    # 控制端只搜索系统目录和 EXE，实际包仍按独立入口把 PATH 收回本轮空目录。
    system = Path(os.environ['SystemRoot']) / 'System32'
    env.update(SystemRoot=str(system.parent), WINDIR=str(system.parent), PATH=str(system),
               ComSpec=str(system / 'cmd.exe'), PATHEXT='.EXE')
    if installed:
        # 不继承原 PATH，也不允许网络根、相对路径或用分隔符夹带其他程序目录。真实文件身份另由安装入口核实。
        local, programs = Path(os.environ['LOCALAPPDATA']), Path(os.environ['ProgramFiles'])
        for path in (root, system, local, programs):
            require(re.fullmatch(r'[A-Za-z]:\\[^:;*?"<>|]+', str(path)) and '..' not in path.parts, 'LOCATION')
        # Windows 会把控制器的 USERPROFILE 带进登记进程，指向样本时系统误报安装根不符。
        # 仅父控制器省略该变量，不透传真人目录。实际实窗和每路原生客户端仍分别把它固定在自己的新样本中。
        del env['USERPROFILE']
        env.update(LOCALAPPDATA=str(local), ProgramFiles=str(programs))
    return env


@contextmanager
def _window(root, *, installed=False):
    """从当前临时根启动固定入口。只传模式开关，不向 Node 提供客户端位置、安装位置参数或模型认证。"""
    node = Path(which('node.exe') or '').resolve()
    require(node.is_file() and node.name.lower() == 'node.exe' and ROOT not in node.parents, 'NODE')
    env = _environment(root, installed=installed)
    args = [node, DRIVER, '--installed'] if installed else [node, DRIVER]
    proc = Popen(args, cwd=ROOT, env=env, stdin=PIPE, stdout=PIPE, stderr=DEVNULL)
    incoming = Queue()
    reader = Thread(target=_lines, args=(proc.stdout, incoming), daemon=True)
    reader.start()

    def next_row(label=None, timeout=12):
        """仅接受原窗口的当前阶段，不允许迟到通知替代完整回执。超过时限整组作废。"""
        if label is not None:
            require(label in ('0', '1', '4', 'archive', 'check'), 'LABEL')
            data = (label + '\n').encode('ascii')
            require(proc.stdin.write(data) == len(data), 'WRITE')
            proc.stdin.flush()
        row = incoming.get(timeout=timeout)
        require(type(row) is dict, 'WINDOW')
        return row

    try:
        yield next_row
    finally:
        # 断管时依然回收本次窗口测试进程，绝不查找或终止其他 Electron。异常时不将部分读数作为结果。
        try:
            proc.stdin.close()
        finally:
            try:
                proc.wait(timeout=25)
            except TimeoutExpired:
                proc.kill()
                proc.wait()
            reader.join(timeout=2)
            proc.stdout.close()
    require(proc.returncode == 0 and not reader.is_alive() and incoming.get_nowait() is None, 'CLOSE')


def _sample(next_row, count):
    """单次取样握手。实际窗口报告的并发标记必须与本次已到达的原生进程数一致。"""
    require(_strict(next_row(str(count)), {'done': count}), 'MEASURE')


def _input(screen, order):
    """核对窗口实收顺序与本轮选择，不记录真实按键、工作目录、整机进程或身份。"""
    require(screen['重开使用新库'] is True, 'REOPEN')
    window = screen['窗口']
    require(window['打包入口和隔离目录已核实'] is True and window['主窗数量'] == 1, 'WINDOW')
    for n, obs in zip(map(int, order), window['实测'], strict=True):
        require(obs['并发'] == n and len(obs['应用抽样']) == 3 and obs['采样毫秒'] >= 3500, 'COUNT')
        # 截图名和内容尺寸先由驱动核实，这里还要防止同一张输入图用于多组记录。
        work = obs['输入']
        require(work['键盘往返和会话草稿隔离'] is True and work['宽度'] == 1440 and work['高度'] == 900, 'INPUT')
        require(work['截图'] == [f'中文草稿-{n}.png'], 'IMAGE')
    return window


def _exact(actual, expected):
    """按完整 JSON 值核实字段和类型，布尔不能冒充进程数，失败时不回显接收值。"""
    require(_strict(actual, expected), 'EVIDENCE')


def _positive(value):
    """正整数计量用于时间和工作集，拒绝布尔冒充耗时或进程丢失后的空值。"""
    require(type(value) is int and value > 0, 'METRIC')
    return value


def _fields(row, names):
    """每层只认已登记的业务字段，夹带路径、凭据、原生身份或额外来源时不回显原值。"""
    require(type(row) is dict and set(row) == set(names.split()), 'FIELDS')


def _reading(value):
    """工作量可为零。限定为 JavaScript 安全读数范围，同时拒绝布尔、非有限数和超大整数。"""
    require(type(value) in (int, float) and 0 <= value < 2**53, 'COUNTER')
    return value


def _memory(row, peak):
    """同一进程工作集不可超过峰值，累计峰值不可回退，返回本次峰值用于核对下一点。"""
    high = _positive(row['峰值工作集KiB'])
    require(high >= max(peak, _positive(row['工作集KiB'])), 'MEMORY')
    return high


def _cpu(row, interval=None):
    """按进程校验 CPU 范围。只对同时具备 CPU 耗时与墙钟间隔的原生回合复算百分比。"""
    pct = _reading(row['CPU百分比'])
    require(pct <= 100, 'CPU')
    if interval is not None:
        # 间隔取整到毫秒，CPU 时间保留三位，百分比四位。使用原精度的上下界，不设性能通过阈值。
        cpu = _reading(row['CPU毫秒'])
        low = 100 * (cpu - .0005) / (interval + .5) / 32
        high_pct = 100 * (cpu + .0005) / (interval - .5) / 32
        require(low - .00005 <= pct <= high_pct + .00005, 'CPU')


def _application(obs, n, check_cpu):
    """按并发档与指定的 CPU 核验规则检查三个五进程采样点，返回窗口用时，供原生端核对活跃区间。"""
    _fields(obs, '并发 采样毫秒 应用抽样 输入')
    _exact(obs['并发'], n)
    elapsed = _positive(obs['采样毫秒'])
    # 每次测量重新建立各角色的峰值基线，避免拿前一档的数值代替首采。
    peaks, counted = dict.fromkeys(ROLES, 0), 0
    for sample in obs['应用抽样']:
        _fields(sample, '间隔毫秒 进程')
        counted += _positive(sample['间隔毫秒'])
        # 主窗主体、渲染和本地服务须在同一统计点出现，不能用多条网络服务记录凑数。
        entries = sample['进程']
        _exact({p['角色']: p['类型'] for p in entries}, ROLES)
        require(len(entries) == len(ROLES), 'ROLES')
        for item in entries:
            # 档内逐点核实每个角色，不能仅凭汇总峰值或进程数量补齐缺漏。
            _fields(item, '角色 类型 CPU百分比 工作集KiB 峰值工作集KiB')
            role = item['角色']
            peaks[role] = _memory(item, peaks[role])
            check_cpu(item)
    # 预热时间不在三个采样间隔里。键盘读回和同步属于同一次采样窗口，不可挪用后续组的时长。
    require(counted < elapsed, 'WARMUP')
    work = obs['输入']
    _fields(work, '宽度 高度 详情 合成至读回毫秒 末次输入至显示已同步毫秒 键盘往返和会话草稿隔离 截图')
    _exact(work['详情'], '三栏收放')
    require(_positive(work['合成至读回毫秒']) + _positive(work['末次输入至显示已同步毫秒']) <= elapsed, 'TIMING')
    return elapsed


def _counters(samples, count):
    """原生取样必须持续覆盖同一组路次，时间轴按基线之后的实际间隔推进，返回最后观测时点。"""
    peaks = [0] * count
    previous = 0
    require(len(samples) == 3, 'SAMPLES')
    for sample in samples:
        _fields(sample, '相对毫秒 间隔毫秒 进程')
        at, elapsed = _positive(sample['相对毫秒']), _positive(sample['间隔毫秒'])
        # 相对时间和间隔各自取整，除了第一段的预热，前后两点之差至多相差一毫秒。
        require(at > previous and (abs(at - previous - elapsed) <= 1 if previous else at > elapsed), 'CLOCK')
        previous = at
        # 活跃路次不能中途减少、重复或换号。每路均从自己的上次峰值继续检查。
        _exact([row['路次'] for row in sample['进程']], list(range(1, count + 1)))
        for i, item in enumerate(sample['进程']):
            _fields(item, '路次 工作集KiB 峰值工作集KiB CPU毫秒 CPU百分比')
            peaks[i] = _memory(item, peaks[i])
            _cpu(item, interval=elapsed)
    return previous


def _occupancy(lane, last, end):
    """用最后实收和最早可放行时刻复核单路存活区间，允许独立时钟取整带来的毫秒偏差。"""
    _fields(lane, '路次 启动毫秒 实收毫秒 等齐毫秒 环回等待毫秒 放行后收尾毫秒 总毫秒')
    arrival, wait = _positive(lane['实收毫秒']), lane['等齐毫秒']
    require(_positive(lane['启动毫秒']) <= arrival and type(wait) is int and wait >= 0, 'START')
    require(abs(arrival + wait - last) <= 1, 'BARRIER')
    # 起终点和分段时长独立取整，四个读数累计至多两毫秒误差。失联或提前结束不得冒充同时活跃。
    release = arrival + _positive(lane['环回等待毫秒'])
    done = _positive(lane['总毫秒'])
    require(release >= end - 2 and done >= end, 'EARLY_EXIT')
    require(abs(release + _positive(lane['放行后收尾毫秒']) - done) <= 2, 'FINISH')


def _clients(batch, count, elapsed):
    """逐路对齐首末到达、采样与放行。只有所有原生请求覆盖整个观察窗口，才算实收并发。"""
    _fields(batch, '同时活跃数 逻辑核数 首路实收毫秒 末路实收毫秒 采样起点毫秒 窗口测量毫秒 首路完成毫秒 末路完成毫秒 各路 抽样 总毫秒')
    _exact([batch['同时活跃数'], batch['逻辑核数']], [count, 32])
    lanes = batch['各路']
    _exact([lane['路次'] for lane in lanes], list(range(1, count + 1)))
    # 窗口用独立时钟计时，宿主包含握手。所有回合既要等窗口返回，也要等最后一批进程取数。
    start, window = _positive(batch['采样起点毫秒']), _positive(batch['窗口测量毫秒'])
    require(window >= elapsed, 'WINDOW')
    end = start + max(window, _counters(batch['抽样'], count))
    last = _positive(batch['末路实收毫秒'])
    require(last <= start, 'ARRIVAL')
    # 汇总时间无法证明中间两路仍然存活，逐路核实后再反算两端极值。
    for lane in lanes:
        _occupancy(lane, last, end)
    # 原始路次顺序不反映实收顺序，按真实时刻重建极值再比较汇总。
    for key, name in (('实收毫秒', '实收毫秒'), ('总毫秒', '完成毫秒')):
        times = [lane[key] for lane in lanes]
        _exact([batch['首路' + name], batch['末路' + name]], [min(times), max(times)])
    require(batch['末路完成毫秒'] <= _positive(batch['总毫秒']), 'CLOSE')


def _measurements(data, order, check_cpu):
    """核对应用与两批原生记录。安装现场使用全部非负的 CPU 规则，预览归档由离线复核单独指定。"""
    # 窗口记录必须来自相同候选版本，排除多个主窗和混用开发入口。
    window = _input(data, order)
    _fields(window, '运行版本 打包入口和隔离目录已核实 主窗数量 启动至可编辑毫秒 实测')
    _exact([window['运行版本'], window['主窗数量']], [VERSIONS, 1])
    _positive(window['启动至可编辑毫秒'])
    # 0 档无客户端，仅应有两批原生端数据。
    batches = data['客户端读数']
    require(len(batches) == 2, 'BATCHES')
    active = iter(batches)
    # 窗口独立计时，1 和 4 必须分别按当轮顺序与对应原生端报告配对。
    for n, obs in zip(map(int, order), window['实测'], strict=True):
        elapsed = _application(obs, n, check_cpu)
        if n:
            _clients(next(active), n, elapsed)


def _single_bytes(name):
    """只读仓库单窗静态核验的报告和清单。拒绝缺件、重定向、共享硬链接和超长输入，不从宿主找替代包。"""
    require(name in ('静态核验.json', 'manifest.json'), 'SOURCE')
    path = ROOT / 'docs/evidence/p4-win-msi-single-checked' / name
    try:
        require(path.resolve(strict=True) == path and path.is_file(), 'SOURCE')
        file = path.stat()
        require(file.st_nlink == 1 and 0 < file.st_size < 4_000_000, 'SOURCE')
        return path.read_bytes()
    except OSError:
        # 未出齐的交付件应阻止启动。只报固定类别，不能把本机路径写进证据。
        raise ValueError('SOURCE') from None


def _single_proof():
    """从单窗静态验包原件核对版本、文件计数与两个独立摘要。只返回本轮允许对照的两次新库启动凭证。"""
    report = json.loads(_single_bytes('静态核验.json').decode('utf-8'), object_pairs_hook=_unique)
    # 构建中断可能只留下部分字段。先检查层级与必备项，统一拒收缺件，避免索引异常掩盖核验未完成。
    require(type(report) is dict and {'校验', '构建', '清单摘要'} <= report.keys(), 'SOURCE')
    proof, build = report['校验'], report['构建']
    required = {'ok', 'arch', 'scope', 'version', 'files', 'verified', 'msiSha256'}
    require(type(proof) is dict and required <= proof.keys(), 'SOURCE')
    require(type(build) is dict and {'version', 'engine'} <= build.keys(), 'SOURCE')
    # 同一应用版本可能对应多次打包，版本和“核验成功”不够，还需核对清单原始字节与固定的安装包身份。
    _exact([proof['ok'], proof['arch'], proof['scope']], [True, 'x64', 'per-user'])
    _exact([proof['version'], build['version'], build['engine']],
           [VERSIONS['application'], VERSIONS['application'], VERSIONS['electron']])
    _exact(proof['files'], _positive(proof['verified']))
    _exact(report['清单摘要'], sha256(_single_bytes('manifest.json')).hexdigest())
    # 旧包的两次启动和文件数可能相同，摘要互换或以同名旧清单顶替均须拒收。
    expected = dict(安装包摘要=proof['msiSha256'], 清单摘要=report['清单摘要'], 逐件一致=proof['verified'],
                    新建配置=2, 启动次数=2)
    _exact(expected, SINGLE_TRIAL)
    return expected


def _installed(screen, batches, order):
    """先核实原件回执与两次新库，再逐项检查耗时和进程。任一不符均不确认归档，避免占用本轮目录。"""
    _fields(screen, '安装核对 重开使用新库 窗口')
    _exact(screen['安装核对'], _single_proof())
    _measurements({**screen, '客户端读数': batches}, order, _cpu)


def _collect(binary, model, order, installed, archive):
    """两种入口共用相同的原生取样和三档顺序。仅安装模式在发存图指令前接收和核验原件与各项读数。"""
    label = 'archive' if archive else 'check'
    # 安装现场须在启动前和退出后各走一次限时 30 秒的登记核实。额外等待不计入任何一档实测。
    timeout = 75 if installed else 40
    with TemporaryDirectory(prefix='bandi-load-') as directory, \
            _window(Path(directory).resolve(), installed=installed) as next_row:
        require(_strict(next_row(timeout=timeout), dict(ready=True)), 'READY')
        loads = []
        for count in map(int, order):
            if not count:
                _sample(next_row, 0)
                continue
            # 原生端只连本机环回。等全组请求实收后才开始同步取样，不能预先写入实际并发数。
            loads.append(measure(binary, count, lambda: _sample(next_row, count), enabled=True, model=model))
        closed = next_row(timeout=timeout)
        if installed:
            # 上次预览读数存在独立的异常历史。实装不得套用该例外，失败时直接断管，不留已占用的证据组。
            _fields(closed, 'closed receipt')
            require(closed['closed'] is True, 'CLOSED')
            screen = closed['receipt']
            _installed(screen, loads, order)
            require(_strict(next_row(label), dict(archived=archive)), 'ARCHIVE')
        else:
            # 保留预览版的原六帧协议和报告结构，既有归档不需要补充安装字段。
            require(_strict(closed, dict(closed=True)), 'CLOSED')
            screen = next_row(label)
    return screen, loads


def run(binary, *, model, archive=False, order='014', installed=False):
    """按固定顺序运行本机环回。installed 仅选已验单窗包，archive 只写全新证据组；均不安装或迁移。"""
    require(os.name == 'nt' and Path.cwd() == ROOT and type(archive) is bool, 'PLATFORM')
    evidence = ROOT / 'docs/evidence' / _group(order, installed)
    if installed:
        # 登记成功不代表仓内单窗凭证齐全。采样前先验一次，关窗后发出存图许可前还要复验实际回执。
        _single_proof()
    require(binary.name.lower() == 'codex.exe' and binary.is_absolute() and binary.resolve() == binary, 'CLIENT')
    require(sha256(binary.read_bytes()).hexdigest() == CLIENT.digest, 'CLIENT')
    # 先拒绝已存在的归档，避免启动客户端后才发现不能保存。落盘时仍独占创建以防并发覆盖。
    require(not archive or not os.path.lexists(evidence), 'EXISTS')
    started = datetime.now(timezone.utc).isoformat(timespec='seconds')
    screen, loads = _collect(binary, model, order, installed, archive)
    window = _input(screen, order)
    # 区分原件来源。两个入口均未接通业务调度，本轮只测同机同时等待时的资源和输入延迟。
    origin = '已安装的单窗实窗测试包' if installed else '未安装的普通预览目录树'
    data = dict(时间=started, 范围=origin + '，独立原生 Codex 本机环回，固定虚构响应，非业务调度或远端负载',
                客户端=CLIENT.version, 程序摘要=CLIENT.digest, 第三方请求=0, 重开使用新库=True, 窗口=window, 客户端读数=loads)
    if installed:
        data['安装核对'] = screen['安装核对']
    # 两个入口均保留最后一道文本检查，任何本机路径、认证或进程号不能写入报告。
    raw = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + '\n'
    require(not re.search(r'(?i)://|[a-z]:\\|bearer |api[_-]?key|authorization|sessionId|"pid"', raw), 'PRIVATE')
    if archive:
        require(evidence.resolve() == evidence and evidence.is_dir(), 'PATH')
        with (evidence / '本机三档负载.json').open('x', encoding='utf8', newline='\n') as file:
            file.write(raw)
    return data
