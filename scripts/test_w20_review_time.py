"""W20 普通交付独立复核计时的纯内存反例。禁用实际进程、窗口和外送，只核验当例的单次收件。"""
from contextlib import contextmanager
from copy import deepcopy
from json import dumps
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from . import project_agy_host as host
from . import w20_ownership as owner
from . import w20_review_drift_test as base
from . import w20_review_time as timed
from .test_project_acp import sequence
from .test_project_delivery import result


def _terminal():
    """用本例虚构的审批、二版交付和原归属回执构造普通工作区末帧，不接收外部计时。"""
    report = result()
    for stage in ('evidence', 'delivered'):
        report[stage]['宽度'] = 1280
        report[stage]['截图'] = [name.replace('-1440.', '-1280.') for name in report[stage]['截图']]
    report['evidence']['结果']['已完成步骤'] = 1
    # 三次本机尝试与三次复核端调用是不同事实，不能按前者产生计时。
    state = dict(开发在途绑定=True, 开发候选同源=True, 复核正文在途绑定=True, 复核候选同源=True,
                 本机尝试=3, 同库冷启=1, 原任务一致=True, 原尝试一致=True, 原复核回执一致=True, 原交付已验收=True,
                 冷启新增尝试=0, 冷启新增投递=0, 新增窗口=0, 原生续接=None, 原生停止=None)
    return dict(settled='done', review='reviewed', frames=1, bytes=11, report=report,
                owner=dict(归属=state, 截图=['T13-冷启原交付-1280.png']))


class ReviewTimeTests(TestCase):
    """复用单题离线控制器及 ACP 协议，令三次回答的用量和时长不同，以识别交换、求和或丢失。"""

    native = staticmethod(base.DriftTests.native)

    def setUp(self):
        """先装原有进程、网络及客户端替身。复核器仍走原挑战、观察与结算，不改正式客户端。"""
        base.DriftTests.setUp(self)
        self.record = _terminal()
        self.seconds = 10
        self.enterContext(patch.object(host, 'monotonic', side_effect=lambda: self.seconds))
        self.enterContext(patch.object(base, 'sequence', self._sequence))
        # 首帧落在窗口确认前。取三个不对齐的纳秒值，分别验证原生毫秒与外层观察取整方式。
        self.clock = self.enterContext(patch.object(timed, 'monotonic_ns',
                                                   side_effect=[900_001, 432_300_000, 3_000_800_000]))

    def _sequence(self):
        """令每条虚构 ACP 通知和终态的用量独立且一致，防止按同一常量复制三条。"""
        rows = sequence()
        size = 15 + len(self.peers)
        rows[-2]['params']['update']['used'] = size
        rows[-1]['result']['usage'].update(totalTokens=size, inputTokens=size - 5)
        return rows

    @contextmanager
    def _launch(self, binary, current, deadline):
        """用原内存会话复现三次不同耗时，模拟原生关管之后才登记原始报告。"""
        with base.DriftTests._launch(self, binary, current, deadline) as peer:
            yield peer
        self.seconds += len(self.peers)

    def _window(self, row):
        """保持原归属窗口协议，核对首帧操作，其他核权和交接逐条走已有内存控制器。"""
        if 'scenario' in row:
            self.assertEqual(row, dict(scenario='workbench', mode='w20-ownership'))
            self.history.append(deepcopy(row))
            return dict(begin=True, build='a'*64)
        # 正文送达窗口前已记首时，候选转交前已记末时。原模式禁用额外时钟。
        if 'reviewFrame' in row and self.clock.called:
            self.assertEqual(self.clock.call_count, 2)
        if 'opinion' in row and row['opinion']['status'] == 'candidate' and self.clock.called:
            self.assertEqual(self.clock.call_count, 3)
        return base.DriftTests._window(self, row)

    def test_one_batch(self):
        """旧报告仅有三项用量，无法证明原生耗时。新增字段必须取本批真实协议格式且保留原报告。"""
        data = timed.run(self._window, self.config)
        self.assertIn('复核计时', data)
        self.assertEqual(data['交接']['复核用量'], [15, 16, 17])
        self.assertEqual(data['复核计时'], [
            dict(环节='空会话核验1', 毫秒=1000, 实报Token=15, 费用=None),
            dict(环节='空会话核验2', 毫秒=2000, 实报Token=16, 费用=None),
            dict(环节='二版独立复核', 毫秒=3000, 实报Token=17, 费用=None)])
        self.assertEqual((data['首次正文观察毫秒'], data['复核观察总毫秒']), (431, 2999))
        self.assertEqual(self.clock.call_count, 3)
        self.http.assert_called_once()
        self.sent.assert_not_called()
        # 同一窗口和三个独立本机会话只接受一次业务观察，回执与之前各项保持逐字段一致。
        self.assertEqual(sum('reviewFrame' in row for row in self.history), 1)
        self.assertEqual(sum('opinion' in row for row in self.history), 1)
        self.assertEqual([sum(m == 'session/prompt' for _, m, _ in p.pipe.sent) for p in self.peers], [1, 1, 1])
        expected = owner._ownership(self.record, [15, 16, 17], data['开发计量'])
        self.assertEqual({k: v for k, v in data.items() if k not in ('复核计时', '首次正文观察毫秒', '复核观察总毫秒')},
                         expected)
        # 归档只保留三组固定字段，不能将尝试、题号、夹具凭据和原生映射带出内存。
        raw = dumps(data, ensure_ascii=False)
        for token in (self.source['attemptId'], self.config.token, self.developer.batch.cases[0],
                      *self.history[-1]['opinion']['links'].values()):
            self.assertNotIn(token, raw)

    def test_old_mode(self):
        """既有入口仍只有原用量和六个顶层字段，不应采样、延迟转交或产生新的客户端调用。"""
        data = owner.run(self._window, self.config)
        self.clock.assert_not_called()
        self.assertEqual(data, owner._ownership(self.record, [15, 16, 17], data['开发计量']))
        self.assertEqual(len(self.peers), 3)
        self.http.assert_called_once()

    def _failure(self, fault, reason, forwarded):
        """实际走原有预留和挑战，拒绝后不追加计时报告、重发开发或再找第二个复核器。"""
        self.fault = fault
        with self.assertRaisesRegex(ValueError, reason):
            timed.run(self._window, self.config)
        self.http.assert_called_once()
        self.sent.assert_not_called()
        self.assertEqual(sum('opinion' in row for row in self.history), forwarded)
        self.assertLessEqual(len(self.peers), 3)

    def test_auth_missing(self):
        """未登录只有原认证回执，不能计算首次业务正文。"""
        self._failure('缺登录', 'IDENTITY', 1)
        self.assertEqual(self.clock.call_count, 1)
        self.assertEqual(self.history[-1]['opinion']['status'], 'authentication_required')

    def test_revoked(self):
        """预检前撤权不得启动复核服务或时钟。"""
        self._failure('撤权', 'REVOKED', 0)
        self.clock.assert_not_called()
        self.assertFalse(self.peers)

    def test_wrong_attempt(self):
        """首次窗口确认属另一条预留，即使有观察时点也无法签收。"""
        self._failure('异号', 'OBSERVER', 0)
        self.assertEqual(self.clock.call_count, 2)

    def test_meter_mismatch(self):
        """原始终态用量不一致不能凭已观察到正文转交意见。"""
        self._failure('错用量', 'TOTAL', 0)

    def test_interrupted(self):
        """复核本机已经有效返回，原窗口丢失仍不能通过或再次投递。"""
        self._failure('断管', 'CLOSED', 1)
        self.assertEqual(self.clock.call_count, 3)

    def test_reject_external_times(self):
        """仅原内部控制器能取时，窗口回传即使数值相同也不能作计时来源。"""
        self.record['复核观察总毫秒'] = 2999
        self._failure('', 'HANDOFF', 1)

    def test_clock_backwards(self):
        """时钟顺序失效只废弃此次观测，不截断已取得的有效候选转交或借机重做一次。"""
        self.clock.side_effect = [50, 49, 3_000_000_050]
        self._failure('', 'REVIEW_TIMING', 1)

    def test_challenge_modified(self):
        """复核期间首轮时长被改写时，即使三项用量相同也不能计作本批挑战。"""
        record = host.Reviewer._record

        def replace_first(reviewer, stage, peer, then):
            """本机替身只改旧行，模拟挑战与复核之间混用另一份时间记录。"""
            record(reviewer, stage, peer, then)
            if len(reviewer.reports) == 3:
                reviewer.reports[0]['毫秒'] += 1

        with patch.object(host.Reviewer, '_record', replace_first):
            self._failure('', 'REVIEW_METER', 1)


class MeasurementTests(TestCase):
    """只在本例内存验证字段、同源用量和时序边界，不使用已有报告。"""

    def setUp(self):
        """用原记录器生成三行定量夹具，供单个反例污染一处，禁止运行复核器构造与登录。"""
        self.rows = []
        self.clocks = (10, 20, 3_000_000_010)
        self.tokens = [15, 16, 17]
        for index, stage in enumerate(('空会话核验1', '空会话核验2', '二版独立复核')):
            usage = sequence()[-1]['result']['usage']
            usage.update(inputTokens=10 + index, totalTokens=15 + index)
            with patch.object(host, 'monotonic', return_value=index + 1):
                host.Reviewer._record(SimpleNamespace(reports=self.rows), stage, SimpleNamespace(usage=usage), 0)

    def test_bad_reports(self):
        """不允许少一条、重复、错序、越权操作、真假混用、负时长、额外字段和伪造总量。"""
        cases = [self.rows[:2], self.rows + self.rows[:1], list(reversed(self.rows))]
        for key, value in [('毫秒', True), ('毫秒', -1), ('毫秒', 3002), ('原生模式', 'other'), ('费用', 0),
                           ('独立作业结束', 1), ('工具请求', False), ('实报用量', dict(totalTokens=17))]:
            cases.append([*self.rows[:2], {**self.rows[2], key: value}])
        for rows in cases:
            with self.assertRaises(ValueError):
                timed._measurement(rows, self.clocks, self.tokens)

    def test_wrong_tokens_and_order(self):
        """相同总额不能代替原阶段逐项匹配；空时点与早于正文的完成时点也必须拒绝。"""
        for tokens in ([16, 15, 17], [15, 16, 17.0], [15, 16], [15, 16, 18]):
            with self.assertRaises(ValueError):
                timed._measurement(self.rows, self.clocks, tokens)
        for clocks in ((10, None, 3_000_000_010), (True, 20, 3_000_000_010), (10, 3_100_000_000, 3_000_000_010)):
            with self.assertRaises(ValueError):
                timed._measurement(self.rows, clocks, self.tokens)
