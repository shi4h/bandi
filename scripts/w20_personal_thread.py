"""T13 个人问答版的一题本机核验。只核原号查活、中断和冷启状态，不授予安装版恢复执行资格。"""
from contextlib import contextmanager
import json
from pathlib import Path
from secrets import token_hex
import sys
from tempfile import TemporaryDirectory

from . import codex_probe as c
from . import project_lifecycle as life
from . import w20_client_cold as cold
from . import w20_client_fact as fact
from . import w20_client_stop_cold as stop
from .codex_selected import question_binary


_VERSION = '0.180.0'
_KNOWN = stop._KNOWN | {'PROJECT_ITEM', 'PROJECT_TIME', 'EVENT_SCOPE', 'NOT_STARTED', 'INPUT_EVENTS',
                        'TURN_POLICY', 'TURN_SCOPE', 'HOST_DENIED', 'EVIDENCE'}


def _handshake(channel):
    """用本轮管道核实个人客户端版本和临时目录。两次握手分别核对，绝不按客户端返回的路径访问文件。"""
    info = dict(name='bandi_local_check', version='1.0.0')
    c.send(channel.proc, dict(id=1, method='initialize',
                              params=dict(clientInfo=info, capabilities=dict(experimentalApi=True))))
    init = c.receive(channel.inbox, 1, channel.events)
    # 项目预发布版即使同主版本也不适用于个人问答，更不能凭程序所在位置沿用项目查停结论。
    c.require(c.QUESTION_CLIENT.matches(init['userAgent'])
              and init['codexHome'] == str(channel.home.root / 'codex'), 'VERSION')
    cold._clean(channel)
    c.send(channel.proc, dict(method='initialized'))


@contextmanager
def _client(binary, home, owner=None):
    """仅用个人固定摘要启动本批隔离进程。首次只开一个临时回合，有原归属时只握手，退出后核查尾帧。"""
    c.require(type(c.QUESTION_CLIENT) is c.NativeClient and c.QUESTION_CLIENT.version == _VERSION
              and c.QUESTION_CLIENT.digest == c.BINARY, 'CLIENT')
    c.require(owner is None or owner.work == home.root / 'work', 'SCOPE_DENIED')
    home.check()
    # 仅复用限时管道与进程收尾。旧的项目启动方法会建立持久线程，故不调用其 initialize 或 start。
    channel = life._Channel(c.QUESTION_CLIENT.launch(binary, home.root), home, owner)
    inbox = channel.inbox
    try:
        channel.inbox = stop._Replies(inbox)
        _handshake(channel)
        # 两版均以七项模板核验输入。沿用同一原生只读、本人审批、ephemeral=True 和空工作区约束。
        if owner is None:
            fact._start(channel)
            life._negatives(channel.owner)
        channel.inbox.verify(channel.owner)
        # 后续只经 _Controls 消费单次资格，该入口自行封装同一份收件队列。
        channel.inbox = inbox
        yield channel
    finally:
        code = channel.close()
    # 只有进程正常结束且没有迟到回执、持久线程通知或隔离根变化，才允许进入下一阶段。
    c.require(code == 0, 'REOPEN_EXIT' if owner is not None else 'CLIENT_EXIT')
    c._finished_pipe(channel.reader, inbox)
    c.require(not inbox.notices, 'READ_STATE')
    home.check()


def _first(binary, root, report):
    """只在本次新根构造一个随机题及独立回环地址。原回合明确中断且收件端已关闭才交还内存归属。"""
    with life.HTTPServer(('127.0.0.1', 0), life._Receiver) as server:
        server.route = '/' + token_hex(24)
        url = 'http://127.0.0.1:' + str(server.server_port) + server.route
        marker = c.initialize(root, url, fact.MODEL, {})
        # 固定测试标识与题目都不取自真实配置。临时提供方无凭据、零重试、禁历史和记忆。
        prompt = '本次虚构校对 ' + token_hex(12) + '，请仅回复“' + life._ANSWER + '”'
        home = life._Home(root, fact.MODEL, marker, prompt, life._layout(root))
        with _client(binary, home) as first:
            # 原七项收件校验、查活、同号中断及空终态缺一不可。不给模型答复，也不把断管算成停止。
            stop._exchange(first, server, report)
    return home, first.owner


def _record(status):
    """只生成固定字段与有限状态。冷启原查询收到错误时保留首进程事实，不推断不支持或可继续执行。"""
    c.require(status in (None, '空闲', '未加载'), 'READ_STATUS')
    result = dict(来源='个人问答 Codex 临时线程本机环回，独立于安装版', 版本=_VERSION,
                  本机环回收件=1, 首次活动查询已匹配=True, 同回合中断=True, 终态='interrupted', 首进程已退出=True,
                  冷启只读尝试=1, 冷启已退出=True, 原生记忆未变=True, 冷启原号可查=True if status else None,
                  原线程状态=status, 原生续接=None, 远端停算=None, 合成答复=False, 外部模型请求=0, 补发=False)
    # 查询没有结果也必须已结束第二个进程并核对记忆，其他失败只允许在入口输出短码。
    if status is None:
        result['未核实'] = 'RPC_4'
    return result


def validate(record):
    """逐键核对完整观察的类型与值，返回布尔值。冷启 RPC_4 是合规的未知记录，单独的失败码不合格。"""
    if type(record) is not dict or any(type(key) is not str for key in record):
        return False
    for status in (None, '空闲', '未加载'):
        expected = _record(status)
        # 严禁将 0/1 与真假互换，也不允许沿用项目来源、加入原号、回执原文或虚报原生恢复。
        if record.keys() == expected.keys() and all(type(record[k]) is type(v) and record[k] == v
                                                    for k, v in expected.items()):
            return True
    return False


def _run():
    """每次新建唯一物理空根。第二进程只对本次首进程返回的原号查一次状态，无传入旧号或其他模型入口。"""
    binary = question_binary()
    c.require(binary.is_absolute() and not binary.as_posix().startswith('//'), 'CLIENT')
    with TemporaryDirectory(prefix='bandi-w20-personal-') as temp:
        root = Path(temp)
        c.require(root.is_absolute() and not root.as_posix().startswith('//') and root.resolve(strict=True) == root
                  and not any(root.iterdir()), 'ROOT_CHANGED')
        # 原控制器分段记录实际收件和查活，冷启前只认这次签发的归属，根或程序变化都不能继续。
        report = {}
        home, owner = _first(binary, root, report)
        c.require(type(owner) is life._Target and home.root == root and report.get('本机环回收件') == 1
                  and report.get('首次活动查询已匹配') is True, 'SCOPE_DENIED')
        with _client(binary, home, owner) as second:
            # 第二次没有收件端，不发题不读回合。仅原号的一次 RPC_4 可保留为未核实，禁止补查。
            view = stop._Controls(second, owner)
            status = cold._query(view, owner, report)
            c.require(not view.pending and report.get('冷启只读尝试') == 1, 'CLIENT_POST')
        cold._clean(second)
        # 仅在这次新建的隔离根核对三个记忆计数，不查线程列表、正文或任何用户库。
        home.memory()
    return _record(status)


def main(args):
    """只接受显式 Windows 开关。返回 0 表示冷启读到状态，1 表示未核实，2 表示拒绝入口且不定位程序。"""
    if sys.platform != 'win32' or args != ['--personal-stop-cold']:
        return 2
    try:
        record = _run()
        c.require(validate(record), 'EVIDENCE')
    except Exception as error:
        # 动态异常可能包含路径、题目、版本应答或原生号，一概不传递给外层。
        code = error.args[0] if type(error) is ValueError and len(error.args) == 1 else None
        record = {'未核实': code if type(code) is str and code in _KNOWN else 'UNVERIFIED'}
    print(json.dumps(record, ensure_ascii=False, allow_nan=False))
    return 1 if '未核实' in record else 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
