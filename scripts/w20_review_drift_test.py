"""R7 复核签收前变更的离线反例。虚构两个进程管道和单题流，不启动程序、不连接外部、不读取配置或业务库。"""
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import replace
from json import dumps
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from . import project_agy_host as host
from . import test_project_live as sample
from . import w20_review_drift as drift
from .project_acp import Conversation
from .test_project_acp import LocalPipe, sequence
from .test_project_agy import packet
from .test_project_trial import LINKS, RESERVED, window


def _terminal():
    """独立构造同批审批、补测、原件变化和冷启回执。只有两个已结算步骤，真实复核尝试仍占用名额。"""
    report = window('allow-command')
    proof = report['evidence']
    proof['宽度'] = 1280
    proof['截图'] = [name.replace('-1440.', '-1280.') for name in proof['截图']]
    proof['结果']['已完成步骤'] = 1
    # 三份原件中只有本次虚构服务约定被用户改动。审批当时的证据与转交前的新状态必须分开。
    images = ['首版退回意见', '新版待补测', '本版补测回执', '复核未签收', '旧依据失效', '冷启仍失效']
    report['delivered'] = dict(宽度=1280, 高度=900, 窗口=1, 布局核对=True, 原任务不变=True, 分工版=1, 写入=1,
                               命令启动=1, 命令正常退出=1, 用户备注保留=True, 服务约定未变=False,
                               用户修改保留=True, 虚构用例单独新增=True,
                               首版=dict(阶段='已退回', 测试项=1, 原回执一致=True, 独立复核=False, 已提交=False),
                               二版=dict(阶段='旧依据失效', 测试项=2, 意见核对=['01'], 复核尝试=1, 复核回执=0,
                                       已提交=False, 已验收=False, 核对意见均失效=True),
                               计量=dict(尝试=3, 额度=3, 已用=2, 预留=1, 占用=1, 模拟事件=0),
                               截图=[f'双仓交付-{label}-1280.png' for label in images])
    changed = dict(开发在途绑定=True, 复核正文在途绑定=True, 原肯定候选同源=True, 首次交付前等长改动=1,
                   正式回包转交=1, 服务结果='unknown', 本机尝试待核实=1, 同库冷启=1, 冷启新增尝试=0, 冷启新增投递=0, 额外窗口=0)
    return dict(frames=1, bytes=11, settled='done', review='unknown', report=report, drift=changed)


class DriftTests(TestCase):
    """走原生单题许可、真实格式的分块和 ACP 通知解析。只把启动器、模型及系统查找替换成本次内存夹具。"""

    native = staticmethod(sample.LiveTests.native)

    def setUp(self):
        """所有外部程序、配置、第三方连接均先禁用。复用已有单题内存客户端及本批新建的空目录。"""
        sample.LiveTests.setUp(self)
        self.enterContext(patch.object(drift.owner, 'which', return_value=self.which.return_value))
        self.enterContext(patch.object(host, 'verify_binary'))
        self.enterContext(patch.object(host, 'launch', self._launch))
        self.enterContext(patch.object(host, 'token_hex', side_effect=['1'*24, '2'*24, '3'*24]))
        # 原预检、原正式发送和原计量均实际运行，底层只向虚构输入接收器交一题，任何漏出的网络请求立即失败。
        self.developer = drift.live._prepare(self.config)
        self.http, self.size = sample.LiveTests.transfer(self, self.developer)
        self.prepare = self.enterContext(patch.object(drift.live, '_prepare', return_value=self.developer))
        self.source, self.record = packet(), _terminal()
        self.history, self.peers, self.fault = [], [], ''

    @contextmanager
    def _launch(self, binary, current, deadline):
        """每个空客户端重新核权，用不同的临时会话和配置号走模式检查、挑战、首帧回调和完整用量核实。"""
        current()
        index = len(self.peers) + 1
        self.assertLessEqual(index, 3)
        if index == 3 and self.fault == '缺登录':
            yield None, host.AUTHENTICATION_REQUIRED
            return
        # 不向挑战题发业务标记。只有第三条唯一复核收件能触发观察者。
        name = 'session' + str(index)
        guest, rows = SimpleNamespace(code='fixture' + str(index)), sequence()
        rows[1]['result']['sessionId'] = name
        for row in rows:
            if row.get('method') == 'session/update':
                row['params']['sessionId'] = name
        text = guest.code if index < 3 else dumps(dict(nonce='3'*24, code=guest.code,
                                                       columns=self.fault != '否定', empty=True))
        rows[9]['params']['update']['content']['text'] = text
        if index == 3 and self.fault == '错用量':
            rows[-1]['result']['usage']['totalTokens'] += 1
        peer = Conversation(LocalPipe(rows), '虚构空目录')
        self.peers.append(peer)
        yield guest, peer
        current()

    def _window(self, row):
        """按同一虚构预留应答，所有回执独立核实顺序。只有原帧一次交给原尝试后才返回冷启结果。"""
        self.history.append(deepcopy(row))
        if 'scenario' in row:
            self.assertEqual(row, dict(scenario='workbench', mode='w20-review-drift'))
            return dict(begin=True, build='a'*64)
        if set(row) == {'case'}:
            return RESERVED.copy()
        # 进度先有实际收件，正式候选才能进入审批，原尝试不允许换成另一组角色或题号。
        if 'case' in row:
            self.assertEqual((row['case'], row['attemptId']), (self.developer.batch.cases[0], RESERVED['reserved']))
            if 'progress' in row:
                return dict(seq=row['progress']['seq'], tracking=True)
            self.assertEqual(row['links'], LINKS)
            if 'answer' in row:
                return dict(manualReview=self.source)
            return dict(permitted=self.fault != '无许可')
        # 业务首帧仅一次，首帧后仍有至少一次原服务的核权，禁止仅按本机观察直接签收或提交。
        attempt = self.source['attemptId']
        if 'check' in row:
            self.assertEqual(row['check'], attempt)
            return dict(eligible=self.fault != '撤权', sequence=row['sequence'])
        if 'reviewFrame' in row:
            self.assertEqual(row['reviewFrame'], attempt)
            return dict(observed='other' if self.fault == '异号' else attempt)
        self.assertEqual(set(row), {'opinion'})
        if self.fault == '断管':
            raise ValueError('CLOSED')
        return self.record

    def test_same_frame(self):
        """核对一笔业务开发、两次配置挑战和一次真实格式复核，六项原生摘要及本机号一律不得进入归档。"""
        data = drift.run(self._window, self.config)
        self.http.assert_called_once()
        self.sent.assert_not_called()
        self.assertEqual(len(self.peers), 3)
        for peer in self.peers:
            self.assertEqual(sum(method == 'session/prompt' for _, method, _ in peer.pipe.sent), 1)
        frames = [i for i, row in enumerate(self.history) if 'reviewFrame' in row]
        position, = frames
        self.assertIn('check', self.history[position + 1])
        self.assertEqual(self.history[position]['links'], self.history[-1]['opinion']['links'])
        self.assertEqual(sum('opinion' in row for row in self.history), 1)
        # 原审批完成一步与独立复核待核实并存，不能因用量确已发生就把候选算作已验收。
        self.assertEqual(data['审批']['结果']['已完成步骤'], 1)
        self.assertEqual(data['变化'], self.record['drift'])
        self.assertEqual(data['交付'], self.record['report']['delivered'])
        self.assertEqual((data['进度次数'], data['进度字节'], data['响应字节']), (1, 11, self.size))
        self.assertEqual((data['开发用量'], data['复核用量']), (20, [15]*3))
        self.assertIsNone(data['开发计量']['费用'])
        self.assertIsNone(data['复核费用'])
        raw = dumps(data, ensure_ascii=False)
        for token in (self.source['attemptId'], self.config.token, self.developer.batch.cases[0],
                      *LINKS.values(), *self.history[position]['links'].values()):
            self.assertNotIn(token, raw)

    def test_no_permission(self):
        """首单许可被拒绝，原生开发和独立复核都无外部接收机会。不得再申请一题。"""
        self.fault = '无许可'
        with self.assertRaisesRegex(ValueError, 'PERMISSION'):
            drift.run(self._window, self.config)
        self.http.assert_not_called()
        self.assertFalse(self.peers)
        self.assertEqual(len(self.history), 3)

    def test_invalid_start(self):
        """白名单只接本批实装首帧和单题额度，多个目标、额外标记或错误构建都不得继续。"""
        send = Mock()
        for limit in [True, 0, 2]:
            with self.assertRaisesRegex(ValueError, 'RELAY_LIMIT'):
                drift.run(send, replace(self.config, limit=limit))
        send.assert_not_called()
        for start in [dict(begin=1, build='a'*64), dict(begin=True, build=''), dict(begin=True, build='a'*64, raw='')]:
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                drift.run(Mock(return_value=start), self.config)
        self.prepare.assert_not_called()

    def _failure(self, fault, count, reason):
        """每个负例用一份单独预留，开发只投一次，符合原生阶段后才允许唯一交接或原号认证结果。"""
        self.fault = fault
        with self.assertRaisesRegex(ValueError, reason):
            drift.run(self._window, self.config)
        self.http.assert_called_once()
        self.assertEqual(sum('opinion' in row for row in self.history), count)
        self.assertLessEqual(len(self.peers), 3)

    def test_auth(self):
        """明确缺登录仅按旧协议告知本次未启动，未启动不能被核作原件变化后拒收候选。"""
        self._failure('缺登录', 1, 'IDENTITY')
        self.assertEqual(self.history[-1]['opinion'], dict(attemptId=self.source['attemptId'], status='authentication_required'))
        self.assertFalse(any('reviewFrame' in row for row in self.history))

    def test_revoked(self):
        """复核开始前撤权，不能利用真实开发的权限启动任何挑战。"""
        self._failure('撤权', 0, 'REVOKED')
        self.assertFalse(self.peers)

    def test_mismatch(self):
        """错号的观察确认不能被原候选或已完成开发覆盖。"""
        self._failure('异号', 0, 'OBSERVER')

    def test_negative(self):
        """否定候选无法证明肯定意见因原件变动而遭拒，不触发本批修改。"""
        self._failure('否定', 0, 'OPINION')

    def test_usage(self):
        """原生业务用量与末帧不一致，不能凭首帧观察签收或费用推算通过。"""
        self._failure('错用量', 0, 'TOTAL')

    def test_lost(self):
        """管道在首次正式交接时断开，不能补发或归为服务已拒绝。"""
        self._failure('断管', 1, 'CLOSED')

    def test_wrong_attempt(self):
        """复核所据的原补测不能借用开发那一次预留号，缺正确绑定时不启动任一挑战。"""
        self.source['input']['test']['attemptId'] = RESERVED['reserved']
        self._failure('串用', 0, 'HANDOFF')
        self.assertFalse(self.peers)

    def test_wrong_time(self):
        """若审批时服务文件便已变化，不能事后声称仅在复核正式转交前变化。"""
        self.record['report']['evidence']['结果']['后端约定未变'] = False
        self._failure('提前变化', 1, 'EFFECT')

    def test_wrong_frame(self):
        """即使帧数和字节各自落在合法范围内，也要与单次真实格式收件的最后一帧完全相符。"""
        self.record['bytes'] = 12
        self._failure('更换帧', 1, 'PROGRESS')


class ProofTests(TestCase):
    """直接篡改纯字典，确保不能串用其他双仓成功回执或把失败原件算作通过。"""

    def test_meter(self):
        """拒绝额外请求、估算金额、伪类型和不一致的用量。已知费用无来源只能保持未知。"""
        row = dict(index=0, status=200, attempts=1, requestBytes=22, responseBytes=41, elapsedMs=1, verified=True)
        data = dict(attempts=1, completed=1, http=[row])
        usage = dict(input_tokens=7, output_tokens=9, total_tokens=16)
        self.assertIsNone(drift._transport(data, usage)['费用'])
        for change in [dict(attempts=True), dict(completed=0), dict(http=[row, row]), dict(http=[dict(row, index=False)]),
                       dict(http=[dict(row, verified=1)]), dict(http=[dict(row, requestBytes=65537)]),
                       dict(http=[dict(row, responseBytes=4194305)]), dict(http=[dict(row, fee=1)])]:
            with self.assertRaises(ValueError):
                drift._transport(dict(data, **change), usage)
        # 不能只核总量。原生流的分项和缓存子计数仍要与原回答一致。
        for change in [dict(input_tokens=True), dict(total_tokens=13), dict(fee=0),
                       dict(output_tokens_details=dict(reasoning_tokens=10))]:
            with self.assertRaisesRegex(ValueError, 'METER'):
                drift._transport(data, dict(usage, **change))

    def test_cold_rejection(self):
        """主回执、冷启回查、原图标签和未决占用逐一核实，提交后拒验和代替实收一律失败。"""
        changes = [('', 'review', 'reviewed'), ('', 'settled', 'stopped'), ('', 'frames', True), ('', 'extra', 1),
                   ('drift', '首次交付前等长改动', True), ('drift', '正式回包转交', 2), ('drift', '同库冷启', 0),
                   ('drift', '冷启新增尝试', 1), ('drift', '冷启新增投递', 1), ('drift', '原肯定候选同源', False),
                   ('report.delivered', '服务约定未变', True), ('report.delivered', '用户修改保留', False),
                   ('report.delivered', '截图', ['其他图.png']), ('report.delivered.二版', '已提交', True),
                   ('report.delivered.二版', '复核回执', 1), ('report.delivered.二版', '核对意见均失效', False),
                   ('report.delivered.计量', '预留', 0), ('report.delivered.计量', '模拟事件', 1)]
        for path, field, value in changes:
            with self.subTest(field=field):
                record = _terminal()
                node = record
                for name in filter(bool, path.split('.')):
                    node = node[name]
                node[field] = value
                # 只向终态检查提供本例原进度和计量，变动驱动回执本身不能刷新对照基线。
                with self.assertRaises(ValueError):
                    drift._proof(record, [15]*3, dict(实报Token=20, 响应字节=41), dict(frames=1, bytes=11))
