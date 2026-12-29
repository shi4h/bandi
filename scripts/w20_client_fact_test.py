"""T13 独立原生能力探针的纯内存协议反例。所有进程、网络和工作区均为当例替身。"""
from contextlib import contextmanager, redirect_stdout
from io import StringIO
import json
from time import monotonic
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from . import test_project_lifecycle as sample
from . import w20_client_fact as fact
from .project_acp import Conversation
from .test_project_acp import reply, sequence, update
from .test_project_agy_lifecycle import Input, LocalPipe


class TemporaryClient(sample._Fixture):
    """复用正式报文核对和本批内存 HTTP 收件器，只改临时线程的回包及负例，不从磁盘找程序。"""

    def thread(self, active=False):
        """查询只能出现本次空回合列表。在活动响应分别模拟另一线程、夹带历史和持久标识。"""
        row = super().thread(active)
        row['ephemeral'] = self.fault != 'persistent'
        if active and self.fault == 'history':
            row['turns'] = [{'id': '夹带'}]
        if active and self.fault == 'other':
            row['id'] = '其他会话'
        return row

    def exercise(self, mode):
        """使用本例新临时目录和空记忆库。收件、启动、返回及关闭以虚构数据走原七项控制。"""
        def template(items, _):
            """占位工具无实际客户端基线，只替换定义校验，原角色、问题及审批严格复查。"""
            return [items[1], items[2], items[5], items[6]]
        emit = sample._Pipe.send

        def temporary_reply(pipe, **row):
            """只对本批临时线程的查询回执补实测空值。缺失、带阅读记录或夹带其他字段都须被探针拒绝。"""
            if row.get('id') == 4 and self.fault != 'missing_read':
                row['result']['readState'] = {} if self.fault == 'read_data' else None
                if self.fault == 'unexpected':
                    row['result']['history'] = []
            emit(pipe, **row)

        with patch.object(fact.c.NativeClient, 'launch', self.launch), patch.object(fact.life, 'HTTPServer', self.server), \
                patch.object(sample._Pipe, 'send', temporary_reply):
            with patch.object(fact.c, 'context_items', template), patch.object(fact, 'MODEL', sample.MODEL):
                return fact._codex(self.binary, mode)


class Facts(unittest.TestCase):
    def setUp(self):
        """即使调用路径回归也不得定位客户端、打开网络端口或创建真实进程。"""
        self.enterContext(patch.object(fact.shutil, 'which', side_effect=AssertionError('禁止定位客户端')))
        self.enterContext(patch.object(fact.c.subprocess, 'Popen', side_effect=AssertionError('禁止启动进程')))
        self.enterContext(patch.object(fact.life, 'HTTPServer', side_effect=AssertionError('禁止监听')))
        self.enterContext(patch.object(fact.guest, 'launch', side_effect=AssertionError('禁止启动会话')))

    def test_one_action(self):
        """独立触发两个本机组。均须临时空线程、唯一输入，只能各有其一控制请求。"""
        for mode, end, method in [('--codex-active', 'completed', 'thread/read'), ('--codex-stop', 'interrupted', 'turn/interrupt')]:
            client = TemporaryClient(end)
            row = client.exercise(mode)
            self.assertEqual((row['终态'], client.requests, len(client.records)), (end, 1, 1))
            frames = client.records[0]
            self.assertEqual([r['method'] for r in frames],
                             ['initialize', 'initialized', 'thread/start', 'turn/start', method])
            # 停止组不能依靠另一份状态查询；查询组禁止读历史正文和回合列表。
            self.assertIs(frames[2]['params']['ephemeral'], True)
            target = client.owner if method == 'turn/interrupt' else dict(threadId=client.owner['threadId'], includeTurns=False)
            self.assertEqual(frames[-1]['params'], target)
            self.assertIsNone(row['原生续接'])
            self.assertNotIn(client.owner['turnId'], json.dumps(row))
            self.assertEqual(bool(client.reply), mode == '--codex-active')

    def test_denied(self):
        """串号、持久线程、反向审批、错误回执或夹带历史均中止，无降级或重试。"""
        for fault in ['persistent', 'history', 'other', 'approval', 'wrong_post', 'credential', 'reverse', 'wrong_stop',
                      'missing_read', 'read_data', 'unexpected']:
            client = TemporaryClient('interrupted' if fault == 'wrong_stop' else 'completed', fault)
            with self.assertRaises(ValueError, msg=fault):
                client.exercise('--codex-stop' if fault == 'wrong_stop' else '--codex-active')
            self.assertEqual(len(client.records), 1)
            self.assertLessEqual(client.requests, 1)

    def _session(self, frames, count, *, short=False):
        """将一份本例新建的 ACP 管道按指定分段依次释放。除了登录和启动外，使用实际会话与取消编码。"""
        stream = Input()
        stream.pending = sequence()[:7] + frames
        stream.before_control, stream.short = count, short
        self.frames = stream.frames

        @contextmanager
        def launch(binary, current, deadline):
            """开会话后才能送题，结束须验证尾帧。意外输出不会变成可采信的取消回执。"""
            self.assertEqual(binary, '虚构')
            pipe = LocalPipe(stream, min(deadline, monotonic() + .5), current)
            try:
                yield SimpleNamespace(audit=lambda: None), Conversation(pipe, '虚构空目录')
            finally:
                clean = pipe.close()
            fact.c.require(clean, 'UNCLEAN')

        with patch.object(fact.guest, 'launch', launch), patch.object(fact, 'token_hex', return_value='a' * 16):
            return fact._agy('虚构')

    @staticmethod
    def _body(text, identifier='1'):
        """合成仅带同一虚构会话、消息标识和可见文字的原生更新。"""
        return update('agent_message_chunk', messageId=identifier, content=dict(type='text', text=text))

    def test_cancel(self):
        """标题和思考不可触发取消。收到可见随机前缀后，唯一控制帧只能针对当前空会话。"""
        frames = sequence()[7:9] + [self._body('BOAT-'), self._body('A' * 16 + '\n虚构'), reply(4, stopReason='cancelled')]
        result = self._session(frames, 4)
        self.assertTrue(result['收到原请求取消回执'])
        self.assertEqual(self.frames[-1], dict(jsonrpc='2.0', method='session/cancel', params=dict(sessionId='new')))
        self.assertEqual((len(self.frames), result['提问尝试']), (5, 1))
        self.assertIsNone(result['远端停算'])
        self.assertNotIn('BOAT-', json.dumps(result))

    def test_natural(self):
        """自然结束先于目标正文、已在队列或与取消交叉到达，都不能声称已取消。"""
        text = self._body('BOAT-' + 'A' * 16 + '\n已完成')
        for rows, sent in [(sequence()[7:9], False), ([text], False), ([text], True)]:
            result = self._session(rows + [reply(4, stopReason='end_turn')], len(rows) if sent else len(rows) + 1)
            self.assertFalse(result['收到原请求取消回执'])
            self.assertEqual(result['原会话已请求取消'], sent)
            self.assertEqual(result['终态'], 'end_turn')

    def test_reject(self):
        """错题、串消息、工具请求或错回包不能补一份新题确认，短写也只能保留未知。"""
        valid = self._body('BOAT-' + 'A' * 16 + '\n')
        different = self._body('BOAT-')
        different['params']['sessionId'] = '错误'
        end = reply(4, stopReason='cancelled')
        for frames, n in [([self._body('错题')], 1), ([different], 1), ([self._body('B'), self._body('O', '2')], 2),
                          ([update('tool_call')], 1), ([valid, reply(3, stopReason='cancelled')], 1), ([valid, end, end], 1)]:
            with self.assertRaises(ValueError):
                self._session(frames, n)
            self.assertLessEqual(len(self.frames), 5)
        with self.assertRaisesRegex(ValueError, 'SHORT_WRITE'):
            self._session([valid, end], 1, short=True)

    def test_closed(self):
        """仅单项显式触发，禁止从命令行指定目标。失败不带出路径、编号或原文。"""
        for flags in [[], ['--resume'], ['--agy-stop', '外来编号'], ['--codex-stop', '--codex-active']]:
            self.assertEqual(fact.main(flags), 2)
        out = StringIO()
        with patch.object(fact.sys, 'platform', 'win32'), redirect_stdout(out):
            self.assertEqual(fact.main(['--agy-stop']), 1)
        failure = json.loads(out.getvalue())
        self.assertEqual(failure['未核实'], 'UNVERIFIED')
        self.assertNotIn('禁止定位客户端', out.getvalue())
        self.assertIsNone(failure['外部模型请求'])
