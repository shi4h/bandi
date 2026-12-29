"""冷启查原号的离线反例。只在当例新根使用虚构文件和内存管道，网络、客户端、数据库均被替换。"""
from contextlib import redirect_stdout
from io import StringIO
import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from . import test_project_lifecycle as sample
from . import w20_client_cold as cold
from .w20_client_fact_test import TemporaryClient


class _ColdClient(TemporaryClient):
    """复用本机环回测试的请求、通知与终态，第二进程只能握手和一次不带回合的定向读。"""

    def launch(self, binary, root):
        """创建内存管道代替真实进程。校验首管已退出且监听关闭才允许冷启，任何第三次启动均失败。"""
        if binary != self.binary or len(self.records) >= 2:
            raise AssertionError('客户端替身不符')
        if self.records:
            if self.root != root or not self.closed or not self.endpoint.close.called:
                raise AssertionError('前一轮未退出或临时根变化')
        # 此处不建记忆库，三项基线复核由测试中的独立替身检查调用次数。
        self.root, self.closed = root, False
        self.records.append([])
        self.pipe = sample._Pipe()
        self.process = SimpleNamespace(stdin=Mock(), stdout=self.pipe, wait=lambda timeout: 0)
        self.process.stdin.write.side_effect = self.receive
        self.process.stdin.close.side_effect = self._close
        return self.process

    def _close(self):
        """仅关闭本例内存写端，供第二次启动前验证无原管道遗留和顺序颠倒。"""
        self.closed = True
        self.pipe.close()

    def server(self, address, handler):
        """沿用原内存收件器并标记关停时点，本例不会监听任何实际端口。"""
        server = super().server(address, handler)
        self.endpoint.close = Mock()
        return server

    def receive(self, wire):
        """首进程复用原虚构协议，冷启只接受本题原号，不会为列表、全文读、动作或换题产生合法回复。"""
        row = cold.c.decode_object(wire)
        if row['method'] != 'thread/read':
            if len(self.records) == 2 and row['method'] not in ('initialize', 'initialized'):
                raise AssertionError('冷启调用越权')
            return super().receive(wire)
        # 两次只读各自使用本进程的编号，只取状态。第一轮必须实际读到活动线程。
        self.records[-1].append(row)
        if row != dict(method='thread/read', id=4, params=dict(threadId=self.owner['threadId'], includeTurns=False)):
            raise AssertionError('非本次只读请求')
        response = dict(thread=self.thread(True), readState=None)
        if len(self.records) == 1:
            self.pipe.send(id=4, result=response)
            return
        # 使用固定虚构占位模拟客户端异常，严禁把错误消息和未知返回值带到报告。
        if self.fault == 'rpc':
            self.pipe.send(id=4, error=dict(code=-32001, message='绝不回显'))
            return
        self._change(response)
        self.pipe.send(id=4, result=response)
        if self.fault == 'late':
            self.pipe.send(method='turn/completed', params={})

    def _change(self, response):
        """分别模拟冷启后的目标、权限与结果结构变化，错误值不得借同版程序或同目录通过。"""
        thread = response['thread']
        thread['status']['type'] = 'idle' if self.fault == 'idle' else 'notLoaded'
        bad = {'old': dict(id='绝不回显'), 'folder': dict(cwd='绝不回显'), 'leak': dict(turns=[{}]),
               'retained': dict(ephemeral=False), 'provider': dict(modelProvider='绝不回显'),
               'active': dict(status=dict(type='active')), 'status': dict(status=dict(type='绝不回显'))}
        thread.update(bad.get(self.fault, {}))
        # 即使为已知线程，仍须排除额外历史、阅读记录和非初始化通知。
        if self.fault == 'read_state':
            response['readState'] = {}
        elif self.fault == 'extra':
            response['history'] = []
        elif self.fault == 'absent':
            del response['readState']
        elif self.fault == 'event':
            self.pipe.send(method='thread/started', params={})


def _template(items, _root):
    """只替代合成样本的工具定义摘要，其余原收件校验仍严格核实七项模板的角色与新题。"""
    return [items[1], items[2], items[5], items[6]]


class ColdTests(TestCase):
    """所有成功和失败分支均走原控制器的逐行解码，不读取系统用户目录或已装程序。"""

    def setUp(self):
        """先封闭所有真实入口，再向每个用例安装各自内存替身。即使脚本误回退也只会失败。"""
        self.enterContext(patch.object(cold.shutil, 'which', side_effect=AssertionError('禁止定位程序')))
        self.enterContext(patch.object(cold.c.subprocess, 'Popen', side_effect=AssertionError('禁止启动程序')))
        self.enterContext(patch.object(cold.life.sqlite3, 'connect', side_effect=AssertionError('禁止读库')))
        self.enterContext(patch.object(cold.life, 'HTTPServer', side_effect=AssertionError('禁止监听')))
        # 固定合成模板和系统入口，原生回执仍走正式适配器。
        self.enterContext(patch.object(cold.sys, 'platform', 'win32'))
        self.enterContext(patch.object(cold.fact, 'MODEL', sample.MODEL))
        self.enterContext(patch.object(cold.c, 'context_items', _template))

    def _invoke(self, fault='', *, code=0):
        """每次单独新建目录和客户端替身，核对退出码与输出脱敏，只向用例返回受限结果及内存样本。"""
        client = _ColdClient('completed', fault)
        sink = StringIO()
        with patch.object(cold, '_binary', return_value=client.binary), \
                patch.object(cold.life, 'HTTPServer', client.server), \
                patch.object(cold.c.NativeClient, 'launch', side_effect=client.launch), \
                patch.object(cold.life._Home, 'memory') as counters, redirect_stdout(sink):
            if fault == 'memory':
                counters.side_effect = ValueError('MEMORY_CHANGED')
            result = cold.main(['--codex-cold'])
        # 连错误分支也不能输出动态报文、程序位置、题号、外部线程或回合。
        output = sink.getvalue()
        report = json.loads(output)
        for hidden in ('绝不回显', str(client.binary), str(client.root), *client.owner.values(), cold.life._ANSWER):
            self.assertNotIn(hidden, str(report))
        self.assertEqual(result, code, report)
        self.assertLessEqual(client.requests, 1)
        self.assertFalse(report['补发'])
        self.assertIsNone(report['原生续接'])
        if not code:
            counters.assert_called_once_with()
        return report, client

    def test_closed_before_read(self):
        """已核实的空闲或未加载只代表临时原号可查，两次进程之间不能再开题或提取回合。"""
        for fault, state in [('', '未加载'), ('idle', '空闲')]:
            report, client = self._invoke(fault)
            self.assertEqual((report['冷启原号可查'], report['原线程状态'], report['冷启只读尝试']), (True, state, 1))
            self.assertEqual((client.requests, report['本机环回收件'], report['外部模型请求']), (1, 1, 0))
            self.assertEqual([[item['method'] for item in rows] for rows in client.records], [
                ['initialize', 'initialized', 'thread/start', 'turn/start', 'thread/read'],
                ['initialize', 'initialized', 'thread/read']])
            self.assertIs(client.records[0][2]['params']['ephemeral'], True)
            self.assertEqual(client.records[0][-1], client.records[1][-1])
            self.assertFalse(client.records[1][-1]['params']['includeTurns'])

    def test_unknown(self):
        """无结果回执不得称该版本不支持原生恢复。必须保留首进程事实并完成收尾，不补查原号。"""
        report, client = self._invoke('rpc', code=1)
        self.assertEqual((report['阶段'], report['未核实']), ('定向查询', 'RPC_4'))
        self.assertIsNone(report['冷启原号可查'])
        self.assertTrue(report['首进程已完成'] and report['冷启已退出'] and report['原生记忆未变'])
        self.assertEqual(len(client.records[1]), 3)

    def test_mismatch(self):
        """目标、范围、消息、尾帧或记忆有一项不符都不能输出匹配状态，不能尝试第二次读取。"""
        for fault in ('old', 'folder', 'leak', 'retained', 'provider', 'active', 'status', 'read_state', 'extra',
                      'absent', 'event', 'late', 'memory'):
            with self.subTest(fault=fault):
                report, client = self._invoke(fault, code=1)
                self.assertIsNone(report['冷启原号可查'])
                self.assertIsNone(report['原线程状态'])
                self.assertEqual(len(client.records[1]), 3)

    def test_no_first_receipt(self):
        """第一轮的原生审批、收件或活动状态缺失，不能拿原号继续进入冷启动作。"""
        for fault in ('approval', 'other', 'wrong_post', 'history'):
            report, client = self._invoke(fault, code=1)
            self.assertEqual(len(client.records), 1)
            self.assertEqual(report['冷启只读尝试'], 0)

    def test_entry(self):
        """只允许单个固定开关。禁止指定历史、地址或模型，程序异常必须严格脱敏。"""
        with patch.object(cold, '_binary', side_effect=ValueError('绝不回显')) as locator, redirect_stdout(StringIO()) as sink:
            for args in ([], ['--codex-active'], ['--codex-cold', 'history'], ['--codex-cold'] * 2):
                self.assertEqual(cold.main(args), 2)
            locator.assert_not_called()
            self.assertEqual(cold.main(['--codex-cold']), 1)
        self.assertNotIn('绝不回显', sink.getvalue())
        self.assertEqual(json.loads(sink.getvalue())['未核实'], 'UNVERIFIED')
