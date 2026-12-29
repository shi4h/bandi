"""仅支持独立进程下的 Antigravity 1.6.4。对齐实际回执，绝不把命令清单当作工具授权。"""
from hashlib import sha256
import re

from .codex_probe import encode, require
from .project_agy import _authentication_required, _metadata, _response


VERSION = '1.6.4'
COUNTERS = {'inputTokens', 'outputTokens', 'totalTokens', 'cachedReadTokens', 'cachedWriteTokens', 'thoughtTokens'}


def _settings(options):
    """提取实际会话的模型、推理档和模式。只在进程内作一致性比较，缺项与重复项都不猜默认值。"""
    require(type(options) is list and len(options) == 3, 'OPTIONS')
    result = {row['id']: row['currentValue'] for row in options}
    require(set(result) == {'mode', 'model', 'thought_level'}, 'OPTIONS')
    require(all(type(v) is str and 0 < len(v) <= 160 for v in result.values()), 'OPTIONS')
    return result


def _profile(info, opened):
    """核实当前选择可用且存在只读计划模式。摘要只用于同批次比较，不能把可选列表当作实际生效。"""
    modes, models = opened['modes'], opened['models']
    selected = _settings(opened['configOptions'])
    require(selected['mode'] == modes['currentModeId'] and selected['mode'] in ('default', 'plan'), 'MODE')
    require(sum(m['id'] == 'plan' for m in modes['availableModes']) == 1, 'MODE')
    # 只接受本次唯一的已选模型，不主动切换。客户端用组合模型号表示模型和推理档，分别固定三者。
    name = models['currentModelId']
    require(type(name) is str and 0 < len(name) <= 256, 'MODEL')
    require(sum(m['modelId'] == name for m in models['availableModels']) == 1, 'MODEL')
    selected['mode'] = 'plan'
    return selected, sha256(encode([info['name'], VERSION, name, selected['model'], selected['thought_level']])).hexdigest()


def _update(row, session):
    """逐条核对实际通知所属会话。反向读文件、工具和原生权限请求均不得进入答复通道。"""
    require(set(row) == {'jsonrpc', 'method', 'params'} and row['jsonrpc'] == '2.0', 'NOTIFICATION')
    params = row['params']
    require(row['method'] == 'session/update' and set(params) == {'sessionId', 'update'}, 'UPDATE')
    require(params['sessionId'] == session and type(params['update']) is dict, 'SESSION')
    return params['update']


def _counter(update):
    """用量通知只认非负整数，不以布尔真值抵算。首次必须为空，末次再与真实终态比对。"""
    require(set(update) == {'sessionUpdate', 'size', 'used'}, 'METER')
    used, size = update['used'], update['size']
    require(type(size) is int and type(used) is int and 0 <= used <= size and size > 0, 'METER')
    return used, size


def _text(update):
    """仅接受带本次消息号的纯文本。思考通知只验证形状，原文不拼入答复或证据。"""
    require(set(update) == {'sessionUpdate', 'messageId', 'content'}, 'CHUNK')
    require(type(update['messageId']) is str and 0 < len(update['messageId']) <= 160, 'MESSAGE')
    data = update['content']
    require(set(data) == {'type', 'text'} and data['type'] == 'text' and type(data['text']) is str, 'TEXT')
    return data['text'] if update['sessionUpdate'] == 'agent_message_chunk' else ''


def _usage(result, used):
    """验证本轮结束与实际报告的输入、输出总数。思考量属于输出，不计作另一次请求。"""
    require(set(result) == {'stopReason', 'usage'} and result['stopReason'] == 'end_turn', 'STOP')
    values = result['usage']
    require(set(values) == COUNTERS and all(type(v) is int and v >= 0 for v in values.values()), 'USAGE')
    # 首个空会话无历史，实际终态必须与这次使用量一致，禁止用缺少终态的增量估算费用。
    require(values['inputTokens'] > 0 and values['outputTokens'] > 0, 'USAGE')
    require(values['inputTokens'] + values['outputTokens'] == values['totalTokens'] == used, 'TOTAL')
    require(values['thoughtTokens'] <= values['outputTokens'], 'THOUGHT')
    return values.copy()


def _turn_meter(notice):
    """1.6.4 的部分末帧附带当次用量。旧实现误拒这类正常结束，只解开已知层级并要求与终态完全一致。"""
    used, capacity = _counter({k: v for k, v in notice.items() if k != '_meta'})
    if '_meta' not in notice:
        return used, capacity, None
    meta = notice['_meta']
    require(set(meta) == {'antigravity'} and set(meta['antigravity']) == {'turnUsage'}, 'METER')
    # 部分客户端在通知与结束回执各报一次同一用量，不能重复累加或接受相互矛盾的两份报告。
    values = meta['antigravity']['turnUsage']
    return used, capacity, _usage(dict(stopReason='end_turn', usage=values), used)


class SessionRefused(ValueError):
    """只表示原 session/new 明确拒绝建会话。仍须由宿主核验闭管、进程与许可，不能单凭异常释放额度。"""

    def __init__(self, pipe):
        """用当前管道对象确认异常的来源，防止核权回调或另一会话的同类异常被当成本轮未启动。"""
        super().__init__('AUTHENTICATION_REQUIRED')
        self.source = pipe


class Conversation:
    """只处理一条建会话、选模式、投递、终态链。没有认证写入、枚举历史、文件或终端端点。"""

    def __init__(self, pipe, cwd):
        """为本次空工作区请求全新 ACP 会话。初始化和模式失败均须在模型收到任何材料前退出。"""
        self.pipe, self.usage, self.sent = pipe, None, False
        pipe.send(1, 'initialize', dict(protocolVersion=1, clientCapabilities={}))
        info = _response(pipe.receive(), 1)
        _metadata(info, 'protocolVersion', dict(agentCapabilities=dict, agentInfo=dict, authMethods=list, _meta=dict))
        # 对手可声明历史、认证或工具能力。只核实新进程的协议与版本，绝不根据声明补发授权。
        require(type(info['protocolVersion']) is int and info['protocolVersion'] == 1, 'PROTOCOL')
        agent = info['agentInfo']
        require(agent.get('version') == VERSION and type(agent.get('name')) is str and agent['name'], 'VERSION')
        pipe.send(2, 'session/new', dict(cwd=cwd, mcpServers=[]))
        # 通用结果解析会把明确未认证误归为断管。只在尚未取得会话、无法发送正文的这一步识别原号拒绝。
        row = pipe.receive()
        if _authentication_required(row):
            raise SessionRefused(pipe)
        opened = _response(row, 2)
        # 仅接收新会话号，拒绝重连旧任务或对方申请登录。来源绑定另在本机检查。
        _metadata(opened, 'sessionId', dict(modes=dict, models=dict, configOptions=list, _meta=dict))
        self.session = opened['sessionId']
        require(re.fullmatch(r'[A-Za-z0-9_-]{1,128}', self.session), 'SESSION')
        expected, self.profile = _profile(agent, opened)
        self.capacity = self._plan(expected)

    def _plan(self, expected):
        """设置计划模式并等到两种生效凭据、空会话用量、命令清单与请求应答齐备。不同顺序可以接受。"""
        self.pipe.send(3, 'session/set_mode', dict(sessionId=self.session, modeId='plan'))
        pending = {'ack', 'current_mode_update', 'config_option_update', 'available_commands_update', 'usage_update'}
        capacity = 0
        while pending:
            row = self.pipe.receive()
            # 当前版本的建会话通知可能在设定回执之后才到。旧实现假定下一帧必为正文，会错拒真实会话。
            if 'id' in row:
                require('ack' in pending and _response(row, 3) == {}, 'SET_MODE')
                pending.remove('ack')
                continue
            notice = _update(row, self.session)
            kind = notice['sessionUpdate']
            require(kind != 'ack' and kind in pending, 'UNEXPECTED')
            pending.remove(kind)
            # 两种通知必须对同一模式达成一致，任何模型变化都需重新做独立准入。
            if kind == 'current_mode_update':
                require(notice == dict(sessionUpdate=kind, currentModeId='plan'), 'MODE')
            elif kind == 'config_option_update':
                require(set(notice) == {'sessionUpdate', 'configOptions'} and _settings(notice['configOptions']) == expected, 'CONFIG')
            elif kind == 'usage_update':
                used, capacity = _counter(notice)
                require(used == 0, 'NOT_EMPTY')
            else:
                # 清单是展示元数据。既不读取命令内容，也没有运行命令的分支。
                require(set(notice) == {'sessionUpdate', 'availableCommands'} and type(notice['availableCommands']) is list, 'COMMANDS')
        return capacity

    def ask(self, text, *, observed=None):
        """单次发送 text 并回收本次唯一正文与用量。可选 observed 只在原业务首个有效正文片段后触发，不交出内容。"""
        require(observed is None or callable(observed), 'OBSERVER')
        require(not self.sent and type(text) is str and 0 < len(text.encode()) <= 1500, 'SPENT')
        self.sent = True
        self.pipe.send(4, 'session/prompt', dict(sessionId=self.session, prompt=[dict(type='text', text=text)]))
        answer, message, used, titled, counters = '', None, 0, False, None
        while True:
            row = self.pipe.receive()
            if 'id' in row:
                self.usage = _usage(_response(row, 4), used)
                require(counters is None or counters == self.usage, 'METER')
                require(answer.strip(), 'MISSING')
                return answer.strip()
            # 只允许明确核对过的纯文本与用量通知。忽略标题内容，拒绝在答复中切换模式或插入工具。
            notice = _update(row, self.session)
            kind = notice['sessionUpdate']
            if kind == 'usage_update':
                count, capacity, reported = _turn_meter(notice)
                require(count >= used and capacity == self.capacity and counters is None, 'METER')
                counters = reported
                used = count
            elif kind == 'session_info_update':
                require(not titled and set(notice) == {'sessionUpdate', 'title'} and type(notice['title']) is str, 'TITLE')
                titled = True
            else:
                # 思考和正文可有不同标识，只有同一份可见答复才能拼接，拒绝额外结论或超长输出。
                require(kind in ('agent_message_chunk', 'agent_thought_chunk'), 'ACTION')
                part = _text(notice)
                if kind == 'agent_message_chunk':
                    require(message in (None, notice['messageId']), 'MESSAGE')
                    message = notice['messageId']
                    answer += part
                    require(len(answer) <= 512, 'LENGTH')
                    # 仅标题、思考和空白都不能证明收到了本次答复。先消费通知，再同步观察，失败沿用不可重发约束。
                    if observed is not None and part.strip():
                        notify, observed = observed, None
                        require(notify() is True, 'OBSERVER')
