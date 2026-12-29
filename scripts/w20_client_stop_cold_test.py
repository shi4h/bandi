"""T13 查活中断再冷启的离线反例。只用本次临时空根和内存管道，进程、收件端及记忆库全部封闭。"""
from contextlib import redirect_stdout
from dataclasses import replace
from io import StringIO
import json
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from . import w20_client_cold_test as base
from . import w20_client_stop_cold as probe


class _Client(base._ColdClient):
    """复用原七项请求与双进程收尾约束，在本例内精确替换一帧协议响应或一次临时根状态。"""

    def post(self):
        """修改本题一个原始字段，确保工具、附加凭据、其他虚构查询均不能获得中断许可。"""
        if self.fault == 'extra_input':
            self.body['previous_response_id'] = '绝不回显'
        if self.fault == 'tools':
            self.body['tools'] = [dict(type='绝不回显')]
        super().post()

    def _close(self):
        """首进程关管前的迟到终态和隔离配置变化都必须使后续重开失效。"""
        if len(self.records) == 1:
            if self.fault == 'double':
                self.pipe.send(method='turn/completed', params={})
            if self.fault == 'config':
                (self.root / 'codex/config.toml').write_text('虚构变化', encoding='utf-8')
        super()._close()

    def receive(self, wire):
        """原始请求仍走内存客户端；只在指定控制应答插入反例，不访问文件或实际管道。"""
        action = probe.c.decode_object(wire)['method']
        if action not in ('thread/read', 'turn/interrupt'):
            return super().receive(wire)
        original = self.pipe.send

        def emit(**row):
            """一次只变动本例的一个响应，拒绝用同号空回复、断管、错误终态或额外字段代替核验。"""
            if row.get('id') == 4 and self.fault == 'extra_rpc':
                row['raw'] = '绝不回显'
            if row.get('id') == 4 and self.fault == 'early':
                original(method='turn/completed', params=self.end)
            if row.get('method') == 'turn/completed':
                if self.fault == 'raw_event':
                    row['raw'] = '绝不回显'
                if self.fault == 'no_end':
                    return
                # 只有明确中断且无内容的原回合可写入中断事实。
                if self.fault == 'completed':
                    row['params']['turn']['status'] = 'completed'
                if self.fault == 'content':
                    row['params']['turn']['items'] = [{}]
            # 同时覆盖只有终态没有正确应答、只有空应答随后断管的两种不完整中断。
            if row.get('id') == 5 and self.fault == 'stop_extra':
                row['result'] = dict(raw='绝不回显')
            original(**row)
            if row.get('id') == 5 and self.fault == 'no_end':
                self.pipe.close()

        with patch.object(self.pipe, 'send', emit):
            return super().receive(wire)


class StopColdTests(TestCase):
    """沿用先前禁真实定位、启动、监听、读库的封闭测试环境，所有动作均可按本例管道逐一检查。"""

    def setUp(self):
        """复用完成后冷启测试的离线保护和七项虚构模板，不执行任何真实程序或读取用户配置。"""
        base.ColdTests.setUp(self)

    def _invoke(self, fault='', code=1):
        """跑一个独立内存客户端，核对固定输出、单次收件、无合成答复及无重发；失败不回显原文。"""
        client = _Client('interrupted', fault)
        with patch.object(probe.cold, '_binary', return_value=client.binary), \
                patch.object(probe.life, 'HTTPServer', client.server), \
                patch.object(probe.c.NativeClient, 'launch', side_effect=client.launch), \
                patch.object(probe.life._Home, 'memory') as memory, redirect_stdout(StringIO()) as sink:
            if fault == 'memory':
                memory.side_effect = ValueError('MEMORY_CHANGED')
            result = probe.main(['--codex-stop-cold'])
        report = json.loads(sink.getvalue())
        for hidden in ('绝不回显', str(client.binary), str(client.root), *client.owner.values(), probe.life._ANSWER):
            self.assertNotIn(hidden, str(report))
        # 入口只输出结论，不渲染原回执；两个进程共用一次原始收件且不会返回任何本机模型回答。
        self.assertEqual(result, code, report)
        self.assertLessEqual(client.requests, 1)
        self.assertFalse(getattr(client, 'reply', None))
        self.assertEqual((report['外部模型请求'], report['合成答复'], report['补发']), (0, False, False))
        self.assertIsNone(report['原生续接'])
        self.assertIsNone(report['远端停算'])
        if report['原生记忆未变']:
            memory.assert_called_once_with()
        return report, client.records

    def test_only_the_same_turn(self):
        """两个进程读同一个原号且均不带回合；唯一中断只取本轮在途目标，不复用另一批次。"""
        for fault, state in (('', '未加载'), ('idle', '空闲')):
            report, (first, second) = self._invoke(fault, 0)
            self.assertEqual([r['method'] for r in first], ['initialize', 'initialized', 'thread/start', 'turn/start',
                                                           'thread/read', 'turn/interrupt'])
            self.assertEqual([r['method'] for r in second], ['initialize', 'initialized', 'thread/read'])
            self.assertIs(first[2]['params']['ephemeral'], True)
            self.assertIs(first[4]['params']['includeTurns'], False)
            self.assertEqual(first[4], second[2])
            self.assertEqual(first[4]['params']['threadId'], first[5]['params']['threadId'])
            # 即使中断与重开均有确切回执，也只确认原号可查询，永远不提供恢复执行权。
            self.assertEqual((report['本机环回收件'], report['冷启只读尝试'], report['原线程状态']), (1, 1, state))
            self.assertEqual(report['终态'], 'interrupted')
            for key in ('首次活动查询已匹配', '同回合中断', '首进程已退出', '冷启已退出', '原生记忆未变', '冷启原号可查'):
                self.assertIs(report[key], True)

    def test_rejected_before_stop(self):
        """授权、模板、临时性、归属及活动核验任一缺失，禁止中断或重开。"""
        for fault in ('credential', 'tools', 'approval', 'persistent', 'wrong_post', 'extra_input', 'extra_rpc',
                      'history', 'other', 'early', 'reverse'):
            with self.subTest(fault=fault):
                report, (first,) = self._invoke(fault)
                self.assertNotIn('turn/interrupt', [r['method'] for r in first])
                self.assertIsNone(report['同回合中断'])
                self.assertEqual(report['冷启只读尝试'], 0)

    def test_unconfirmed_stop(self):
        """即使先查到了活动状态，错终态、断管或额外字段都不能认定中断成功。"""
        for fault in ('wrong_stop', 'completed', 'content', 'no_end', 'double', 'config', 'stop_extra', 'raw_event'):
            with self.subTest(fault=fault):
                report, (first,) = self._invoke(fault)
                self.assertEqual(first[-1]['method'], 'turn/interrupt')
                self.assertIs(report['首次活动查询已匹配'], True)
                self.assertIsNone(report['同回合中断'])
                self.assertEqual(report['冷启只读尝试'], 0)

    def test_no_retry(self):
        """原进程事实仍可保留；重开时串号、带回合、格式不符或记忆改变均不得给出查询成功结论。"""
        for fault in ('rpc', 'old', 'folder', 'leak', 'retained', 'provider', 'active', 'status', 'read_state',
                      'extra', 'absent', 'event', 'late', 'memory'):
            with self.subTest(fault=fault):
                report, (_, second) = self._invoke(fault)
                self.assertIs(report['同回合中断'], True)
                self.assertEqual(len(second), 3)
                self.assertIsNone(report['冷启原号可查'])
                self.assertIsNone(report['原线程状态'])
                if fault == 'rpc':
                    self.assertEqual(report['未核实'], 'RPC_4')
                    self.assertTrue(report['冷启已退出'] and report['原生记忆未变'])

    def test_no_other_methods(self):
        """冷启原号也不能触发全文读、其他命令、隐式默认读取、重试或从外部选择目标。"""
        home = SimpleNamespace(root=Path.cwd())
        owner = probe.life._Target(home.root / 'work', '虚构线程', '虚构回合')
        channel = SimpleNamespace(owner=owner, home=home, proc=None, inbox=SimpleNamespace(notices=[]),
                                  events=[], reopened=True)
        with self.assertRaisesRegex(ValueError, 'SCOPE_DENIED'):
            probe._Controls(channel, replace(owner))
        view = probe._Controls(channel, owner)
        for action in [('thread/read',), ('thread/read', 1), ('thread/list',), ('thread/resume',), ('turn/interrupt',)]:
            with self.assertRaisesRegex(ValueError, 'HOST_DENIED'):
                view.control(*action)
        # 核验失败后哪怕切回原目标也不能复用该次机会。替换对象即便字段相同仍属新来源。
        channel.owner = replace(owner)
        with self.assertRaisesRegex(ValueError, 'SCOPE_DENIED'):
            view.control('thread/read', True)
        channel.owner = owner
        with self.assertRaisesRegex(ValueError, 'HOST_DENIED'):
            view.control('thread/read', True)

    def test_abort_cannot_impersonate_end(self):
        """即使中断处理意外抛出环回收尾标记，缺少核实终态也不能继续。"""
        real = probe.life._interrupt

        def broken(channel):
            """模拟已收帧但中断核验未正常返回的情形，专门检查收件端不能单凭异常类型确认。"""
            real(channel)
            raise probe.life._NoReply()

        with patch.object(probe.life, '_interrupt', broken):
            report, (first,) = self._invoke()
        self.assertEqual(first[-1]['method'], 'turn/interrupt')
        self.assertIsNone(report['同回合中断'])
        self.assertEqual(report['未核实'], 'CLIENT_POST')

    def test_no_parameters(self):
        """程序入口拒绝任何路径、目标和其他开关；失败仅输出预设短码。"""
        with patch.object(probe.cold, '_binary', side_effect=ValueError('绝不回显')) as locator, \
                redirect_stdout(StringIO()) as sink:
            for args in ([], ['--codex-cold'], ['--codex-stop-cold', '绝不回显'], ['--codex-stop-cold'] * 2):
                self.assertEqual(probe.main(args), 2)
            locator.assert_not_called()
            self.assertEqual(probe.main(['--codex-stop-cold']), 1)
        self.assertNotIn('绝不回显', sink.getvalue())
        self.assertEqual(json.loads(sink.getvalue())['未核实'], 'UNVERIFIED')
