"""W19 同一临时工作台。个人问答由桌面服务另行核验，项目控制器只接受本轮新建虚构双仓的单次提议。"""
import json
from pathlib import Path
import re
import secrets
import shutil
import sys
from tempfile import TemporaryDirectory

from . import project_delivery as delivery
from . import project_live as live
from . import project_trial as trial
from .codex_probe import require
from .codex_selected import question_binary, selected
from .codex_trial import _strict


def _runtime():
    """只将启动问答所需的固定程序位置交给宿主，配置与认证均不进入启动参数、报告或页面。"""
    return dict(home=str(Path.home()), python=sys.executable, cli=str(Path(shutil.which('codex.cmd')).parent),
                binary=str(question_binary()), node=str(Path(shutil.which('node.exe')).parent), repo=str(trial.ROOT))


def _stopped(exchange, replay):
    """实际停止必须由匹配进度的用户决定引起。再确认同库重开、尝试唯一且已启动的用量没有退还。"""
    result = exchange(dict(stopped=True))
    size = result.get('bytes')
    require(type(size) is int and 0 < size <= 4194304, 'PROGRESS')
    require(_strict(result, dict(frames=1, bytes=size, reopened=True, unknown=1, call='started')), 'RECOVERY')
    return dict(来源='本机模拟' if replay else '真实中转', 实收字节=size, 重开待核实=1, 占用保留=True)


def _offline(exchange):
    """离线只仿造一帧数字和一次关联，缺少真实程序位置，绝不能将模拟通过提升为问答或开发资格。"""
    case = 'W17-' + secrets.token_hex(8)
    attempt = exchange(dict(case=case))['reserved']
    request = dict(case=case, attemptId=attempt)
    trial._rehearsal(case, lambda links: _strict(exchange(dict(request, links=links)), dict(permitted=True)))
    answer = exchange(dict(request, progress=dict(seq=1, bytes=100)))
    require(_strict(answer, dict(seq=1, tracking=False)), 'TRACKING')
    return _stopped(exchange, True)


def _review(exchange, reviewer, ready, reservation, *, installed=False):
    """按原预约核准独立二版与同窗问答。installed 要求额外的整页重载并返回脱敏明细，开发轮保留原摘要。"""
    require(set(ready) == {'review'} and ready['review']['attemptId'] != reservation['reserved'], 'HANDOFF')
    packet = ready['review']
    conclusion = reviewer.review(packet, delivery._check(packet, exchange))
    result = exchange(dict(opinion=conclusion))
    require(conclusion['columns'] is True and conclusion['empty'] is True and len(reviewer.reports) == 3, 'REVIEW')
    # 复用原受控双仓全部审批与验收核对，再独立检查同窗个人询问及重开前的业务计数。
    approved, delivered = delivery._proof(result['report'], 1280)
    question = result['question']
    deltas, tokens = question['deltas'], question['tokens']
    require(len(deltas) == 1 and type(deltas[0]) is int and 0 <= deltas[0] <= 128, 'QUESTION')
    require(len(tokens) == 5 and all(type(n) is int and n > 0 for n in tokens), 'METER')
    require(_strict(question, dict(width=1280, extraWindows=0, attempts=1, calls=1, deltas=deltas,
                                    unverifiedDraftKept=True, sourceChecked=True, cleared=True, matches=True,
                                    tasksUnchanged=True, reloads=int(installed), tokens=tokens)), 'QUESTION')
    summary = dict(二版='已验收', 复核用量=[v['实报用量']['totalTokens'] for v in reviewer.reports],
                   个人增量=deltas[0], 个人验证及实答用量=tokens)
    # 仅同版实装端要求重载并归档已逐字段核准的内容。既有开发入口仍保留原来的范围与返回格式。
    if installed:
        summary.update(审批=approved, 交付=delivered, 同窗个人问答=question)
    return result, summary


def _run(mode, exchange, target, reviewer, *, installed=False):
    """按 mode 等待原窗逐次确认，再生成一次原生提议。installed 只决定完整复核的回执范围，未发起项目则直接返回。"""
    # 原手动路径收到开发回执即退出控制器，导致本人不能继续独立复核。只有指定实装用途延长原管道。
    exercises = ('w20-accept', 'w20-changed', 'w20-stale', 'w20-desk-accept', 'w20-desk-fail')
    manual_delivery = installed and mode in ('manual', *exercises)
    if mode in exercises or manual_delivery:
        require(installed and mode in ('manual', *exercises) and reviewer is None, 'WINDOW_SCOPE')
    accepted = exchange(dict(scenario='workbench', mode=mode))
    if mode == 'manual' and _strict(accepted, dict(unused=True)):
        return dict(项目='未发起')
    require(accepted.get('begin') is True and re.fullmatch('[0-9a-f]{64}', accepted['build']), 'WINDOW_SCOPE')
    print('工作台入口与页面摘要', accepted['build'], flush=True)
    if mode == 'offline':
        return _offline(exchange)
    developer = live._prepare(target)
    case, = developer.batch.cases
    reservation = exchange(dict(case=case))
    try:
        ready, usage = live.tracked_round(developer, exchange, reservation)
    except ValueError as error:
        # 断管、配置失效和远端报错也能中止调用，只有本人确切停止的样本可以进入冷启动核验。
        if mode == 'stop' and str(error) == 'TRACKING_STOPPED':
            return _stopped(exchange, False)
        raise
    require(mode != 'stop', 'MISSED_STOP')
    if mode == 'verify':
        result, more = _review(exchange, reviewer, ready, reservation, installed=installed)
    elif manual_delivery:
        # 仅在本人明确要求交接后才允许验证。自动化复验与本人操作使用不同的结果结构。
        from .w20_delivery import finish_manual
        if mode == 'manual':
            result, more = finish_manual(exchange, ready, reservation)
        else:
            # 普通工作区复验与双仓专用入口共用同一完整交付判据，外层原件仍分别标出真实入口。
            result, more = finish_manual(exchange, ready, reservation, exercise=mode)
    else:
        require(ready.get('settled') in ('stopped', 'done'), 'SETTLEMENT')
        result, more = ready, dict(本人决定=ready['settled'])
    # 只输出经原生传输和本机收件共同证实的数字。进度为抽样，最后一帧不代表完整大小。
    row, = developer.relay.report['http']
    require(type(result['frames']) is int and 1 <= result['frames'] <= 32, 'PROGRESS')
    require(type(result['bytes']) is int and 0 < result['bytes'] <= row['responseBytes'], 'PROGRESS')
    return dict(开发用量=usage['total_tokens'], 进度次数=result['frames'], 响应字节=row['responseBytes'], **more)


def main(args):
    """默认只启动手动工作台。自动实测须明确选取单一场景，验收目录与用户手动目录分开。"""
    modes = {(): 'manual', ('--verify',): 'verify', ('--stop',): 'stop', ('--offline',): 'offline'}
    mode = modes.get(tuple(args))
    if not mode:
        return 2
    if mode == 'manual':
        print('临时工作台仅限虚构材料，退出不保留。请仅在窗口中主动核对和发送。', flush=True)
    try:
        reviewer = None
        if mode == 'offline':
            target = None
            runtime = dict.fromkeys(('home', 'python', 'cli', 'node', 'repo', 'binary'), 'offline')
        else:
            runtime = _runtime()
            target = selected()
        # 手动点击仅限开发提议，不能自动触发 agy。双仓自动验收在本批先完成两次配置挑战。
        if mode == 'verify':
            print('仅虚构同窗验收，脚本代点。第三方 Codex 和本机 agy 将产生真实请求。', flush=True)
            reviewer = delivery.Reviewer(Path(shutil.which('agy.exe')).resolve(strict=True), authorized=True)
            reviewer.preflight()
        # 退出后不保留手动库。验收保留专用隔离根供核实，不自动发布任何原始截图或运行文件。
        root = trial.ROOT / 'release'
        root.mkdir(exist_ok=True)
        require(root.resolve() == root and not root.is_symlink(), 'WINDOW_SCOPE')
        with TemporaryDirectory(prefix='bandi-bench-', dir=root, delete=mode == 'manual') as folder, \
                TemporaryDirectory(prefix='bandi-questions-') as scratch:
            # 问答客户端不得继承项目祖先的指令。仓内新临时目录也会触发原生 instructionSources，必须另起空根。
            location = Path(scratch).resolve()
            require(trial.ROOT not in location.parents and not any(location.iterdir()), 'WINDOW_SCOPE')
            runtime['scratch'] = str(location)
            if mode != 'manual':
                print('核验批次', Path(folder).name, flush=True)
            with trial._controller(Path(folder), manual=mode == 'manual', workbench=runtime) as exchange:
                result = _run(mode, exchange, target, reviewer)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (Exception, KeyboardInterrupt) as error:
        # 系统与网络异常可能带有私人路径，仅保留有限的仓内进度标记。不能据此自动再发一题。
        reason = str(error) if type(error) is ValueError else ''
        allowed = {'CONFIG', 'RECOVERY', 'PROGRESS', 'METER', 'QUESTION', 'TRACKING_STOPPED', 'REVIEW',
                   'RELAY_RESPONSE', 'RELAY_TRANSPORT', 'TRACKING_LOST', 'PROJECT_REVOKED', 'TRACKING_SIZE'}
        safe = reason if reason in allowed or re.fullmatch('WINDOW_[A-Z]+(_[0-9]{1,4})?', reason) else 'UNVERIFIED'
        print('本次提议未完成，已受理的尝试请查看原回执。未自动重发。', safe)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
