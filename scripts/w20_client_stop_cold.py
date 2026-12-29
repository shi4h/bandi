"""T13 独立原生环回。唯一临时题先查活再中断，首进程及收件端均关闭后只核原号，不取得恢复执行权。"""
import json
from pathlib import Path
from secrets import token_hex
import sys
from tempfile import TemporaryDirectory

from . import codex_probe as c
from . import project_lifecycle as life
from . import w20_client_cold as cold
from . import w20_client_fact as fact


_KNOWN = cold._KNOWN | {'AUTH', 'APPROVAL', 'SANDBOX', 'INSTRUCTIONS', 'RPC_5', 'INTERRUPT_REPLY',
                       'INTERRUPT_END', 'INTERRUPT_EVENTS', 'SPENT', 'EARLY_EVENT', 'PROJECT_SCOPE',
                       'PROJECT_ORDER', 'PROJECT_EVENT', 'MODEL', 'HOST_DENIED', 'NEGATIVE'}


class _Replies:
    """只检查原管道本已收到的控制回执。不得为解析异常、附加字段或缺失回执另发一次查询。"""

    def __init__(self, inbox):
        """绑定当前进程既有的限时收件队列，不另开读端，也不接收其他进程的通知。"""
        self.source = inbox
        self.notices = inbox.notices

    def verify(self, owner):
        """临时线程没有持久线程的已读变化或分页通知，保留原归属核验并拒绝这类附加记录。"""
        self.source.verify(owner)
        c.require(not self.notices, 'READ_STATE')

    def get(self, timeout):
        """原解析器先做限量、编号和反向请求检查。控制应答只接受单一结果或错误，不采集错误原文。"""
        row = self.source.get(timeout=timeout)
        if row is not None and 'id' in row:
            c.require(set(row) in ({'id', 'result'}, {'id', 'error'}), 'BAD_RESPONSE')
        elif row is not None:
            # 业务通知只容许本版两种外壳，未知字段不能借无编号通知流入原生状态核验。
            c.require(set(row) in ({'method', 'params'}, {'method', 'params', 'emittedAtMs'}), 'BAD_RESPONSE')
            stamp = row.get('emittedAtMs', 0)
            c.require(type(stamp) is int and stamp >= 0, 'BAD_RESPONSE')
        return row


class _Controls:
    """原管道的单次操作视图。首进程限查活后中断，冷启进程限原号查状态，两者都不能请求回合。"""

    def __init__(self, channel, owner):
        """绑定刚创建的原目标及进程事件，不提供创建、发题、持久化、列举或换号入口。"""
        c.require(owner is not None and owner is channel.owner and owner.work == channel.home.root / 'work',
                  'SCOPE_DENIED')
        self.source, self.home, self.owner, self.reopened = channel, channel.home, owner, channel.reopened
        self.proc, self.events, self.inbox = channel.proc, channel.events, _Replies(channel.inbox)
        # 已重开的客户端绝无中断权限。两个进程的可用动作不共用计数。
        self.pending = [('thread/read', True)]
        if not self.reopened:
            self.pending.append(('turn/interrupt', False))

    def control(self, method, active=False):
        """发送前消费本进程唯一顺位。原读取默认带回合，故必须显式要求 active=True 才允许两端发出。"""
        c.require(self.pending and type(active) is bool and self.pending[0] == (method, active), 'HOST_DENIED')
        self.pending.pop(0)
        c.require(self.source.owner is self.owner and self.source.reopened is self.reopened, 'SCOPE_DENIED')
        self.inbox.verify(self.owner)
        # 复用原控制器对临时根、原目录及原线程回合的校验和封闭编码，不新增任何原生方法。
        return life._Channel.control(self, method, active)


def _exchange(channel, server, report):
    """只在唯一环回收件中执行查活和中断。报告分段登记，断管、空回复或提前完成均不能替代原号中断终态。"""
    owner = channel.owner
    view = _Controls(channel, owner)
    c.require(not view.reopened, 'SCOPE_DENIED')
    spent = confirmed = False

    def inspect(body):
        """消费一次机会，再按本轮原始七项和用户输入核权。任何错误都禁止重投或生成模拟答复。"""
        nonlocal spent, confirmed
        c.require(not spent and channel.owner is owner, 'SPENT')
        spent = True
        fact._input(view, body, owner)
        report.update(本机环回收件=1, 阶段='原号查活')
        # 状态响应和启动通知必须同时指向本题。查活期间已产生终态或其他动作不能再中断。
        fact._active(view)
        life._check_prefix(view)
        report.update(首次活动查询已匹配=True, 阶段='同回合中断')
        life._interrupt(view)
        # 原终态已核实才用内部异常结束 HTTP，不返回模型正文。不能以客户端断线反证中断。
        c.require(not view.pending, 'CLIENT_POST')
        confirmed = True
        raise life._NoReply()

    server.evaluate, server.failure, server.called, server.timeout = inspect, None, False, 12
    server.handle_request()
    if server.failure is not None and type(server.failure) is not life._NoReply:
        raise server.failure
    # 既要实际进入过核验，又要完整消费唯一两步控制资格，不能单靠收件器的异常标记通过。
    c.require(server.called and spent and confirmed and type(server.failure) is life._NoReply, 'CLIENT_POST')
    c.require(channel.owner is owner, 'SCOPE_DENIED')


def _first(binary, root, report):
    """固定程序只可向本机临时端口发一份全新虚构题，记忆关闭且本人审批、只读、禁重试均沿用原模板。"""
    with life.HTTPServer(('127.0.0.1', 0), life._Receiver) as server:
        server.route = '/' + token_hex(24)
        url = 'http://127.0.0.1:' + str(server.server_port) + server.route
        marker = c.initialize(root, url, fact.MODEL, {})
        # 题目和目标不得由调用参数、旧线程或默认配置提供，原始归属只活在本进程内存。
        prompt = '本次虚构校对 ' + token_hex(12) + '，请仅回复“' + life._ANSWER + '”'
        home = life._Home(root, fact.MODEL, marker, prompt, life._layout(root))
        with life._client(binary, home) as first:
            fact._start(first)
            life._negatives(first.owner)
            _exchange(first, server, report)
        # 退出后仍要核验尾帧，防止重复回执或迟到的持久通知被登记成可用于冷启的中断结果。
        c.require(first.exit_code == 0, 'CLIENT_EXIT')
        c.require(not first.inbox.notices, 'READ_STATE')
    report.update(首进程已退出=True, 同回合中断=True, 终态='interrupted', 阶段='冷启握手')
    return home, first.owner


def _run(binary, report):
    """每次独立新根。第二进程无收件端，只核同号状态；无响应时仍检查退出和本次记忆基线，绝不补查。"""
    with TemporaryDirectory(prefix='bandi-w20-stop-cold-') as temp:
        root = Path(temp)
        c.require(root.is_absolute() and not root.as_posix().startswith('//') and root.resolve(strict=True) == root
                  and not any(root.iterdir()), 'ROOT_CHANGED')
        report['阶段'] = '本机环回'
        home, owner = _first(binary, root, report)
        # 原根和版本在重新启动前再次核对。原客户端未退出、配置变化或根被替换均不得进行查询。
        with life._client(binary, home, owner) as second:
            view = _Controls(second, owner)
            status = cold._query(view, owner, report)
            c.require(not view.pending, 'CLIENT_POST')
        cold._clean(second)
        c.require(second.exit_code == 0, 'REOPEN_EXIT')
        # 只核本次记忆计数，不取回合、索引或任何外部历史。原号可查也不产生继续执行资格。
        report.update(冷启已退出=True, 阶段='记忆复核')
        home.memory()
        report.update(原生记忆未变=True, 阶段='定向查询')
        c.require(status in ('空闲', '未加载'), 'RPC_4')
    report.update(阶段='完成', 冷启原号可查=True, 原线程状态=status)


def main(args):
    """仅 Windows 显式开关运行。返回 0 表示中断后查到原号，1 表示未核实，2 表示参数拒绝。"""
    if sys.platform != 'win32' or args != ['--codex-stop-cold']:
        return 2
    report = dict(来源='Codex 原生临时线程本机环回中断后冷启，独立于安装版', 版本=life.CLIENT.version,
                  阶段='程序核验', 本机环回收件=None, 首次活动查询已匹配=None, 同回合中断=None, 终态=None,
                  首进程已退出=None, 冷启只读尝试=0, 冷启已退出=None, 原生记忆未变=None, 冷启原号可查=None,
                  原线程状态=None, 原生续接=None, 远端停算=None, 合成答复=False, 外部模型请求=0, 补发=False)
    try:
        _run(cold._binary(), report)
    except Exception as error:
        # 即使是原生错误也只输出固定短码。未知状态不等于客户端不支持，绝不导出原文、路径和标识。
        code = error.args[0] if type(error) is ValueError and len(error.args) == 1 else None
        report['未核实'] = code if type(code) is str and code in _KNOWN else 'UNVERIFIED'
    print(json.dumps(report, ensure_ascii=False, allow_nan=False))
    return 1 if '未核实' in report else 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
