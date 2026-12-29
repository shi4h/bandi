"""T13 独立生命周期核验。只处理本轮专用 Guest 新建的一题，不接收路径、会话号、正文或历史列表。"""
from contextlib import contextmanager
import json
from pathlib import Path
from secrets import token_hex
import shutil
import sys
from tempfile import TemporaryDirectory
from time import monotonic

from . import project_guest as guest
from .codex_probe import require
from .project_acp import VERSION, Conversation, _profile, _settings, _text, _turn_meter, _update
from .project_agy import _metadata, _response
from .project_agy_host import CHALLENGES
from .project_agy_lifecycle import probe
from .project_agy_pipe import Pipe


_ASCII = 'LOCAL_CONFIG_CHALLENGE REPLY_ONLY_RANDOM_CONFIG_CODE NO_TOOLS NO_HISTORY TEST_ID='


def _question(ascii_only):
    """根据明确的布尔选择生成唯一新题，不允许外部指定文本。机器标记组只改变输入字符，仍要求原私有配置号。"""
    require(type(ascii_only) is bool, 'SCENARIO')
    key = token_hex(10)
    if ascii_only:
        return _ASCII + key
    return CHALLENGES[0] + '本题虚构编号 ' + key + '，不要复述题号。'


def _known(question):
    """只将本轮已发原题预先序列化为固定常量，覆盖文本、内容块和 prompt 数组。这里没有回放入参或解码操作。"""
    content = dict(type='text', text=question)
    expected = {}
    for name, payload in (('stringJson', question), ('contentJson', content), ('promptJson', [content])):
        # 使用正式 ACP 发送端相同的紧凑编码，另备 ASCII 转义形式。只有与原编码确实不同才算额外命中。
        expected[name] = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
        escaped = json.dumps(payload, ensure_ascii=True, separators=(',', ':'))
        expected[name + 'Ascii'] = escaped if escaped != expected[name] else None
    # 去双引号只作用于本机生成的已知字符串，禁止裁切、反转义或解析未知回放以构造新候选。
    wrapped = expected['stringJsonAscii']
    expected['asciiEscaped'] = wrapped[1:-1] if wrapped else None
    return expected


def _agent(frame):
    """每次初始化都单独核对版本和定向读取声明。声明仅允许本次探测，不代表可恢复执行或访问已有历史。"""
    info = _response(frame, 1)
    _metadata(info, 'protocolVersion', dict(agentCapabilities=dict, agentInfo=dict, authMethods=list, _meta=dict))
    require(type(info['protocolVersion']) is int and info['protocolVersion'] == 1, 'PROTOCOL')
    agent = info.get('agentInfo', {})
    require(agent.get('version') == VERSION and type(agent.get('name')) is str and agent['name'], 'VERSION')
    # 不能按 resume、列表或扩展方法猜测支持 load，也不能在未确认支持时先送一道题。
    require(info.get('agentCapabilities', {}).get('loadSession') is True, 'LOAD_NOT_DECLARED')
    return agent


class _Opening:
    """仅包装第一进程的原生会话，以便比对第二进程握手和消息。业务帧仍由正式 Conversation 逐一校验。"""

    def __init__(self, pipe, report):
        """只在内存中保留同一客户端名称和可见消息号，报告里只记投递尝试次数。"""
        self.pipe, self.report, self.name, self.message = pipe, report, None, None
        self.visible, self.session = '', None
        self.next = 1

    def send(self, number, method, params):
        """限定一次握手、建会话、设模式和单题。写前消费资格，短写或断管都不得重发。"""
        order = ('initialize', 'session/new', 'session/set_mode', 'session/prompt')
        require(number == self.next <= len(order) and method == order[number - 1], 'ORDER')
        self.next += 1
        if number == 4:
            self.report['promptAttempts'] += 1
        self.pipe.send(number, method, params)

    def receive(self):
        """原初始化拒绝不支持 load 的客户端。可见消息取第一轮适配器将核对的标识，其余字段不保存。"""
        frame = self.pipe.receive()
        if self.name is None:
            self.name = _agent(frame)['name']
        elif frame.get('id') == 2:
            # 仅从本次新建会话取号。正式适配器仍独立核验此回执及模式，不能由后续更新自报归属。
            self.session = _response(frame, 2).get('sessionId')
        elif frame.get('method') == 'session/update':
            require(self.session, 'SESSION')
            update = _update(frame, self.session)
            if update.get('sessionUpdate') == 'agent_message_chunk':
                # 主动会话会剥离首尾空白。另留经过原严格校验的可见片段，重放时须连空白都匹配。
                self.visible += _text(update)
                require(len(self.visible) <= 512, 'LENGTH')
                self.message = update['messageId']
        return frame


def _shape(event):
    """只描述定向回放信封。输出键、值域固定，未知键仅记存在与否，不转存标识、元信息、内容或原生字段名。"""
    keys = set(event)
    body = event.get('content')
    plain = type(body) is dict and set(body) == {'type', 'text'} and body['type'] == 'text' and type(body['text']) is str
    # 主动通道要求消息号。对重放只区分两种严格信封，任何额外字段包括元信息都须另行核实。
    envelope = 'other'
    if keys == {'sessionUpdate', 'content', 'messageId'}:
        envelope = 'identified'
    elif keys == {'sessionUpdate', 'content'}:
        envelope = 'plain'
    return dict(envelope=envelope, plainText=plain, idPresent='messageId' in event,
                metaPresent='_meta' in event, extraKeys=bool(keys - {'sessionUpdate', 'content', 'messageId', '_meta'}))


class _Round:
    """仅为第二个 ACP 进程保留本次已结束的一题。没有反序列化、会话选择、历史搜索或继续执行入口。"""

    def __init__(self, pipe, home, report, *, ascii_only=False):
        """用原空会话、计划模式和原终态量表核对单题。ascii_only 仅选择标记格式，不变更客户端设置和验收条件。"""
        self.spent, self.home = False, home
        first = _Opening(pipe, report)
        peer = Conversation(first, str(home.work))
        require(pipe.rows.empty(), 'EARLY')
        # 随机题号与独立配置号不同，问题中绝不放入预期回答。验证后才允许关闭首进程和定向重开。
        report['phase'] = 'prompt'
        self.question = _question(ascii_only)
        self.expected = _known(self.question)
        answer = peer.ask(self.question)
        require(answer == home.code and first.visible.strip() == answer and first.message and peer.usage, 'CHALLENGE')
        self.answer = first.visible
        self.name, self.message, self.session = first.name, first.message, peer.session
        self.profile, self.capacity, self.usage = peer.profile, peer.capacity, peer.usage.copy()
        # 不保存用户目录、消息或账号。使用独立缓冲检查重开通知顺序与同一消息的分块。
        self.user, self.reply, self.user_id = '', '', None
        self.notices = set()
        self.options = None
        self.identified = False

    def _whole(self, kind, value):
        """无号回放只能一帧完整还原随机原题或原始答复。无权拼接、忽略额外字段或声称核实了原消息号。"""
        if kind == 'user_message_chunk':
            require(not self.user and not self.reply and value == self.question, 'OTHER_QUESTION')
            self.user = value
            return
        # 不接纳无号思考、不接纳空号。首进程可见原文与本题独有的私有配置号已核实，仍须全文一致。
        require(kind == 'agent_message_chunk' and self.user == self.question, 'MISSING_USER')
        require(not self.reply and value == self.answer, 'OTHER_ANSWER')
        self.reply = value

    def _chunk(self, event, report):
        """按原题、原答顺序核对同会话纯文本，区分定向回放的单帧及正式主动会话的带号分块。"""
        kind = event['sessionUpdate']
        # 首组重开在用户帧报 CHUNK。原主动会话只收带号分块，回放可另行核对无号整帧，不能改动正式准入。
        slot = {'user_message_chunk': 'userFrame', 'agent_message_chunk': 'replyFrame', 'agent_thought_chunk': 'thoughtFrame'}[kind]
        shape = report[slot] = _shape(event)
        # 旧证四项全假时，空串和另一份内容都可能触发。仅记录本题已知形式的相等布尔值，绝不把分类用作接受条件。
        if shape['plainText'] and shape['envelope'] in ('plain', 'identified') and kind != 'agent_thought_chunk':
            raw = event['content']['text']
            shape.update(empty=raw == '', blank=raw.isspace())
            if kind == 'user_message_chunk':
                shape.update({key: raw == known for key, known in self.expected.items()})
        if shape['envelope'] == 'plain':
            require(shape['plainText'], 'TEXT')
            # 无号历史帧可能另含分隔符。只保留预定义相等关系用于定位，不归一化正文或接纳额外内容。
            value = event['content']['text']
            if kind in ('user_message_chunk', 'agent_message_chunk'):
                wanted = self.question if kind == 'user_message_chunk' else self.answer
                shape.update(exact=value == wanted, whitespace=value.strip() == wanted,
                             containsOnce=value.count(wanted) == 1, shortened=bool(value) and wanted.startswith(value))
            self._whole(kind, value)
            return
        # 带号或未知结构一律走原严校验。拒绝缺号片段后续补号，错误的原消息号不能以正文一致放行。
        _text(event)
        value = event['content']['text']
        require(value, 'EMPTY_CHUNK')
        if kind == 'user_message_chunk':
            require(not self.reply and self.user_id in (None, event['messageId']), 'USER_ORDER')
            self.user_id = event['messageId']
            # 先验证前缀再更新本轮缓存，错题的未知片段不保留在实例里。
            require(self.question.startswith(self.user + value), 'OTHER_QUESTION')
            self.user += value
            return
        # 只核对原提问的可见答复，思考内容不作为证据或回答。原消息标识不同不推断可接续。
        require(self.user == self.question, 'MISSING_USER')
        if kind == 'agent_thought_chunk':
            return
        require(event['messageId'] == self.message and self.message != self.user_id, 'OTHER_MESSAGE')
        require(self.answer.startswith(self.reply + value), 'OTHER_ANSWER')
        self.reply += value
        self.identified = True

    def _event(self, row, report):
        """只收这一次定向请求的已知更新。历史回放时的用量若出现，应与原回执一致，不能再次累计。"""
        event = _update(row, self.session)
        kind = event['sessionUpdate']
        report['frames'] += 1
        if kind in ('user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk'):
            report['event'] = kind
            self._chunk(event, report)
            return
        # 元信息只作内容约束，任何未知类型一律拒绝，不能把工具请求、任意标题或方法名写入报告。
        require(kind in ('config_option_update', 'current_mode_update', 'usage_update',
                         'session_info_update', 'available_commands_update'), 'ACTION')
        require(kind not in self.notices, 'REPEATED')
        self.notices.add(kind)
        report['event'] = kind
        if kind == 'usage_update':
            used, size, costs = _turn_meter(event)
            require(used == self.usage['totalTokens'] and size == self.capacity and costs in (None, self.usage), 'METER')
        elif kind == 'current_mode_update':
            require(event == dict(sessionUpdate=kind, currentModeId='plan'), 'MODE')
        elif kind == 'config_option_update':
            require(set(event) == {'sessionUpdate', 'configOptions'}, 'CONFIG')
            self.options = _settings(event['configOptions'])
        elif kind == 'session_info_update':
            # 不记录标题、可用指令文本及其他客户端信息，清单本身不提供操作资格。
            require(set(event) == {'sessionUpdate', 'title'} and type(event['title']) is str, 'TITLE')
        else:
            require(set(event) == {'sessionUpdate', 'availableCommands'} and
                    type(event['availableCommands']) is list, 'COMMANDS')

    def load(self, pipe, report):
        """独占第二进程只可握手和读一次原会话。严格比较模式、模型、原题和定稿，缺回放也不再发 prompt。"""
        require(not self.spent, 'SPENT')
        self.spent = True
        pipe.send(1, 'initialize', dict(protocolVersion=1, clientCapabilities={}))
        agent = _agent(pipe.receive())
        require(agent['name'] == self.name and pipe.rows.empty(), 'CLIENT_CHANGED')
        # 不接受外部传入地址和标识。第二进程只引用第一个进程在该空根内新建的唯一会话。
        self.home.audit()
        report['phase'], report['loadAttempts'] = 'load', 1
        pipe.send(2, 'session/load', dict(sessionId=self.session, cwd=str(self.home.work), mcpServers=[]))
        while True:
            row = pipe.receive()
            if 'id' in row:
                break
            self._event(row, report)
        # 返回原号、无新增动作且模式明确为 plan 才能支持读取结论。不能凭空应答、能力声明或默认值通过。
        report['phase'] = 'comparison'
        result = _response(row, 2)
        # 缺模型、模式或配置时不能从首次握手猜测。仅记录各项结构是否齐备，不留任意返回名。
        report['resultShape'] = dict(mode=type(result.get('modes')) is dict, model=type(result.get('models')) is dict,
                                     config=type(result.get('configOptions')) is list,
                                     extraKeys=bool(set(result) - {'modes', 'models', 'configOptions', '_meta'}))
        _metadata(result, 'modes', dict(models=dict, configOptions=list, _meta=dict))
        require(result['modes']['currentModeId'] == 'plan', 'MODE')
        selected, profile = _profile(agent, result)
        require(self.options in (None, selected) and self.profile == profile, 'PROFILE')
        require(self.user == self.question and self.reply == self.answer, 'MISSING_REPLAY')


def _identity(home):
    """仅核对本轮创建的空根、工作区和临时主目录物理身份。绝不遍历客户端历史或加载缓存。"""
    result = []
    for path in (home.root, home.work, home.root / 'home', home.gemini, home.setting.parent, home.binary):
        stat = path.lstat()
        require(stat.st_ino and path.resolve() == path and not path.is_symlink(), 'CHANGED_ROOT')
        result.append((stat.st_dev, stat.st_ino))
    return tuple(result)


@contextmanager
def _channel(job, home, lease):
    """每次只启动受控空根内的专用 ACP，原作业和管道均干净结束后才允许下一步。"""
    process = guest._spawn(job, home, home.args(), lease)
    pipe = Pipe(process, lease.deadline, lease.check)
    try:
        home.audit()
        yield pipe
    finally:
        closed = pipe.close()
    guest._quiet(job, lease.deadline)
    require(closed, 'UNCLEAN')
    home.audit()
    lease.check()


def _measure(binary, report, *, ascii_only=False):
    """按 ascii_only 选择唯一新题，在同一临时根仅允许一次定向重开，原程序、模式、目录和作业边界均须保持。"""
    deadline = monotonic() + 125
    with TemporaryDirectory(prefix='bandi-w20-agy-') as root, guest.Job() as job:
        home = guest.Guest(Path(root).resolve())
        guest._prepare(job, home, binary, guest._Lease(home.audit, deadline))
        identity = _identity(home)

        def current():
            """每次握手、静默等待和关闭均只能使用相同的临时根；配置和工作区检查沿用原守卫。"""
            require(_identity(home) == identity, 'CHANGED_ROOT')
            home.audit()

        lease = guest._Lease(current, deadline)
        report['phase'] = 'open'
        with _channel(job, home, lease) as pipe:
            origin = _Round(pipe, home, report, ascii_only=ascii_only)
            report['phase'] = 'close'
        # 只有首轮确认终态、无尾帧、作业进程清零，才允许在原根重新启动独立客户端。
        report.update(firstClean=True, usage=origin.usage, phase='reopen')
        guest.verify_binary(binary)
        guest._check(job, home, ['login', '--status'], lease, discard=True)
        with _channel(job, home, lease) as pipe:
            origin.load(pipe, report)
            report['phase'] = 'close_read'
    # 只有两进程完整收尾后才发布原消息号核实结果。无号整帧证明同一会话的内容可读，不证明消息身份或能续跑。
    # 主动提问没有可核对的原用户消息号，只报告原答复号是否确实一致；任一无号整帧均另列为内容读回。
    report.update(status='loaded' if origin.identified and origin.user_id else 'content_only', phase='done',
                  replayMatched=True, originalAnswerIdMatched=origin.identified)


def check(binary, *, enabled=False, ascii_only=False):
    """外层需明确授权并按布尔值选择单组。只记录固定组名、阶段、观察及真实计量，不输出原文或会话标识。"""
    require(enabled is True, 'AUTHORIZATION')
    require(type(ascii_only) is bool, 'SCENARIO')
    report = dict(version=VERSION, challenge='ascii' if ascii_only else 'original',
                  status='unknown', phase='prepare', firstClean=False, promptAttempts=0,
                  loadAttempts=0, replayMatched=False, event='none', frames=0, usage=None,
                  originalAnswerIdMatched=False, continued=False, resent=False)
    start = monotonic()
    try:
        _measure(binary, report, ascii_only=ascii_only)
    except Exception as error:
        # 未观察到定向重开并不证明客户端不支持，不能切换到 list、resume、新会话或原题重发。
        codes = ('PROTOCOL', 'VERSION', 'LOAD_NOT_DECLARED', 'CLIENT_CHANGED', 'UNCLEAN', 'CONFIG_CHANGED',
                 'CHANGED_ROOT', 'MEMORY', 'MODE', 'PROFILE', 'METER', 'CHALLENGE', 'SESSION', 'TEXT', 'CHUNK',
                 'MISSING_REPLAY', 'OTHER_QUESTION', 'OTHER_MESSAGE', 'OTHER_ANSWER', 'MISSING_USER', 'USER_ORDER',
                 'RPC', 'RESULT', 'METADATA', 'INCOMPLETE', 'ACTION', 'IDENTITY', 'DEADLINE', 'REPEATED')
        reason = str(error) if isinstance(error, ValueError) else None
        report['reason'] = reason if reason in codes else 'UNVERIFIED'
    report['elapsedMs'] = round((monotonic() - start) * 1000)
    return report


def main(args):
    """父控制器只能显式选择一个固定探针。两种题面独立运行，不接受自定义正文或目标，失败后不切换组别。"""
    if len(args) != 1 or args[0] not in ('--load', '--load-ascii', '--cancel', '--lost'):
        return 2
    try:
        source = shutil.which('agy.exe')
        require(bool(source), 'BINARY')
        binary = Path(source).resolve(strict=True)
        # 取消及断管仍由原生命周期探针处置。未知保留原观察，不以进程是否退出判断远端状态。
        if args[0] in ('--load', '--load-ascii'):
            result = check(binary, enabled=True, ascii_only=args[0] == '--load-ascii')
        else:
            result = probe(binary, args[0][2:], enabled=True)
    except Exception:
        result = dict(status='unknown', reason='UNVERIFIED')
    print(json.dumps(result, ensure_ascii=False, separators=(',', ':')))
    return 0 if result.get('status') in ('loaded', 'content_only', 'cancelled') or result.get('action') == 'pipe_closed' else 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
