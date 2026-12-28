"""全新 SQLite 取样库联测个人问答控制器，原生进程和外部响应均为内存替身，不读配置或访问网络。"""
from pathlib import Path
import re
import unittest
from unittest.mock import Mock, patch

from . import codex_admission as admission
from . import codex_probe as c
from .test_codex_stream import wire
from .test_codex_trial import CHECKS, MODEL, native, response


class AdmissionFixture(unittest.TestCase):
    """仅替代原生传输及静态模板，供控制器和管道测试共用独立输入、模拟回执与清理规则。"""

    def setUp(self):
        """测试间不共用许可，取样器由独立临时目录的 Electron Node 进程执行，禁止实际启动原生引擎。"""
        self.enterContext(patch.object(admission, '_active', None))
        self.enterContext(patch.object(c, '_isolated_process', side_effect=AssertionError('禁止启动客户端')))
        self.probe = self.enterContext(patch.object(c, 'probe', side_effect=self.local))
        self.enterContext(patch.object(c, 'context_items', side_effect=lambda items, root:
                                       [items[i] for i in (1, 2, 5, 6)]))
        # 后续普通题仅复用真实取样器刚刚选择的业务规则，模拟传输端不能指定另一份。
        self.binary = Path('虚构程序')
        self.exchange = Mock(side_effect=self.reply)
        self.guard = Mock(return_value=True)
        self.inject = 0

    def local(self, binary, model, prompt, inspect, memory=None):
        """模拟独立七项请求，仅阳性组和指定的撤销反例携带预置标记，回执来自实际重建流。"""
        self.assertEqual((binary, model), (self.binary, MODEL))
        body = native(prompt)
        marker = (memory or {}).get('marker') or 'PRESET_123456789ABC'
        # 阴性对照和第四题实发必须独立检查相同已撤销标记，不得仅凭阳性组命中放行。
        if (memory or {}).get('positive') or self.probe.call_count == self.inject:
            body['input'][1]['content'][0]['text'] += marker
        stream = inspect(body, Path('模拟目录' + str(self.probe.call_count)), marker)
        end = c.decode_object(stream.splitlines()[-2].removeprefix(b'data: '))
        return end['response']['output'][0]['content'][0]['text']

    def reply(self, packet):
        """从投递的两条消息生成对应的模拟回执，不读取预置答案、路径、标记、历史或实际配置。"""
        self.assertEqual(set(packet), {'model', 'stream', 'store', 'input'})
        developer, user = packet['input']
        self.assertEqual([developer['role'], user['role']], ['developer', 'user'])
        data = c.decode_object(user['content'][0]['text'])
        self.assertEqual(set(data), {'question', 'excerpts'})
        # 任何包含邻段、撤销正文或目录的投影都应在此前阻断。
        self.assertNotRegex(str(packet), 'SKIP-|REVOKED-|模拟目录|PRESET_')
        refs = [part['number'] for part in data['excerpts']]
        if self.exchange.call_count <= 4:
            self.rule = developer['content'][0]['text']
            text = re.match(r'题号 Q-[A-F0-9]+', data['question'])[0] + '。'
            text += ''.join(part['text'] for part in data['excerpts'])
            if len(refs) == 2:
                text += '日期不一致，待确认。'
        else:
            # 自由题未在问题中要求 JSON，宿主须在开发者消息加入固定的输出格式。
            self.assertEqual(developer['content'][0]['text'], self.rule + admission.FORMAT)
            text = '普通回答'
        answer = c.encode(dict(text=text, citations=refs)).decode()
        return wire(response(answer, 'resp_' + str(self.exchange.call_count)))


class AdmissionTests(AdmissionFixture):
    """执行同批四题、撤销受理、回查与完整流，核对任一项失败都不开放后续业务发送。"""

    def ready(self):
        """每次从未使用的取样库开始，要求四题、两次撤销核验和脱敏检查信息完全一致。"""
        result = admission.admit(self.binary, MODEL, self.exchange)
        self.assertEqual(result['checks'], CHECKS)
        self.assertNotIn(MODEL, str(result))
        self.assertEqual(self.exchange.call_count, 4)
        # 预检三组和阳性组、PAB、撤销新线程、R 实发共九份原生输入。
        self.assertEqual(self.probe.call_count, 9)
        markers = [call.args[-1]['marker'] for call in self.probe.call_args_list[-2:]]
        self.assertEqual(markers[0], markers[1])
        self.assertTrue(markers[0].startswith('REVOKED-'))
        return dict(rule=self.rule, question='还剩几颗虚构星星？', excerpts=[])

    def test_two_confirmed_questions(self):
        """同配置可逐次独立受理纯文本和一段资料，均须经最后一次本人决定，来源不沿用上题。"""
        prompt = self.ready()
        for count in (0, 1):
            result = admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
            self.assertEqual(result, dict(text='普通回答', citations=[1] if count else []))
            prompt['excerpts'].append(dict(number=1, text='三颗虚构星星。'))
        self.assertEqual(self.guard.call_count, 2)
        self.assertEqual(self.exchange.call_count, 6)

    def test_revocation_required_twice(self):
        """预置摘要的阴性对照和撤销题实际出站任一夹带已撤销标记，均拒绝第四题和后续发送。"""
        for attempt in (8, 9):
            self.probe.reset_mock()
            self.exchange.reset_mock()
            self.inject = attempt
            with self.assertRaisesRegex(ValueError, 'UNSELECTED'):
                admission.admit(self.binary, MODEL, self.exchange)
            self.assertEqual(self.exchange.call_count, 3)
            self.assertIsNone(admission._active)

    def test_revoked_after_native_start(self):
        """原生进程启动后权限收紧，布尔以外的真值无效，之后恢复守卫也不得自动补发。"""
        prompt = self.ready()
        self.guard.return_value = 1
        with self.assertRaisesRegex(ValueError, 'REVOKED'):
            admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
        self.guard.return_value = True
        with self.assertRaisesRegex(ValueError, 'NOT_ADMITTED'):
            admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
        self.assertEqual(self.exchange.call_count, 4)

    def test_exchange_replaced(self):
        """同名模型下更换交换函数即视为更换收件方，旧批与新回调均不能继续发题。"""
        prompt = self.ready()
        other = Mock()
        for exchange in (other, self.exchange):
            with self.assertRaisesRegex(ValueError, 'NOT_ADMITTED'):
                admission.ask(self.binary, MODEL, prompt, exchange, self.guard)
        other.assert_not_called()
        self.assertEqual(self.exchange.call_count, 4)

    def test_failed_recheck_revokes_previous_batch(self):
        """新批次缺少预置摘要反例时，旧实测包即使仍在有效期也不能开放发送或触发额外模型调用。"""
        prompt = self.ready()
        with patch.object(c, 'preflight', return_value={'memoryBlocked': False}):
            with self.assertRaisesRegex(ValueError, 'PREFLIGHT'):
                admission.admit(self.binary, MODEL, self.exchange)
        with self.assertRaisesRegex(ValueError, 'NOT_ADMITTED'):
            admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
        self.guard.assert_not_called()
        self.assertEqual(self.exchange.call_count, 4)

    def test_replay_from_admission(self):
        """新问题收到个人对照题的响应号，即使正文和引用均合法，也须视作失联并阻断后续调用。"""
        prompt = self.ready()
        answer = c.encode(dict(text='同一响应号', citations=[])).decode()
        self.exchange.side_effect = lambda packet: wire(response(answer, 'resp_1'))
        with self.assertRaisesRegex(ValueError, 'RESPONSE_REUSE'):
            admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
        self.assertIsNone(admission._active)
        self.assertEqual(self.exchange.call_count, 5)

    def test_expired_during_guard(self):
        """核对决定时跨越有效期，原生输入即使已经完整也不得交给外部收件人。"""
        prompt = self.ready()
        deadline = admission._active.deadline
        with patch.object(admission.time, 'monotonic', side_effect=[deadline - 1, deadline]):
            with self.assertRaisesRegex(ValueError, 'EXPIRED'):
                admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
        self.guard.assert_called_once()
        self.assertEqual(self.exchange.call_count, 4)

    def test_lost_reply(self):
        """已投递未收齐完整响应时立即停用，不因用户重载或旧报告仍有效而再发一次。"""
        prompt = self.ready()
        self.exchange.side_effect = lambda packet: b''
        with self.assertRaisesRegex(ValueError, 'STREAM_SIZE'):
            admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
        with self.assertRaisesRegex(ValueError, 'NOT_ADMITTED'):
            admission.ask(self.binary, MODEL, prompt, self.exchange, self.guard)
        self.assertEqual(self.exchange.call_count, 5)

    def test_invalid_packet_and_reply(self):
        """逐项拒绝额外身份、替换规则、错编号、伪动作、缺少出处及正文重复键。"""
        normal = dict(rule='固定', question='新题', excerpts=[])
        for change in (dict(scope='别处'), dict(rule='改写'), dict(excerpts=[dict(number=True, text='甲')])):
            with self.assertRaises(ValueError):
                admission._question(dict(normal, **change), normal['rule'])
        for raw in ('{"text":"甲","citations":[true]}', '{"text":"甲","citations":[2]}',
                    '{"text":"甲","citations":[]}', '{"text":"甲","citations":[1],"command":"运行"}',
                    '{"text":"甲","text":"乙","citations":[1]}'):
            with self.assertRaises(ValueError):
                admission._answer(raw, 1)
