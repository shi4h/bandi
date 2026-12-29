"""T13 个人版离线反例。进程和收件器仅用内存替身，隔离根只存本例虚构文件，不启用客户端或数据库。"""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from . import w20_client_stop_cold_test as base
from . import w20_personal_thread as probe


class _Personal(base._Client):
    """复用七项虚构请求和两进程内存管道。仅换个人版握手，并为首轮 RPC 错误设置独立反例。"""

    def receive(self, wire):
        """只响应原有协议。分别替换两次握手版本、目录或额外字段，不让错配进入业务校验。"""
        row = probe.c.decode_object(wire)
        if row['method'] == 'thread/read' and self.fault == 'active_rpc':
            self.records[-1].append(row)
            return self.pipe.send(id=4, error=dict(message='绝不回显'))
        # 原双进程替身已严格限制可用方法，只有程序握手需要按个人版独立构造。
        if row['method'] != 'initialize':
            return super().receive(wire)
        self.records[-1].append(row)
        wrong = self.fault == ('first_version' if len(self.records) == 1 else 'second_version')
        version = probe.life.CLIENT.version if wrong else '0.180.0'
        # 不以外部目录或项目预发布版替代本次个人客户端。额外字段也必须被拒绝。
        folder = str(self.root / 'codex') if self.fault != 'home' else '绝不回显'
        result = dict(userAgent='bandi_local_check/' + version, codexHome=folder)
        extra = dict(raw='绝不回显') if self.fault == 'handshake' else {}
        return self.pipe.send(id=1, result=result, **extra)


class PersonalThreadTests(TestCase):
    """仅用内存应答核验本次真实探针的权限、顺序、失败收尾和输出形状。"""

    def setUp(self):
        """提前禁止系统定位、进程、监听、读库和项目持久启动；每例另设本机协议替身。"""
        base.StopColdTests.setUp(self)
        self.enterContext(patch.object(probe, 'question_binary', side_effect=AssertionError('禁止定位程序')))
        self.enterContext(patch.object(probe.life._Channel, 'start', side_effect=AssertionError('禁止持久启动')))
        self.enterContext(patch.object(probe.life, '_client', side_effect=AssertionError('禁止借用项目程序')))

    def _invoke(self, fault='', code=1):
        """本例只允许个人摘要对应对象两次启动。返回脱敏记录及内存请求供逐帧核对，任何错误不得输出原值。"""
        client = _Personal('interrupted', fault)

        def launch(profile, binary, root):
            """独立校验实际调用的版本对象和本例的匿名配置，避免仅用返回版本冒充程序归属。"""
            self.assertIs(profile, probe.c.QUESTION_CLIENT)
            self.assertEqual((profile.version, profile.digest), ('0.180.0', probe.c.BINARY))
            config = (root / 'codex/config.toml').read_text(encoding='utf-8')
            for value in ('http://127.0.0.1:18000/', 'persistence = "none"', 'request_max_retries = 0',
                          'stream_max_retries = 0', 'use_memories = false', 'generate_memories = false',
                          'external_agent_memory_import = false', 'requires_openai_auth = false'):
                self.assertIn(value, config)
            return client.launch(binary, root)

        with patch.object(probe, 'question_binary', return_value=client.binary), \
                patch.object(probe.life, 'HTTPServer', client.server), \
                patch.object(probe.c.NativeClient, 'launch', launch), \
                patch.object(probe.life._Home, 'memory') as memory, redirect_stdout(StringIO()) as sink:
            if fault == 'memory':
                memory.side_effect = ValueError('MEMORY_CHANGED')
            result = probe.main(['--personal-stop-cold'])
        # 不能通过异常、模拟回复、重复请求或输出题目、路径、原号来换取成功。
        record = json.loads(sink.getvalue())
        self.assertEqual(result, code, record)
        self.assertLessEqual(client.requests, 1)
        self.assertFalse(getattr(client, 'reply', None))
        self.assertFalse(client.root.exists())
        for hidden in ('绝不回显', str(client.binary), str(client.root), *client.owner.values(), probe.life._ANSWER):
            self.assertNotIn(hidden, str(record))
        # 冷启失败只有 RPC_4 经过记忆复核后才允许保留首进程事实。
        self.assertEqual(probe.validate(record), code == 0 or fault == 'rpc')
        if probe.validate(record):
            memory.assert_called_once_with()
        else:
            self.assertEqual(set(record), {'未核实'})
        return record, client.records

    def test_closed_sequence(self):
        """两次读状态不得包含回合。只在首次同一线程和回合请求中断，另一次运行不能携带前题。"""
        questions = set()
        for fault, status in (('', '未加载'), ('idle', '空闲'), ('rpc', None)):
            record, (first, second) = self._invoke(fault, 1 if status is None else 0)
            self.assertEqual(record['原线程状态'], status)
            self.assertIs(record['冷启原号可查'], True if status else None)
            self.assertEqual(record.get('未核实'), 'RPC_4' if not status else None)
            # 只能顺序执行一题、查活、主动中断和原号冷启只读。
            self.assertEqual([r['method'] for r in first], ['initialize', 'initialized', 'thread/start',
                                                           'turn/start', 'thread/read', 'turn/interrupt'])
            self.assertEqual([r['method'] for r in second], ['initialize', 'initialized', 'thread/read'])
            self.assertEqual(first[4], second[2])
            self.assertIs(first[4]['params']['includeTurns'], False)
            # 原生只读、审批和临时性必须同时成立，不以用户同意环回题替代原生审批。
            thread, turn = first[2]['params'], first[3]['params']
            self.assertIs(thread['ephemeral'], True)
            self.assertEqual(thread['sandbox'], 'read-only')
            self.assertEqual(turn['sandboxPolicy'], dict(type='readOnly', networkAccess=False))
            for item in (thread, turn):
                self.assertEqual((item['approvalPolicy'], item['approvalsReviewer']), ('on-request', 'user'))
            self.assertEqual(turn['threadId'], first[4]['params']['threadId'])
            self.assertEqual(turn['threadId'], first[5]['params']['threadId'])
            questions.add(turn['input'][0]['text'])
        self.assertEqual(len(questions), 3)

    def test_first_rejections(self):
        """查活、归属、模板与中断回执分别破坏，禁止二次启动。首次 RPC_4 不得被当作冷启观察。"""
        before = ('first_version', 'home', 'handshake', 'approval', 'persistent', 'credential', 'wrong_post',
                  'extra_input', 'tools', 'history', 'other', 'extra_rpc', 'active_rpc', 'early', 'reverse')
        after = ('wrong_stop', 'content', 'completed', 'stop_extra', 'no_end', 'double', 'config', 'raw_event')
        for fault in before + after:
            with self.subTest(fault=fault):
                record, (first,) = self._invoke(fault)
                self.assertEqual(first[-1]['method'] == 'turn/interrupt', fault in after)
                if fault == 'active_rpc':
                    self.assertEqual(record, {'未核实': 'RPC_4'})

    def test_reopen_rejections(self):
        """冷启程序版本、归属、回合、持久标志、状态、尾帧、记忆逐项失配，均须失败且没有补查。"""
        for fault in ('second_version', 'old', 'folder', 'leak', 'retained', 'provider', 'active', 'status',
                      'read_state', 'extra', 'absent', 'event', 'late', 'memory'):
            with self.subTest(fault=fault):
                _, (_, second) = self._invoke(fault)
                self.assertEqual(len(second), 1 if fault == 'second_version' else 3)

    def test_no_external_scope(self):
        """拒绝外部原号、项目开关和跨批归属，且在程序定位或启动前失败。"""
        with patch.object(probe, 'question_binary') as locate:
            for args in ([], ['--codex-stop-cold'], ['--personal-stop-cold', '虚构旧号']):
                self.assertEqual(probe.main(args), 2)
            locate.assert_not_called()
        # 即使用户拥有另一个工作区，也不能让本批客户端据此发起定向查询。
        home = SimpleNamespace(root=Path('本批'))
        owner = probe.life._Target(Path('另一批/work'), '虚构线程', '虚构回合')
        with self.assertRaisesRegex(ValueError, 'SCOPE_DENIED'), probe._client(None, home, owner):
            self.fail('禁止跨批查询')

    def test_strict_record(self):
        """严格复算固定字段和类型。不得把冷启未知改称不支持、将本机结果提升为远端确认或输出业务数据。"""
        original, _ = self._invoke('rpc')
        for key, value in dict(版本=probe.life.CLIENT.version, 外部模型请求=False, 同回合中断=1, 补发=0,
                               终态='completed', 冷启原号可查=False, 原生续接=True, 远端停算=True,
                               原号='绝不回显', 冷启只读尝试=2, 原线程状态='空闲', 未核实='CLIENT').items():
            self.assertFalse(probe.validate({**original, key: value}))
        # 未知异常和不合格报告均不能进入输出，尤其禁止输出异常原值。
        with patch.object(probe, '_run', side_effect=ValueError('绝不回显')), redirect_stdout(StringIO()) as sink:
            self.assertEqual(probe.main(['--personal-stop-cold']), 1)
        self.assertEqual(json.loads(sink.getvalue()), {'未核实': 'UNVERIFIED'})
        for key in original:
            self.assertFalse(probe.validate({k: v for k, v in original.items() if k != key}))
