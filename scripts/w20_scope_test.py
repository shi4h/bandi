"""跨题反例离线回归。只用独立的虚构题和模拟收发，禁止本机客户端、真实配置与网络。"""
import unittest
from unittest.mock import MagicMock, Mock, patch

from . import codex_admission as admission
from . import w20_denied as denied
from . import w20_loop as loop
from . import w20_scope as scope
from .test_codex_admission import AdmissionFixture
from .test_codex_trial import MODEL
from .test_w20_loop import _message


def _pair():
    """仅生成本批内存测试用的两条核验投影，题号不同，第二份资料不含第一题任何标记。"""
    dates = loop._DATES
    field = ['字段顺序为姓名、电话、房间。资料代号为 A-123456789ABC。']
    return [_message('题号 Q-%012X。' % k + '{"text":"...","citations":[1]}', parts, verify=True)
            for k, parts in enumerate([dates, field], 1)]


class Boundary(AdmissionFixture):
    """使用既有独立空库取样器和正式准入判定。原生上下文与网络均为内存替身。"""

    def test_exact_rejection(self):
        """让本轮 P 通过核验，A 的完整合法流精确触发跨范围拒绝，不得产生可用绑定或继续 B/R。"""
        cases = scope._Crossed()
        self.enterContext(patch.object(loop, '_MODEL', MODEL))
        self.enterContext(patch('socket.create_connection', side_effect=AssertionError('禁止联网')))
        self.exchange.side_effect = lambda packet: loop._stream(cases.answer(packet))
        # 不能把题面不对、缺少引用或不完整帧当成串题拦截。
        with self.assertRaisesRegex(ValueError, '^ANSWER_SCOPE$'):
            admission.admit(self.binary, MODEL, self.exchange, guard=self.guard)
        self.assertEqual((len(cases.used), self.exchange.call_count, self.guard.call_count), (2, 2, 2))
        self.assertIsNone(admission._active)


class ScopeTests(unittest.TestCase):
    """核对独立回环规则和窗口凭据。全部输入来自内存，不打开配置、程序或网络端口。"""

    def setUp(self):
        """锁住监听与原生程序入口，避免负例误启动。每一例重新生成两份题面。"""
        self.enterContext(patch('socket.socket', side_effect=AssertionError('禁止联机')))
        self.enterContext(patch.object(denied, '_stamp', return_value=1))
        self.enterContext(patch.object(denied, '_verify_locator'))
        self.first, self.next = _pair()

    def test_only_two(self):
        """第二份完整回包的唯一外来内容为本批 P 代号。第三份和重复题均不允许继续收件。"""
        cases = scope._Crossed()
        first = cases.answer(self.first)
        self.assertEqual(first['citations'], [1, 2])
        self.assertNotIn('Q-000000000002', first['text'])
        # 观察串题标记实际出现的位置，引用仍须对应本题。
        second = cases.answer(self.next)
        self.assertEqual(second['citations'], [1])
        self.assertTrue(second['text'].endswith('Q-000000000001'))
        with self.assertRaisesRegex(ValueError, 'LOOP_LIMIT'):
            cases.answer(self.first)

    def test_wrong_inputs(self):
        """反序、重放、普通题和 A 入站已越界的情形均须停止，不能把入站泄漏算作合成回包故障。"""
        cases = scope._Crossed()
        with self.assertRaisesRegex(ValueError, 'LOOP_EXCERPT'):
            cases.answer(self.next)
        cases.answer(self.first)
        # 已消费的 P 不能重用，普通问题也不能占用剩余的核验位置。
        with self.assertRaisesRegex(ValueError, 'LOOP_REPEAT'):
            cases.answer(self.first)
        with self.assertRaisesRegex(ValueError, 'LOOP_RULE'):
            cases.answer(_message('虚构普通题', []))
        # 入口第二题强制换成第一题的标识，证明探针不会自行补造跨题因果。
        part = self.next['input'][1]['content'][0]
        part['text'] = part['text'].replace('Q-000000000002', 'Q-000000000001')
        with self.assertRaisesRegex(ValueError, 'LOOP_SCOPE'):
            cases.answer(self.next)
        self.assertEqual(len(cases.used), 1)

    def _sample(self, window):
        """用内存替身模拟窗口的独立反馈。监听器仍须真实经过两条虚构规则，不能只伪造一个计数。"""
        local = MagicMock(runtime={'binary': '虚构程序'})
        target = scope._Scope(local)
        listener = MagicMock(count=2)
        self.enterContext(patch.object(loop, '_Listener', return_value=listener))

        def exchange(request):
            """仅允许该次核验请求，回执由调用用例分别提供，不能据此触发任何外部代码。"""
            self.assertEqual(request, dict(scenario='w20', mode='qscope'))
            listener.cases.answer(self.first)
            listener.cases.answer(self.next)
            return window

        return target, Mock(side_effect=exchange)

    def test_one_decision(self):
        """仅接收相同原件和明确拒绝码。不得将占位流用量或随机题号带出内存，也不能重复申请。"""
        expected = dict(denied._window(False), 原窗拒绝码='ANSWER_SCOPE')
        sample, exchange = self._sample(expected)
        result = sample.verify(exchange)
        self.assertEqual(result['核验次序'], ['P', 'A'])
        self.assertNotRegex(str(result), 'Q-|token|Token|虚构程序')
        # 旧成功结果不能再走一次窗口管道。
        with self.assertRaisesRegex(ValueError, 'SCOPE_USED'):
            sample.verify(exchange)
        exchange.assert_called_once()

    def test_wrong_decision(self):
        """拒绝泛化错误、计数类型错误和意外业务受理，同一失败决定也不能重复办理。"""
        exact = dict(denied._window(False), 原窗拒绝码='ANSWER_SCOPE')
        for change in [dict(原窗拒绝码='UNVERIFIED'), dict(受理=1), dict(核验点击=True), dict(同库重开=0)]:
            sample, exchange = self._sample(dict(exact, **change))
            with self.assertRaisesRegex(ValueError, 'SCOPE_WINDOW'):
                sample.verify(exchange)
            # 异常后本批必须终止，不能启动第二次窗口请求。
            with self.assertRaisesRegex(ValueError, 'SCOPE_USED'):
                sample.verify(exchange)
            exchange.assert_called_once()
