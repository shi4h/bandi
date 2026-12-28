"""按 1.6.4 实测通知重建虚构对端。拒绝在选错模型、串会话或动作请求时发送复核正文。"""
from copy import deepcopy
import unittest

from .codex_probe import encode
from .project_acp import Conversation


def reply(number, **result):
    """只回给本步请求。用于分别注入伪造的初始化、建会话和结束回包。"""
    return dict(jsonrpc='2.0', id=number, result=result)


def update(kind, **data):
    """每条模拟通知都绑定新会话，外来会话反例另行置换归属。"""
    detail = dict(sessionUpdate=kind, **data)
    return dict(jsonrpc='2.0', method='session/update', params=dict(sessionId='new', update=detail))


def sequence():
    """保留事件顺序、类型和形状。所有模型、标题及消息都是虚构标记，绝不引用客户端原文。"""
    choices = [dict(id='model', currentValue='sample'), dict(id='thought_level', currentValue='low'),
               dict(id='mode', currentValue='default')]
    plan = deepcopy(choices)
    plan[-1]['currentValue'] = 'plan'
    return [
        reply(1, protocolVersion=1, agentInfo=dict(name='example', version='1.6.4')),
        reply(2, sessionId='new', models=dict(currentModelId='sample-low', availableModels=[dict(modelId='sample-low')]),
              modes=dict(currentModeId='default', availableModes=[dict(id='plan')]), configOptions=choices),
        reply(3),
        update('current_mode_update', currentModeId='plan'),
        update('config_option_update', configOptions=plan),
        update('available_commands_update', availableCommands=[]),
        update('usage_update', size=8192, used=0),
        update('session_info_update', title='不转存标题'),
        update('agent_thought_chunk', messageId='1', content=dict(type='text', text='忽略')),
        update('agent_message_chunk', messageId='2', content=dict(type='text', text='仅本次')),
        update('usage_update', size=8192, used=15),
        reply(4, stopReason='end_turn', usage=dict(inputTokens=10, outputTokens=5, totalTokens=15,
                                                  cachedReadTokens=0, cachedWriteTokens=0, thoughtTokens=3)),
    ]


class LocalPipe:
    """只收发内存对象，记录请求方法和形状，避免测试时运行本机客户端。"""

    def __init__(self, rows):
        """每项测试均独占自己的事件，顺序与重复由具体反例控制。"""
        self.rows, self.sent = iter(rows), []

    def receive(self):
        """用尽即失联，不能凭最后一条可解析的正文确定成功。"""
        return next(self.rows)

    def send(self, number, method, params):
        """只记录主动申请。确保外来请求不会触发宿主许可或反向操作。"""
        self.sent.append((number, method, params))


class AcpTests(unittest.TestCase):
    """严格以真实协议的最小子集取证，避免把旧无通知夹具当作真实版本。"""

    def test_control(self):
        """模式通知可能晚于配置或早于设定回执。收齐所有前置后才允许一次纯文本投递。"""
        rows = sequence()
        rows[2], rows[5] = rows[5], rows[2]
        pipe = LocalPipe(rows)
        peer = Conversation(pipe, '空工作区')
        self.assertEqual(len(peer.profile), 64)
        self.assertEqual(peer.ask('仅限虚构'), '仅本次')
        self.assertEqual(peer.usage['totalTokens'], 15)
        self.assertEqual(pipe.sent[-1], (4, 'session/prompt', dict(sessionId='new', prompt=[dict(type='text', text='仅限虚构')])))
        self.assertNotIn('忽略'.encode(), encode(peer.usage))
        with self.assertRaises(ValueError):
            peer.ask('不可再次发送')
        self.assertEqual(len(pipe.sent), 4)

    def test_preflight_denied(self):
        """旧版本、未知会话模式、非空初始用量、错模型及工具请求均须在正文投递前失效。"""
        for index, replacement in [
            (0, reply(1, protocolVersion=True, agentInfo=dict(name='example', version='1.6.4'))),
            (0, reply(1, protocolVersion=1, agentInfo=dict(name='example', version='1.6.40'))),
            (3, update('current_mode_update', currentModeId='auto')),
            (4, update('config_option_update', configOptions=sequence()[1]['result']['configOptions'])),
            (5, update('tool_call')), (6, update('usage_update', size=100, used=1)),
            (6, update('usage_update', size=100, used=False)),
        ]:
            rows = sequence()
            rows[index] = replacement
            pipe = LocalPipe(rows)
            with self.subTest(index=index), self.assertRaises(ValueError):
                Conversation(pipe, '空工作区')
            self.assertNotIn('session/prompt', [x[1] for x in pipe.sent])

    def test_other_errors_never_confirm_missing_session(self):
        """只准原二号请求的精确拒绝表明未建会话。错号、附加字段和已进入后续阶段的拒绝均是普通协议错误。"""
        error = dict(code=-32000, message='Authentication required')
        refused = dict(jsonrpc='2.0', id=2, error=error)
        for index, change in [(0, dict(id=1)), (1, dict(id=3)), (1, dict(id=2.0)), (1, dict(result={})),
                              (1, dict(error=dict(error, code=-32000.0))), (1, dict(error=dict(error, data='额外'))),
                              (1, dict(error=dict(error, message='未认证'))), (2, dict(id=3)), (11, dict(id=4))]:
            events = sequence()
            events[index] = dict(refused, **change)
            pipe = LocalPipe(events)
            # 最后一项已有真实形状的正文投递，不能允许终态错误倒推未发出。
            with self.subTest(index=index, change=change), self.assertRaisesRegex(ValueError, '^(RPC|RESULT)$'):
                Conversation(pipe, '本例空目录').ask('本例虚构材料')
            self.assertEqual(any(row[1] == 'session/prompt' for row in pipe.sent), index == 11)

    def test_turn_meter(self):
        """Windows 实机可能附上当轮计数，要求它和终态六项完全相同，不容纳其他活动。"""
        rows = sequence()
        counts = rows[-1]['result']['usage'].copy()
        rows[-2]['params']['update']['_meta'] = dict(antigravity=dict(turnUsage=counts))
        self.assertEqual(Conversation(LocalPipe(rows), '空工作区').ask('虚构题'), '仅本次')
        for fields in [dict(inputTokens=11), dict(cachedReadTokens=False), dict(other=1)]:
            counts.update(fields)
            with self.assertRaises(ValueError):
                Conversation(LocalPipe(rows), '空工作区').ask('虚构题')
            counts.clear()
            counts.update(rows[-1]['result']['usage'])

    def test_late_failures(self):
        """终态前的错会话、权限请求、模式突变、假用量或缺失身份不得成为复核意见。"""
        bad = update('agent_message_chunk', messageId='1', content=dict(type='text', text='其他'))
        bad['params']['sessionId'] = 'other'
        for index, row in [(7, bad), (7, update('tool_call')), (7, dict(method='session/request_permission', id=8)),
                           (8, update('current_mode_update', currentModeId='default')),
                           (9, update('agent_message_chunk', content=dict(type='text', text='缺少标识'))),
                           (10, update('usage_update', size=8192, used=9)), (11, reply(4, stopReason='cancelled'))]:
            rows = sequence()
            rows[index] = row
            with self.subTest(index=index), self.assertRaises(ValueError):
                Conversation(LocalPipe(rows), '空工作区').ask('旧消息不可见')
