"""A09 离线复核。仅接收按 014、140、401 顺序给出的九份 result.json，不搜索目录或运行任何受测程序。"""
from collections import defaultdict
from datetime import datetime, timedelta
from hashlib import sha256
import json
from pathlib import Path
import re
from statistics import median
import sys


# 后续候选通过独立对象选择产品，不能把回执中的文字、数字或任意真值当成某一版的证明。
W20_R2 = object()
W20_R3 = object()
W20_R4 = object()
W20_R5 = object()
W20_R6 = object()
W20_R7 = object()
W20_R8 = object()
ORDERS = ((0, 1, 4), (1, 4, 0), (4, 0, 1))
ROLES = ('Browser', 'GPU', '网络服务', 'Tab', '本地服务')
PROOF = '仅接受同一当前用户实装验收版及其完整原件回执'
SHAPE = '字段、类型或计数不符合本轮脱敏结构'
CLOCK = '单调时序、握手误差或跨端关联不符'
COVER = '共同在途区间缺少完整有效的相邻进程读数'
KEYS = '首字、逐键回读、焦点或未发草稿同步证据不全'


class Invalid(ValueError):
    """仅携带本文件的固定原因，不传播路径、输入值或解析异常。"""


def _check(ok, reason=SHAPE):
    """出现矛盾立即排除本次测量，不修补缺失计量或以零代替。"""
    if not ok:
        raise Invalid(reason)


def _fields(row, names, reason=SHAPE):
    """核对完整对象的键集合，防止附带原生标识或其他来源的扩展字段。"""
    _check(type(row) is dict and set(row) == set(names.split()), reason)


def _int(value, minimum=0):
    """窗口和控制器的整数计量须能被两端精确表示，不允许布尔代替序号或次数。"""
    _check(type(value) is int and minimum <= value < 2**53)
    return value


def _number(value, upper=2**53):
    """工作量允许为零，CPU 比例不得为负数、非有限值或大于整机。"""
    _check(type(value) in (float, int) and 0 <= value <= upper, '进程计数无效')
    return value


def _unique(pairs):
    """逐层拒绝同名键，避免后一个成功标志覆盖原始无效读数。"""
    result = dict(pairs)
    _check(len(result) == len(pairs), '结果文件包含重复字段')
    return result


def _read(path):
    """只读取命令行明确指定的独立普通结果文件，拒绝重定向、别名、共享硬链接和错误编码。"""
    path = Path(path).absolute()
    _check(path.name == 'result.json' and path.resolve(strict=True) == path and path.is_file(), '结果文件不符合要求')
    info = path.stat()
    _check(info.st_nlink == 1 and info.st_size > 0, '结果文件不符合要求')
    return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=_unique)


def _product(candidate):
    """按调用方给出的固定身份返回产品与目录。只有最早两版接受布尔对象，数字、回执文字和任意真值均不能选版。"""
    if candidate is False:
        return 'Bandi W19 Acceptance', 'BandiW19Acceptance'
    if candidate is True:
        return 'Bandi W20 Candidate', 'BandiW20Candidate'
    # 后续各包版本号相同。逐一比较对象身份，避免布尔与整数相等，或伪造对象自定义相等操作冒用登记。
    for number, marker in enumerate((W20_R2, W20_R3, W20_R4, W20_R5, W20_R6, W20_R7, W20_R8), 2):
        if candidate is marker:
            return f'Bandi W20 Candidate {number}', f'BandiW20Candidate{number}'
    raise Invalid(PROOF)


def _proof(proof, *, candidate=False):
    """按调用端指定的实装产品核实登记和组件。默认只认 W19，W20 需显式指定，不能由回执自行选择。"""
    product, folder = _product(candidate)
    _fields(proof, '来源 安装 构建 包 清单 profiles starts 原件复核', PROOF)
    _check(proof['来源'] == '当前用户实装' and proof['原件复核'] is True and
           _int(proof['profiles']) == _int(proof['starts']) == 1, PROOF)
    signatures = [proof[name] for name in ('构建', '包', '清单')]
    _check(all(type(s) is str and re.fullmatch('[0-9a-f]{64}', s) for s in signatures) and len(set(signatures)) == 3, PROOF)
    # 同版本号的旧试用产品与安装输入树都不能混入。件数取自已复核的实装登记，不借用上一版总数。
    installed = proof['安装']
    _fields(installed, '产品 版本 当前用户 产品状态 本地功能状态 组件标记 文件数 总字节 安装位置', PROOF)
    _check(installed['产品'] == product and installed['版本'] == '0.1.0' and
           installed['安装位置'] == 'LocalAppDataFolder/' + folder and installed['当前用户'] is True, PROOF)
    _check(_int(installed['产品状态']) == 5 and _int(installed['本地功能状态']) == 3 and
           0 < _int(installed['组件标记']) == _int(installed['文件数']) <= 1024 and _int(installed['总字节']) > 0, PROOF)


def _queue(window, n):
    """对照同一窗口的运行和完成快照。零任务也必须完整记录两个零占用快照。"""
    _fields(window, 'launchMs extraWindows running complete input timing samples')
    _check(_int(window['extraWindows']) == 0 and _int(window['launchMs']) > 0, '窗口数量或启动计时不符')
    for key, finished in [('running', 0), ('complete', n)]:
        state = window[key]
        _fields(state, 'tasks capacity occupied matching started done simulated')
        # 预留后须全部在同一时点占用名额，结束后无遗漏。只有与原任务逐项匹配的队列可进入汇总。
        values = [_int(state[field]) for field in ('tasks', 'capacity', 'occupied', 'started', 'done', 'simulated')]
        _check(state['matching'] is True and values == [n, n, n - finished, n, finished, 0], '原队列占用或结算不符')


def _transmission(run, n):
    """以各路请求正文写完到响应末块复算实传交集。首块前重叠另计，进程存活与屏障等待不作实传。"""
    _fields(run, 'source count requests peak overlapMs inFlightMs lanes')
    _check(run['source'] == ('live' if n else 'idle') and
           all(_int(run[key]) == n for key in ('count', 'requests', 'peak')), '实传来源、请求次数或峰值并发不符')
    lanes = run['lanes']
    _check(type(lanes) is list and len(lanes) == n)
    flight, overlap = _int(run['inFlightMs']), _int(run['overlapMs'])
    # 空载没有任何外发时间轴，不能造出零耗时的请求或客户端进程。
    if not n:
        _check(flight == overlap == 0, '空载出现传输记录')
        return None
    names = 'startedMs requestMs permittedMs releasedMs sentMs firstByteMs receivedMs endedMs'
    for i, lane in enumerate(lanes):
        _fields(lane, names + ' index barrierMs tokens requestBytes responseBytes')
        times = [_int(lane[key]) for key in names.split()]
        _check(_int(lane['index']) == i and times == sorted(times), CLOCK)
        _check(abs(times[3] - times[2] - _int(lane['barrierMs'])) <= 1, CLOCK)
        # 真实请求和答复均须有字节计量，Token 只沿用已报告值，不能据此推断费用。
        _int(lane['tokens'])
        _int(lane['requestBytes'], 1)
        _int(lane['responseBytes'], 1)
    _check(max(r['permittedMs'] for r in lanes) <= min(r['releasedMs'] for r in lanes), '未等齐许可即已放行')
    # 两端时点与区间各自取整，最多相差一毫秒。单路上游不定义多路首块重叠，必须为零。
    start, end = max(r['sentMs'] for r in lanes), min(r['receivedMs'] for r in lanes)
    first = max(0, min(r['firstByteMs'] for r in lanes) - start)
    _check(end > start and flight > 0 and abs(end - start - flight) <= 1, '各路没有可核实的共同在途区间')
    _check((abs(first - overlap) <= 1 if n > 1 else overlap == 0) and overlap <= flight, CLOCK)
    return start, end


def _card_times(rows, lanes, bound, values):
    """按原索引合并窗口与宿主时序。宿主先发握手，窗口原点只可能落在该往返内，取整另留一毫秒。"""
    _check(type(rows) is list and len(rows) == len(lanes))
    seen, last = set(), 0
    for row in rows:
        _fields(row, 'index queueMs reservedMs startedMs answerMs shownMs visibleMs')
        i = _int(row['index'])
        _check(i < len(lanes) and i not in seen, '卡片回报缺失或重复')
        seen.add(i)
        times = [_int(row[k]) for k in ('queueMs', 'reservedMs', 'startedMs', 'answerMs', 'shownMs')]
        queue, reserved, started, answer, shown = times
        # 控制器每路收件后先等卡片显示再收下一路，不能颠倒显示和到达的次序。
        _check(times == sorted(times) and last <= answer and shown - answer == _int(row['visibleMs']), CLOCK)
        last = shown
        lane = lanes[i]
        _check(reserved <= lane['startedMs'] + 1 and lane['requestMs'] <= started + bound + 1 and
               started <= lane['permittedMs'] + 1 and lane['receivedMs'] <= answer + bound + 1 and shown <= lane['endedMs'] + 1, CLOCK)
        # 收件至可见按窗口端实测，区别于收到外部末块、原生退出和进程间传递的耗时。
        values['排队至预留毫秒'].append(reserved - queue)
        values['预留至启动毫秒'].append(started - reserved)
        values['提议到卡片显示毫秒'].append(shown - answer)
        values['排队至完成显示毫秒'].append(shown - queue)
        values['等齐毫秒'].append(lane['barrierMs'])
        values['发完至首块毫秒'].append(lane['firstByteMs'] - lane['sentMs'])
        values['发完至末块毫秒'].append(lane['receivedMs'] - lane['sentMs'])
        values['报告Token'].append(lane['tokens'])


def _input(row, inside, values):
    """核验同一轮六字合成输入、未保存状态及最终持久化，返回分档计时和原稿同步覆盖。"""
    # 旧同步提示可能属于上一份拼音。必须同时观测本轮修改和最终落库，缺少其一就不能把原框回读当作保稿。
    _fields(row, 'startMs firstMs keysMs readMs savedMs synthetic retained focused unsent dirty persisted', KEYS)
    _check(all(row[k] is True for k in ('synthetic', 'retained', 'focused', 'unsent', 'dirty', 'persisted')), KEYS)
    _check(type(row['keysMs']) is list and len(row['keysMs']) == 6, KEYS)
    keys = [_int(ms) for ms in row['keysMs']]
    start, read, saved = (_int(row[k]) for k in ('startMs', 'readMs', 'savedMs'))
    # 相邻回读时点作差，可与整段严格对账。六个字都应在实传期间完成输入，保存防抖可能延后，单列覆盖。
    _check(keys[0] == _int(row['firstMs']) and sum(keys) == read < saved, KEYS)
    _check(inside[0] <= start and start + read <= inside[1], '输入未完整落入本档可核实的观察区间')
    values['首字含预编辑毫秒'].append(keys[0])
    values['后五字逐字毫秒'].extend(keys[1:])
    values['六字读回毫秒'].append(read)
    values['首击至同步毫秒'].append(saved)
    values['读回至同步毫秒'].append(saved - read)
    return dict(首击时点毫秒=start, 逐字回读毫秒=keys, 首击至同步毫秒=saved, 窗口内同步=start + saved <= inside[1])


def _process(row, peak):
    """检查同一角色在本次测量中的工作集与累计峰值，返回更新的峰值；计数器回退不能拼作同一进程。"""
    high = _int(row['peakKiB'], 1)
    _check(high >= max(peak, _int(row['workingSetKiB'], 1)), '进程工作集或峰值异常')
    return high


def _application(samples, inside):
    """核实整轮应用逐帧五个进程与连续间隔，仅取完整落在保守共同窗口的 CPU 差值。"""
    peaks, last, result = dict.fromkeys(ROLES, 0), None, []
    _check(type(samples) is list and samples, COVER)
    for row in samples:
        _fields(row, 'atMs intervalMs processes valid')
        at, interval = _int(row['atMs'], 1), _int(row['intervalMs'], 1)
        _check(interval <= at and (last is None or at - interval == last), CLOCK)
        last = at
        # 仅看 valid 标志会漏掉进程重复或计数异常。按角色核实每一帧，绝不通过丢弃异常点凑样本。
        _check(row['valid'] is True and type(row['processes']) is list, '应用进程快照无效')
        roles = {}
        for proc in row['processes']:
            _fields(proc, 'role cpuPercent workingSetKiB peakKiB')
            role = proc['role']
            _check(role in ROLES and role not in roles, '应用进程角色重复或未知')
            peaks[role] = _process(proc, peaks[role])
            _number(proc['cpuPercent'], 100)
            roles[role] = proc
        _check(len(roles) == len(ROLES), '应用进程快照缺少角色')
        if inside[0] <= at - interval and at <= inside[1]:
            result.append((at - interval, at, roles))
    _check(result, COVER)
    return result


def _cpu(row, previous, cores):
    """使用客户端 CPU 毫秒、原始时间差和本轮逻辑核数反算百分比。容差只来自证据字段的取整精度。"""
    delta, cpu, pct = _number(row['intervalMs']), _number(row['cpuMs']), _number(row['cpuPercent'], 100)
    _check(delta > .0005 and abs(row['atMs'] - previous - delta) <= 1.001, CLOCK)
    # 时间差和 CPU 毫秒保留三位，百分比四位。低 CPU 增量也不能直接用首个基线的空值代替。
    lower = (cpu - .0005) * 100 / (delta + .0005) / cores
    upper = (cpu + .0005) * 100 / (delta - .0005) / cores
    _check(lower - .00005 <= pct <= upper + .00005, '客户端 CPU 差值和百分比不符')


def _coverage(rows, start, end):
    """复算取样器的严格开区间，CPU 必须同时拥有前后两个在途读数。"""
    points = sum(start < row['atMs'] < end for row in rows)
    pairs = sum(start < a['atMs'] < b['atMs'] < end and b['intervalMs'] is not None for a, b in zip(rows, rows[1:]))
    return points, pairs


def _client(rows, coverage, lane, shared, cores):
    """每路独立校验基线、时序和计数。实传区间外的退出竞争只记录次数，不把跨缺口差值算入共同区间。"""
    _fields(coverage, 'index samples intervals activeSamples activeIntervals sharedSamples sharedIntervals failures')
    failures, i = coverage['failures'], lane['index']
    _check(type(failures) is list and _int(coverage['index']) == i and rows, COVER)
    _check(all(lane['startedMs'] <= _int(t) <= lane['endedMs'] and
               not shared[0] <= t <= shared[1] for t in failures) and failures == sorted(failures), COVER)
    previous, peak, count, result = None, 0, 0, []
    for row in rows:
        at = row['atMs']
        _check(lane['startedMs'] <= at <= lane['endedMs'] and (previous is None or previous < at), CLOCK)
        peak = _process(row, peak)
        # 首读及失效后第一帧必须没有差值，不允许用 CPU 零值冒充基线。
        if previous is None or any(previous <= t <= at for t in failures):
            _check(all(row[k] is None for k in ('intervalMs', 'cpuMs', 'cpuPercent')), COVER)
        else:
            _cpu(row, previous, cores)
            count += 1
            if shared[0] < previous < at < shared[1]:
                result.append((previous, at, {'客户端' + str(i + 1): row}))
        previous = at
    # 逐项与原覆盖统计对账，不能相信一枚 complete 标志或把其他路的读数借给本路。
    expected = [len(rows), count, *_coverage(rows, lane['sentMs'], lane['receivedMs']), *_coverage(rows, *shared)]
    keys = ('samples', 'intervals', 'activeSamples', 'activeIntervals', 'sharedSamples', 'sharedIntervals')
    _check(result and expected == [_int(coverage[k]) for k in keys], COVER)
    return result


def _clients(data, lanes, shared):
    """只认原始实题进程，校验合并后的时间与路次顺序。空载客户端必须无样本、无覆盖判定。"""
    _fields(data, 'source intervalMs cores samples coverage complete')
    cores, n = _int(data['cores'], 1), len(lanes)
    _check(data['source'] == ('live' if n else 'idle') and _int(data['intervalMs']) == 100)
    if not lanes:
        _check(data['samples'] == data['coverage'] == [] and data['complete'] is None, '空载出现客户端计数')
        return []
    _check(data['complete'] is True and type(data['coverage']) is list and len(data['coverage']) == n, COVER)
    grouped, previous = [[] for _ in lanes], (-1, -1)
    _check(type(data['samples']) is list)
    for row in data['samples']:
        _fields(row, 'index atMs workingSetKiB peakKiB intervalMs cpuMs cpuPercent')
        key = _int(row['atMs']), _int(row['index'])
        _check(key > previous and key[1] < n, CLOCK)
        grouped[key[1]].append(row)
        previous = key
    return [_client(grouped[i], data['coverage'][i], lane, shared, cores) for i, lane in enumerate(lanes)]


def _aligned(streams, bound):
    """按 CPU 差值的实际起止时刻对齐。仅取全部进程区间确定相交的组合，单个读数不得在合计中重复。"""
    cursors = [0] * len(streams)
    result = []
    while all(i < len(rows) for i, rows in zip(cursors, streams)):
        current = [rows[i] for i, rows in zip(cursors, streams)]
        starts, ends, groups = zip(*current)
        # 窗口原点在握手内向后偏移。按最晚开始及最早结束求保守交集，保留一毫秒的时点舍入余量。
        if len(streams) > 1 and max(starts[0] + bound, *starts[1:]) + 1 >= min(ends):
            cursors[ends.index(min(ends))] += 1
            continue
        # 样本不是同一瞬间。输出计数器读完时点的最大可能偏差，空载没有跨端对齐。
        skew = max(ends[0] + bound, *ends[1:]) - min(ends) + 1 if len(streams) > 1 else 0
        result.append((skew, {key: proc for group in groups for key, proc in group.items()}))
        cursors = [i + 1 for i in cursors]
    _check(result, COVER)
    return result


def _record(row, n, *, candidate=False):
    """按指定产品和任务数复核一次实装结果，返回同版事实和观察区间内可互证的数据，两个产品共用计时规则。"""
    _fields(row, '时间 场景 实际外发模式 原件 结果')
    _check(row['场景'] == 'load' and row['实际外发模式'] is bool(n), '场景或实传模式与轮换次序不符')
    _proof(row['原件'], candidate=candidate)
    at = datetime.fromisoformat(row['时间'])
    _check(at.utcoffset() == timedelta(0) and at.isoformat() == row['时间'], CLOCK)
    # 零组也有独立主窗、启动和合成输入。无传输时使用实测应用样本范围，不造客户端读数。
    result = row['结果']
    _fields(result, 'window transmission clients clockBoundMs')
    window, run, clients = result['window'], result['transmission'], result['clients']
    bound = _int(result['clockBoundMs'], 1)
    _queue(window, n)
    shared = _transmission(run, n)
    if shared:
        # 窗口侧起点相对控制器在零到握手上界内。剔除取整边界，不能把传输之前的输入算作在途输入。
        inside = shared[0] + 2, shared[1] - bound - 2
        _check(inside[0] < inside[1], CLOCK)
    else:
        _check(type(window['samples']) is list and window['samples'], COVER)
        inside = 0, _int(window['samples'][-1]['atMs'])
    values = defaultdict(list)
    _card_times(window['timing'], run['lanes'], bound, values)
    typing = _input(window['input'], inside, values)
    app = _application(window['samples'], inside)
    # 输入必须落在应用实际采样范围内，不能只有启动预热或在途结束后的一段补录。
    first, last = window['samples'][0], window['samples'][-1]
    _check(first['atMs'] - first['intervalMs'] <= typing['首击时点毫秒'] <= last['atMs'] - window['input']['readMs'], COVER)
    if not n:
        # 零档没有网络等待，上游专门持续观察 3600 毫秒。预留最后一个实际取样周期给退出，不引入性能通过线。
        _check(typing['窗口内同步'] and last['atMs'] + max(s['intervalMs'] for s in window['samples']) >= 3600, COVER)
    native = _clients(clients, run['lanes'], shared)
    # 宿主上报是否完整与实际相邻样本独立核对。先逐路保留本轮覆盖，再为合计挑选同一时段的观察。
    pairs = _aligned([app, *native], bound)
    brief = dict(任务=n, 实传请求数=run['requests'], 启动至草稿可见毫秒=window['launchMs'], 握手误差上界毫秒=bound,
                 可核实输入区间毫秒=list(inside), **typing, 应用间隔数=len(app), 合计样本=len(pairs))
    if shared:
        brief.update(共同在途区间毫秒=list(shared), 共同在途毫秒=run['inFlightMs'],
                     客户端间隔数=[len(series) for series in native], 最大采样错位上界毫秒=max(p[0] for p in pairs),
                     区间外失效读数=sum(len(c['failures']) for c in clients['coverage']))
        if n > 1:
            brief['共同等待首块毫秒'] = run['overlapMs']
    # 只比较原始测量主体的摘要，修改时间和复制文件名不能让同一次观察被计算两遍。摘要不进入输出。
    signature = sha256(json.dumps(result, sort_keys=True, allow_nan=False).encode()).digest()
    return dict(proof=row['原件'], at=at, signature=signature, cores=clients['cores'],
                brief=brief, pairs=pairs, values=values, count=n)


def _stats(values):
    """列明样本数和最小、中位、最大值，不从少量样本拟定阈值或尾延迟分位数。"""
    return dict(样本=len(values), 最小=round(min(values), 4), 中位=round(median(values), 4), 最大=round(max(values), 4))


def resource_series(pairs, roles):
    """对齐点按所选角色求和，返回未舍入的工作集与整机 CPU 序列。实测汇总和正式预算须使用同一批点。"""
    memory = [sum(sample[k]['workingSetKiB'] for k in roles) / 1024 for _, sample in pairs]
    cpu = [sum(sample[k]['cpuPercent'] for k in roles) for _, sample in pairs]
    return memory, cpu


def _resources(pairs):
    """在同一批对齐样本内先逐时点加总，再分别统计进程和合计。共享页重复计数，不能当成系统物理占用。"""
    processes = {role: [role] for role in pairs[0][1]}
    processes['应用合计'] = list(ROLES)
    native = [role for role in pairs[0][1] if role not in ROLES]
    if native:
        processes['客户端合计'] = native
        processes['近时点合计'] = list(pairs[0][1])
    # 各进程峰值可能分处不同时刻，合计只用各采样点实际工作集。CPU 按整机百分比直接相加。
    result = {}
    for group, roles in processes.items():
        memory, cpu = resource_series(pairs, roles)
        result[group] = dict(工作集MiB=_stats(memory), CPU百分比=_stats(cpu))
    return result


def _group(records, count):
    """每档只汇总三次同版记录。保留各次在途、误差与取样数，样本量不相等时不把合并中位当作等权轮次。"""
    selected = [row for row in records if row['count'] == count]
    values, pairs, rounds = defaultdict(list), [], []
    for row in selected:
        for name, points in row['values'].items():
            values[name].extend(points)
        pairs.extend(row['pairs'])
        # 时长较长的回合可能贡献更多帧。另给出每轮独立合计中位，便于人工复核波动。
        total = _resources(row['pairs'])['近时点合计' if count else '应用合计']
        rounds.append(dict(**row['brief'], 工作集中位MiB=total['工作集MiB']['中位'], CPU中位百分比=total['CPU百分比']['中位']))
    return dict(任务=count, 外发次数=sum(r['实传请求数'] for r in rounds), 三轮=rounds,
                交互与执行={name: _stats(points) for name, points in values.items()}, 进程=_resources(pairs))


def summarize(reports, *, candidate=False):
    """核对同一指定产品的九份脱敏结果。完整才分档统计，无效时仅列序号和固定原因，预算由调用端另核。"""
    if type(reports) is not list or len(reports) != 9:
        return dict(有效=False, 原因=[dict(序号=0, 原因='请按轮换顺序明确给出九份结果')])
    accepted, errors, seen = [], [], set()
    for index, (row, count) in enumerate(zip(reports, sum(ORDERS, ())), 1):
        try:
            record = _record(row, count, candidate=candidate)
            # 时间戳、原件和内容分别比较。不得借另一安装版、重复样本或异机核数填补任一档。
            if accepted:
                _check(record['proof'] == accepted[0]['proof'], PROOF)
                _check(record['cores'] == accepted[0]['cores'], '逻辑核数发生变化')
                _check(record['at'] > accepted[-1]['at'], '记录时间未按三轮次序递增')
            _check(record['signature'] not in seen, '测量主体重复')
            seen.add(record['signature'])
            accepted.append(record)
        except Invalid as error:
            errors.append(dict(序号=index, 原因=str(error)))
        except (ValueError, TypeError, KeyError, OverflowError, RecursionError, IndexError):
            errors.append(dict(序号=index, 原因=SHAPE))
    if errors:
        return dict(有效=False, 原因=errors)
    # 不输出时间、包标识和任意输入字符串。有效只代表可供人工定阈的共同观测，不等于性能达标。
    groups = [_group(accepted, n) for n in ORDERS[0]]
    return dict(有效=True, 同一实装原件=True, 逻辑核数=accepted[0]['cores'], 轮换=ORDERS,
                实传请求数=sum(g['外发次数'] for g in groups), 合成输入保稿次数=len(accepted), 档位=groups,
                说明='首字含合成预编辑，资源按对齐样本统计，共享页重复计数。' + ('沿用本人确认的本机预算。' if candidate else '性能阈值待人工确认。'))


def main(paths):
    """只读本次给出的九个文件并将脱敏 JSON 写到标准输出。任一文件无效返回非零，不查其他目录或补跑。"""
    if len(paths) != 9:
        result = summarize([])
    else:
        reports = []
        for index, path in enumerate(paths, 1):
            try:
                reports.append(_read(path))
            except (OSError, ValueError, RuntimeError, TypeError):
                result = dict(有效=False, 原因=[dict(序号=index, 原因='结果文件无法核实，请检查路径、编码和重复字段')])
                break
        else:
            result = summarize(reports)
    print(json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2))
    return 0 if result['有效'] else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
