"""T13 包外冷启核对。首进程只送一份虚构环回题，重开只按内存中的原号查状态，不要求或取得执行权。"""
import json
from pathlib import Path
from secrets import token_hex
import shutil
import sys
from tempfile import TemporaryDirectory

from . import codex_probe as c
from . import project_lifecycle as life
from . import w20_client_fact as fact


_KNOWN = frozenset(('CLIENT', 'BINARY_CHANGED', 'VERSION', 'PROFILE', 'THREAD', 'NO_POST', 'RPC_4', 'READ_SCOPE',
                    'READ_PROFILE', 'NOT_ACTIVE', 'CLIENT_EXIT', 'ROOT_CHANGED', 'WORK_CHANGED', 'MEMORY_CHANGED',
                    'SCOPE_DENIED', 'REOPEN_EVENT', 'REOPEN_EXIT', 'READ_STATUS', 'LATE_EVENT', 'CLOSE_TIMEOUT',
                    'BAD_RESPONSE', 'UNEXPECTED_REQUEST', 'CLIENT_TIMEOUT', 'READ_STATE', 'CLIENT_POST'))


def _first(binary, root, report):
    """用固定客户端和新根运行原活动查询组。原回合完成、进程退出并关闭唯一收件端后才返回本批根及归属。"""
    with life.HTTPServer(('127.0.0.1', 0), life._Receiver) as server:
        server.route = '/' + token_hex(24)
        url = 'http://127.0.0.1:' + str(server.server_port) + server.route
        marker = c.initialize(root, url, fact.MODEL, {})
        # 临时线程沿用原有只读模板、关闭记忆和禁止重试的设置，测试题及归属不得从外部传入。
        prompt = '本次虚构校对 ' + token_hex(12) + '，请仅回复“' + life._ANSWER + '”'
        home = life._Home(root, fact.MODEL, marker, prompt, life._layout(root))
        with life._client(binary, home) as first:
            fact._start(first)
            life._negatives(first.owner)
            # 此处沿用实测的在途查验和唯一题号核对。首进程不得为补证再发第二题。
            c.require(fact._exchange(first, server, '--codex-active') == 'completed', 'CLIENT_POST')
        c.require(first.exit_code == 0, 'CLIENT_EXIT')
    report.update(首进程已完成=True, 本机环回收件=1, 首次活动查询已匹配=True)
    return home, first.owner


def _clean(channel):
    """冷启只允许既有初始化状态通知，拒绝已读标记、运行回合、迟到动作或额外消息。"""
    c.require(not channel.inbox.notices and all(kind in ('remoteControl/status/changed', 'account/rateLimits/updated')
                                               for kind, _ in channel.events), 'REOPEN_EVENT')


def _query(channel, owner, report):
    """只给本次冷启进程查询原线程一次。返回经核实的状态枚举；没有结果的原请求仅记未知，不解析其错误正文。"""
    c.require(channel.reopened and channel.owner is owner and owner.work == channel.home.root / 'work', 'SCOPE_DENIED')
    _clean(channel)
    report.update(阶段='定向查询', 冷启只读尝试=1)
    try:
        # 原 control 的 active=True 专指 includeTurns=false。新进程第一次使用编号 4，禁止全文读取和补查。
        result = channel.control('thread/read', active=True)
    except ValueError as error:
        if error.args == ('RPC_4',):
            return None
        raise
    # 沿用原在途查验的空阅读记录和临时线程限制。不能读取返回的路径，或借另一目录的同号通过。
    c.require(type(result) is dict and set(result) == {'thread', 'readState'} and result['readState'] is None, 'READ_SCOPE')
    thread = result['thread']
    c.require(type(thread) is dict and thread.get('id') == owner.thread and thread.get('cwd') == str(owner.work)
              and thread.get('turns') == [], 'READ_SCOPE')
    c.require(thread.get('ephemeral') is True and thread.get('modelProvider') == 'localcheck', 'READ_PROFILE')
    # 原回合已完整结束，活动状态不能证明恢复，未加载也只证明原号可见。绝不转发任意客户端枚举。
    status = thread.get('status')
    c.require(type(status) is dict and status.get('type') in ('idle', 'notLoaded'), 'READ_STATUS')
    return '空闲' if status['type'] == 'idle' else '未加载'


def _run(binary, report):
    """每次只在当次新建的物理空目录完成两进程核对。第二进程无模型收件端，退出及记忆基线均核实后才报告。"""
    with TemporaryDirectory(prefix='bandi-w20-cold-') as temp:
        root = Path(temp)
        c.require(root.is_absolute() and root.resolve(strict=True) == root and not any(root.iterdir()), 'ROOT_CHANGED')
        report['阶段'] = '本机环回'
        home, owner = _first(binary, root, report)
        # 重新核对同一程序、根、工作区和原始配置后，既不建线程，也不发回合或主动中断。
        report['阶段'] = '冷启握手'
        with life._client(binary, home, owner) as reopened:
            status = _query(reopened, owner, report)
        _clean(reopened)
        c.require(reopened.exit_code == 0, 'REOPEN_EXIT')
        # 只核本批新目录的记忆库计数，原生回放和私人历史均不在可读范围。
        report.update(阶段='记忆复核', 冷启已退出=True)
        home.memory()
        report.update(阶段='定向查询', 原生记忆未变=True)
        c.require(status is not None, 'RPC_4')
    report.update(阶段='完成', 冷启原号可查=True, 原线程状态=status)


def _binary():
    """仅解析 Windows 本机固定程序名。实际启动时由原生适配器逐次核验程序摘要，不接受调用者提供的路径。"""
    executable = shutil.which('codex.exe')
    c.require(executable, 'CLIENT')
    binary = Path(executable)
    c.require(binary.is_absolute() and not binary.as_posix().startswith('//'), 'BINARY_CHANGED')
    resolved = binary.resolve(strict=True)
    c.require(not resolved.as_posix().startswith('//'), 'BINARY_CHANGED')
    return resolved


def main(args):
    """只允许 Windows 的独立冷启开关。成功返回 0，未核实返回 1，参数错误返回 2；输出只含固定事实及短码。"""
    if sys.platform != 'win32' or args != ['--codex-cold']:
        return 2
    report = dict(来源='Codex 原生临时线程本机环回，独立于安装版', 版本=life.CLIENT.version, 阶段='程序核验',
                  首进程已完成=None, 本机环回收件=None, 首次活动查询已匹配=None, 冷启只读尝试=0, 冷启已退出=None,
                  原生记忆未变=None, 冷启原号可查=None, 原线程状态=None, 外部模型请求=0, 补发=False, 原生续接=None)
    try:
        _run(_binary(), report)
    except Exception as error:
        # 失败也不能带出真实路径、原生标识、错误消息、问题或响应。无原号匹配回执一律未知。
        code = error.args[0] if type(error) is ValueError and len(error.args) == 1 else None
        report['未核实'] = code if type(code) is str and code in _KNOWN else 'UNVERIFIED'
    print(json.dumps(report, ensure_ascii=False, allow_nan=False))
    return 1 if '未核实' in report else 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
