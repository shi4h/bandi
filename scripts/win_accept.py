"""W19 同一 Windows 候选验收。每轮新库、独占证据目录，按显式场景出题，不自动补发。"""
from contextlib import nullcontext
from datetime import datetime, timezone
from math import ceil
import json
from pathlib import Path
import re
import shutil
import sys
from tempfile import TemporaryDirectory
from threading import Lock
from time import monotonic

from . import project_delivery as delivery
from . import project_trial as trial
from . import win_parallel
from . import workbench_live as bench
from .codex_probe import require
from .codex_selected import selected
from .codex_trial import _strict
from .win_parallel_metrics import Metrics


def _tasks(exchange, count, mode, live):
    """窗口核对同一批独立原任务。上级仅串行收发短小确认帧，所有真实请求和回包在各自线程上并行。"""
    begin = exchange(dict(scenario='parallel', count=count, mode=mode))
    if mode in ('ime', 'compose'):
        require(_strict(begin, dict(waiting=True)), 'INPUT')
        print('同窗已就绪，等待预编辑。', flush=True)
        begin = exchange(dict(observe=True))
    require(_strict(begin, dict(ready=True, count=count)), 'READY')
    # 两端单调时钟以一次短握手对齐，记录整个往返作为误差上界。不得根据本机进程数量推断已并发。
    start = monotonic()
    require(_strict(exchange(dict(measure=True)), dict(measuring=True)), 'MEASURE')
    # 握手延时向上取整，不能因四舍五入少算误差，误把卡在传输边缘的一次按键记作全程在途。
    bound = ceil((monotonic() - start) * 1000)
    lock, failure = Lock(), []

    def channel(row):
        """只串行本机同一条管道的一问一答，失联后立即停止交给该控制端的任何后续投递。"""
        with lock:
            require(not failure, 'PIPE')
            try:
                return exchange(row)
            except Exception as error:
                failure.append(error)
                raise

    with Metrics(start) as metrics:
        try:
            run = win_parallel.run(count, channel, live=live, started=start, on_process=metrics.observe)
        except Exception:
            if failure:
                raise failure[0] from None
            raise
    # 本地完成必须匹配唯一尝试和任务，不能用全部 HTTP 成功掩盖少一张卡或重复核销。
    window = exchange(dict(finish=True))
    require(window.get('extraWindows') == 0 and window['running']['occupied'] == count and
            window['complete']['done'] == count and window['complete']['occupied'] == 0, 'QUEUE')
    require(len(window['timing']) == count and {row['index'] for row in window['timing']} == set(range(count)), 'CARDS')
    return dict(window=window, transmission=run, clients=metrics.report(run), clockBoundMs=bound)


def _execute(options, exchange, target, reviewer):
    """按单一明确场景处理，基础回归没有客户端，窗口断线与按钮停止分别取证，各组不能相互转用。"""
    mode, count, live = options
    if mode == 'drift':
        return target.verify(exchange)
    if mode == 'basic':
        return exchange(dict(scenario='basic'))
    if mode in ('probe', 'load', 'ime', 'compose'):
        return _tasks(exchange, count, mode, live)
    if mode in ('disconnect', 'disconnect-offline'):
        from .win_disconnect import disconnect, offline_disconnect
        return disconnect(exchange, target) if live else offline_disconnect(exchange)
    return bench._run(mode, exchange, target, reviewer)


def _session(options, stage, folder):
    """运行本次唯一空根。仅完整双仓、停止或断线需要已选宿主位置。并发实题由专用端自行核验。"""
    mode, _, live = options
    target = reviewer = None
    runtime = dict.fromkeys(('home', 'python', 'cli', 'node', 'repo', 'binary'), 'offline')
    if live and mode in ('verify', 'stop', 'disconnect', 'manual'):
        runtime = bench._runtime()
        target = selected()
    if mode == 'verify':
        # 仅二版交付拥有两次独立配置挑战，其他场景绝不启动复核。实装版本先由控制器静态核实。
        reviewer = delivery.Reviewer(Path(shutil.which('agy.exe')).resolve(strict=True), authorized=True)
    isolated = nullcontext()
    if mode == 'drift':
        # 反例只构造本机监听和独占的假配置，不能借已选中转或个人目录制造变更。
        from .win_accept_drift import session
        isolated = session()
    with TemporaryDirectory(prefix='bandi-questions-') as scratch, isolated as example:
        if example is not None:
            target, runtime = example, example.runtime
        location = Path(scratch).resolve()
        require(trial.ROOT not in location.parents and not any(location.iterdir()), 'WINDOW_SCOPE')
        runtime['scratch'] = str(location)
        with trial._controller(folder, manual=mode in ('manual', 'ime'), workbench=runtime, windows=stage) as exchange:
            if reviewer:
                require(_strict(exchange(dict(preflight=True)), dict(verified=True)), 'BEFORE_REVIEW')
                reviewer.preflight()
            return _execute(options, exchange, target, reviewer)


def _write(folder, options, stage, result):
    """成功退出后才读取同批原件复核记录。报告禁止路径、认证和回合标识，保留原始测量数字。"""
    proof = json.loads((folder / 'candidate.json').read_text(encoding='utf8'))
    require(proof['来源'] == ('当前用户实装' if stage == 'installed' else '安装输入树') and proof['原件复核'] is True, 'BUILD')
    report = dict(时间=datetime.now(timezone.utc).isoformat(), 场景=options[0], 实际外发模式=options[2], 原件=proof, 结果=result)
    data = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
    require(not re.search(r'[a-z]:[\\/]|https?:|authorization|bearer |api[_-]?key|access[_-]?token|sessionId|'
                          r'bandi-(?:org|win)-|"pid"|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}', data, re.I), 'PRIVACY')
    with (folder / 'result.json').open('x', encoding='utf8') as receipt:
        receipt.write(data + '\n')
    # 终端只显示脱敏小结。完整性能序列、截图经尺寸和内容核对后再归档。
    if 'transmission' in result:
        run = result['transmission']
        return {key: run[key] for key in ('source', 'count', 'requests', 'peak', 'overlapMs', 'inFlightMs')}
    return dict(新库=proof['profiles'], 启动=proof['starts'], 程序=proof['来源'])


def main(args):
    """只认固定操作名，目录预演和实装分别列举。任何阶段错误都结束本轮，不覆盖历史结果，不试第二个接收者。"""
    cases = {'stage-two': ('probe', 2, False), 'stage-four': ('probe', 4, False),
             'stage-live-two': ('probe', 2, True), 'stage-live-four': ('probe', 4, True),
             'stage-compose': ('compose', 2, False), 'stage-offline': ('offline', 0, False),
             'stage-drift': ('drift', 0, False), 'drift': ('drift', 0, False),
             'stage-disconnect': ('disconnect-offline', 0, False), 'stage-basic': ('basic', 0, False),
             'basic': ('basic', 0, False), 'offline': ('offline', 0, False), 'verify': ('verify', 0, True),
             'ime': ('ime', 2, True), 'compose': ('compose', 2, False), 'stop': ('stop', 0, True),
             'disconnect': ('disconnect', 0, True), 'manual': ('manual', 0, True)}
    for n in (0, 1, 4):
        cases['load-' + str(n)] = ('load', n, n > 0)
    if len(args) != 1 or args[0] not in cases:
        return 2
    stage = 'stage' if args[0].startswith('stage-') else 'installed'
    options = cases[args[0]]
    try:
        root = trial.ROOT / 'release'
        root.mkdir(exist_ok=True)
        require(root.resolve() == root and not root.is_symlink(), 'WINDOW_SCOPE')
        # 本次专用工作区保留供核对，手动入口退出后仅回收本轮临时样本。
        with TemporaryDirectory(prefix='bandi-accept-', dir=root, delete=args[0] == 'manual') as path:
            folder = Path(path)
            print('验收批次', folder.name, args[0], flush=True)
            result = _session(options, stage, folder)
            print(json.dumps(_write(folder, options, stage, result), ensure_ascii=False))
        return 0
    except (Exception, KeyboardInterrupt) as error:
        reason = str(error) if type(error) is ValueError else ''
        safe = reason if re.fullmatch('[A-Z_]{2,40}(_[0-9]{1,4})?', reason) else 'UNVERIFIED'
        print('本轮未核实，保留原尝试，未自动重发。', safe)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
