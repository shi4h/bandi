"""W20 当前用户产品候选，实装和安装前目录各自出具回执，绝不复用 W19 运行资格。"""
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

from . import project_trial as trial
from . import win_accept as windows
from .codex_probe import require


def _case(name):
    """按用途 name 返回模式、任务数和外发能力。普通简报只读本人选定的本机事项，不能借待批联调获得引擎资格。"""
    # 同一主会话历史档位另配两份隔离项目草稿。只做准备的阶段在 main 内收紧权限，不允许外来数字指定数量。
    if name in ('h-cross-10', 'h-cross-100', 'h-cross-1000'):
        return name, 0, True
    offline = (*windows.LOCAL_DESK, 'roots', 'roots-boundary', 'qexpand', 'qlead', 'qdenied', 'qversion', 'qscope', 'basic', 'offline', 'command', 'desk-check', 'desk-material', 'desk-relocate', 'queue-blocked', 'brief-desk', 'exit', 'expiry', 'drift', 'checkout', 'disconnect-offline', 'native-offline',
               'brief', 'lead', 'plan', 'rules', 'w20-deny-write', 'w20-deny-command', 'w20-drift', 'w20-undo', 'w20-recovery', 'w20-queue',
               'w20-dependency', 'w20-schedule', 'w20-receipt', 'w20-replay', 'w20-pair-offline', 'w20-login-offline', 'w20-preflight-accept', 'w20-preflight-changed', 'w20-preflight-stale', 'w20-preflight-desk', 'w20-preflight-cold', 'w20-preflight-return', 'w20-preflight-visit',
               'w20-preflight-brief', 'w20-preflight-fail', 'qisolate-local', 'qplan-local', 'qsuccession-local', 'docdesk-local', 'docdesk-full-local', 'docdesk-nogit-local', 'qstop-local')
    # 拒绝测试与第四句个人问答各有独立入口，均不得借安装前的环回获得实装资格。
    if name in windows.REFUSALS + windows.DIRECT_CHATS:
        return name, 0, True
    # 换任只允许一份提议。复核计时与变更限同版实装，不能取用安装前的合成回执。
    real = ('verify', 'manual', 'qisolate', 'qplan', 'qsuccession', 'docdesk', 'docdesk-full', 'docdesk-nogit', 'w20-brief-live', 'w20-visit', 'w20-pending-exit', 'w20-timeout', 'w20-desk-fail', 'w20-ownership', 'w20-review-time', 'w20-review-drift', 'w20-desk-undo', 'w20-desk-decline', 'w20-accept', 'w20-changed', 'w20-stale', 'w20-desk-accept', 'w20-pair', 'w20-login', 'disconnect', 'stop', 'ime', 'native', 'h10', 'h100', 'h1000', 'org', 'memory',
            'qread', 'qone', 'qtwo', 'paper', 'paper-full', 'asklost', 'org-roots', 'qrule', 'qchain', 'qcut', 'qhold',
            'w20-cut-before', 'w20-cut-during', 'w20-cut-after', 'w20-changes', 'w20-late',
            'w20-block-write', 'w20-block-test', 'w20-block-undo', 'qgate', 'qgate-file', 'queue-expire', 'doc-expire', 'org-expire', 'export-expire', 'qstop', 'qhead', 'qtransfer', 'qproposals', 'qamend', 'qamend-next', 'qwire', 'qwire-next', 'qmemory', 'qreceive', 'qquota', 'paper-conflict', 'paper-native')
    if name in offline + real:
        return name, 2 if name in ('ime', 'native', 'native-offline') else 0, name in real
    # 性能只按用户确认的三档。零任务仍须核实没有调用，其他两档只接受真实外部投递。
    if name in ('load-0', 'load-1', 'load-4'):
        return 'load', int(name[-1]), name != 'load-0'
    raise ValueError('UNKNOWN_CASE')


def _failed(folder, reason):
    """只保留本轮已有的固定错误枚举和时间。未知外发与计费不可填零，不把异常原文输出为验收证据。"""
    label = reason if re.fullmatch(r'[A-Z_]{2,48}(_[0-9]{1,4})?', reason) else 'UNVERIFIED'
    path = folder / 'failed.json'
    report = dict(时间=datetime.now(timezone.utc).isoformat(), 原因=label, 补发=False)
    with path.open('x', encoding='utf8') as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2)
    print('本批未核实，已留存错误位置，不自动重发。', label, flush=True)


def main(args):
    """只接受内建名称，先隔离本次基线，再由同版控制器逐件验包，返回当前批结果或中止码。"""
    if len(args) != 1:
        return 2
    name = args[0]
    stage = 'candidate-stage' if name.startswith('stage-') else 'candidate'
    options = _case(name.removeprefix('stage-'))
    # 安装前只允许本机封闭的临时假目标，与实装的本人选择分离。以场景和来源双重标出合成回包。
    if stage == 'candidate-stage' and options[0] in ('paper', 'paper-full', 'paper-conflict', 'paper-native', 'org', 'org-roots', 'org-expire', 'memory', 'qread', 'qone', 'qtwo'):
        options = (options[0], 0, False)
    if stage == 'candidate-stage' and options[0].startswith('h-cross-'):
        # 安装前只建项目并回看草稿，不连接原生客户端或环回，也不取得实答报告。
        options = (options[0], 0, False)
    require(stage == 'candidate' or not options[2], 'STAGE_OFFLINE')
    # 过期与双仓差异按原实装限定，目录预检不可代替。合成首版结算只能在目录预检中单独运行。
    if options[0] in ('expiry', 'checkout', 'roots-boundary', *windows.LOCAL_DESK):
        require(stage == 'candidate', 'INSTALLED_ONLY')
    if options[0].startswith('w20-preflight-') or options[0] in ('command', 'qisolate-local', 'qplan-local', 'qsuccession-local', 'docdesk-local', 'docdesk-full-local', 'docdesk-nogit-local', 'qstop-local'):
        require(stage == 'candidate-stage', 'STAGE_ONLY')
    # 手动入口只在点击核验或交接时启动客户端，不为查看工作台预先申请权限。
    if name == 'manual':
        print('W20 独立交付练习仅限虚构材料。本人核对后才投递，第三方 HTTP 明文，实际提议或复核可能计费。')
    root = trial.ROOT / 'release'
    root.mkdir(exist_ok=True)
    require(root.resolve() == root and not root.is_symlink(), 'WINDOW_SCOPE')
    with TemporaryDirectory(prefix='bandi-w20-', dir=root, delete=name == 'manual') as path:
        folder = Path(path)
        print('W20 批次', folder.name, name, flush=True)
        try:
            result = windows._session(options, stage, folder)
            summary = windows._write(folder, options, stage, result)
            print(json.dumps(summary, ensure_ascii=False))
            return 0
        except (Exception, KeyboardInterrupt) as error:
            _failed(folder, str(error) if type(error) is ValueError else '')
            return 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
