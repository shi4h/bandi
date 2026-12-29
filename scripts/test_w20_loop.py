"""W20 安装前合成预检的离线断言。禁止网络、配置和原生程序，取样只使用本批临时新库。"""
from io import BytesIO
import unittest
from unittest.mock import MagicMock, Mock, patch

from . import codex_admission as admission
from . import codex_probe as c
from . import codex_trial as trial
from . import w20_loop as loop
from .project_relay import RelayConfig
from .test_codex_admission import AdmissionFixture
from .test_codex_trial import MODEL


def _message(question, parts, *, verify=False):
    """按正式两条消息格式生成一份本轮虚构问题，完整规则和片段编号必须进入独立接收器。"""
    user = dict(question=question, excerpts=[dict(number=i, text=text) for i, text in enumerate(parts, 1)])
    rule = loop._RULE if verify else loop._RULE + admission.FORMAT
    items = [('developer', rule), ('user', c.encode(user).decode())]
    return dict(model=loop._MODEL, stream=True, store=False, input=[
        dict(type='message', role=role, content=[dict(type='input_text', text=text)]) for role, text in items])


class SampleCheck(AdmissionFixture):
    """用原取样器的独立 P、A、B、R 四题和正式验答器联测合成回执；真实进程与客户端由内存调用替代。"""

    def test_stop_prefix(self):
        """模拟停止只能见一段完整虚构正文，不能把最终空引用、占位用量或未完成的后半句传给原窗。"""
        from .codex_stream import partial_text
        marker = 'STOP-123ABC456DEF'
        question = '虚构题号 ' + marker + '。请在正文开头原样写出本题号，再用约 500 字连续讲述一盏纸灯在虚构月港旅行的故事，分成四个清晰的自然段，不加小标题。'
        sample = loop._Cases('qstop-local')
        value = sample._text(4, question, [])
        raw = loop._stream(dict(text=value, citations=[]), first_text=True)
        # 仅第五题停在首段，错误次数、换题或任何附件均越过了预检允许范围。
        prefix = b'\n\n'.join(raw.split(b'\n\n', 5)[:5]) + b'\n\n'
        self.assertEqual(partial_text(prefix), marker + ' 纸灯从月港经过')
        self.assertNotIn(b'response.completed', prefix)
        for data in ((4, question, ['越界']), (0, question, []), (4, question + '另一题', [])):
            with self.assertRaises(ValueError):
                sample._text(*data)

    def test_controls(self):
        """本组核验题号、日期冲突、不同字段顺序和撤销后排除。不得由合成收件器直接构造资格。"""
        cases = loop._Cases('memory')
        self.enterContext(patch.object(loop, '_MODEL', MODEL))
        self.enterContext(patch('socket.create_connection', side_effect=AssertionError('禁止联机')))
        self.exchange.side_effect = lambda packet: loop._stream(cases.answer(packet))
        binding = admission.admit(self.binary, MODEL, self.exchange, guard=self.guard)
        self.assertEqual(len(cases.used), 4)
        self.assertEqual(binding['checks'], dict.fromkeys(('E01', 'E02', 'E03', 'E04'), True))


class LoopTests(unittest.TestCase):
    """针对每组模拟预检限定角色和次数。数据仅来自本文件和公开虚构夹具。"""

    def setUp(self):
        """拒绝误用真实登录、网络监听和程序入口。即使无效场景参数异常回退也不能访问外部。"""
        self.enterContext(patch('socket.socket', side_effect=AssertionError('禁止联机')))
        self.enterContext(patch('scripts.codex_selected.selected', side_effect=AssertionError('禁止读取配置')))
        self.enterContext(patch('scripts.win_accept_drift._runtime', side_effect=AssertionError('禁止启动原生程序')))

    def _verify(self, cases):
        """模拟每批独立问题。完整规则和四题的原装配另由 SampleCheck 走真实取样器验证。"""
        groups = [loop._DATES, ['字段顺序为姓名、电话、房间。资料代号为 A-123456789ABC。'],
                  ['字段顺序为姓名、房间、电话。资料代号为 B-123456789ABC。'], ['标牌是蓝色和橙色，代号 COLOR-123456789ABC。']]
        for parts in groups:
            question = '题号 Q-%012X。' % len(cases.used) + '{"text":"...","citations":[1]}'
            answer = cases.answer(_message(question, parts, verify=True))
            self.assertEqual(answer['citations'], list(range(1, len(parts) + 1)))

    def test_org(self):
        """四个项目和团队使用同样问题，必须依据不同选段分别答复，不能把问题字符串单独当作重复投递。"""
        cases = loop._Cases('org')
        for i in range(4):
            self._verify(cases)
            prompt = '只根据本次引用的虚构站点规则，写出站点编号和进场名额，用阿拉伯数字并引用片段。'
            code = 'L%010X' % i
            message = _message(prompt, [f'虚构站点 {code} 的进场名额为 {20 * i + 25} 人。'])
            self.assertIn(code, cases.answer(message)['text'])
        self.assertEqual(len(cases.used), 20)
        with self.assertRaisesRegex(ValueError, 'LOOP_LIMIT'):
            cases.answer(message)

    def test_memory(self):
        """确认选入后只接收原偏好，撤销时若试图夹带旧偏好即失败，无选段问题不生成来源。"""
        cases = loop._Cases('memory')
        self._verify(cases)
        marker = 'Y123456789ABC'
        body = '希望示例使用虚构代号 ' + marker + '。'
        cases.answer(_message(f'请建议我记住以下虚构偏好，原样写出「{body}」并说明需经我确认。', []))
        for i in range(1, 4):
            question = f'虚构题号 N123456789AB{i}。若本题明确附带用户偏好，请只写题号与偏好中的代号，否则只写题号和“无”。'
            selected = c.encode(dict(question=question, memories=[dict(kind='preference', body=body)])).decode()
            if i == 3:
                with self.assertRaisesRegex(ValueError, 'LOOP_MEMORY'):
                    cases.answer(_message(selected, []))
            answer = cases.answer(_message(selected if i == 2 else question, []))
            self.assertEqual(marker in answer['text'], i == 2)
            self.assertFalse(answer['citations'])
        self.assertEqual(len(cases.used), 8)

    def test_paper(self):
        """同一份周报经过问答、文档首版和退回。无原答复或缺少可对应的意见均不能产生修订稿。"""
        cases = loop._Cases('paper')
        self._verify(cases)
        question = ('虚构题号 PAPER-123456789ABC。本周上线安排是否一致？请逐字保留本题号、两个日期的空格和“待确认”，'
                    '另述准备进展。引用全部所选片段，按 1、2、3 顺序列出 citations。')
        parts = [*loop._DATES, loop._SHEET]
        answer = cases.answer(_message(question, parts))
        self.assertEqual(answer['citations'], [1, 2, 3])
        self._verify(cases)
        task = dict(目标='虚构周报', 验收条件='待确认日期', 本次选中回答=answer['text'])
        instructions = '按所附任务整理一份带出处的资料摘要。\n任务数据\n'
        first = cases.answer(_message(instructions + c.encode(task).decode(), parts))
        self.assertTrue(first['text'].startswith('1,2,3\n待核实：'))
        # 本人编辑前的第一版与漏掉未知拍板人的第二版都不得作为刚退回的完整版本。
        for version, ids in [(1, [1, 2]), (2, [1])]:
            task['退回版本及意见'] = dict(version=version, items=[dict(id=i) for i in ids])
            with self.assertRaisesRegex(ValueError, 'LOOP_VERSION'):
                cases.answer(_message(instructions + c.encode(task).decode(), parts))
        task['退回版本及意见'] = dict(version=2, items=[dict(id=1), dict(id=2)])
        update = cases.answer(_message(instructions + c.encode(task).decode(), parts))
        self.assertIn('最终拍板人姓名未知', update['text'])
        self.assertIn('1|1|已把准备进展移到第一段，列出6 月 18 日和6 月 20 日两个日期', update['text'])
        self.assertTrue(update['text'].endswith('2|0|缺少最终拍板人的姓名，等待本人确认'))
        self.assertEqual(len(cases.used), 11)

    def test_read(self):
        """只读两题一前一后独立核验。缺少验证、超额、误带选段或复用响应号都不能通过。"""
        cases = loop._Cases('qread')
        seen = set()
        for _ in range(2):
            self._verify(cases)
        for key in 'BA':
            code = '虚构文字核对。只回复下面这一行，保留编号，不添加解释。\nREAD-' + key + '-ABCDEF012345 已核对。'
            if key == 'A':
                with self.assertRaisesRegex(ValueError, 'LOOP_READ'):
                    cases.answer(_message(code.replace('READ-A-', 'READ-B-').replace('345', '346'), []))
            with self.assertRaisesRegex(ValueError, 'LOOP_EXCERPT'):
                cases.answer(_message(code, ['虚构违规选段']))
            result = cases.answer(_message(code, []))
            raw = loop._stream(result)
            actual = trial._reply(raw, loop._MODEL, seen)
            self.assertEqual(c.decode_object(actual['text']), result)
            self.assertEqual(actual['usage'], loop.USAGE)
            with self.assertRaisesRegex(ValueError, 'RESPONSE_REUSE'):
                trial._reply(raw, loop._MODEL, seen)
        self.assertEqual((len(seen), len(cases.used)), (2, 10))

    def test_boundary(self):
        """模拟字节分段及额外输入，确认只认当前临时认证和唯一 POST。实装或其他角色不得进入模拟入口。"""
        for role in ('installed', 'desk', 'bench', 'manual'):
            with self.assertRaisesRegex(ValueError, 'LOOP_MODE'), loop.session(role):
                self.fail('错误角色进入测试入口')
        target = RelayConfig('http://127.0.0.1:37373/v1', loop._MODEL, 'test-placeholder', allow_http=True, limit=1)
        packet = _message('READ-A-ABCDEF012345', [])
        data = c.encode(packet)
        head = (f'POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1:37373\r\nAuthorization: Bearer {target.token}\r\n'
                f'Content-Type: application/json\r\nContent-Length: {len(data)}\r\n\r\n').encode()
        stream = Mock(recv=Mock(side_effect=BytesIO(head + data).read))
        self.assertEqual(loop._receive(stream, target), packet)
        for invalid in (head.replace(b'placeholder', b'another') + data, head + data + b'X', head + data[:3]):
            with self.assertRaises(ValueError):
                loop._receive(Mock(recv=Mock(side_effect=BytesIO(invalid).read)), target)

    def test_read_pair(self):
        """两路确认完整前不给任何一侧答复。覆盖反序、重复角色和等待间先到连接已断开，不触及真实套接字。"""
        for failed in ('', 'duplicate', 'lost'):
            local, first, second = Mock(), Mock(), MagicMock()
            local.server.accept.return_value = second, ('127.0.0.1', 10001)
            listener = loop._Listener('qread', local)
            self._verify(listener.cases)
            self._verify(listener.cases)
            # 先到 B，再到 A。若重复 B 或连接关闭，不能为了凑齐双路而向任意一侧发答复。
            prompt = '虚构文字核对。只回复下面这一行，保留编号，不添加解释。\nREAD-B-123456789ABC 已核对。'
            message = _message(prompt, [])
            body = loop._stream(listener.cases.answer(message))
            next_prompt = prompt.replace('READ-B-', 'READ-A-') if failed != 'duplicate' else prompt
            ready = [local.server, first] if failed == 'lost' else [local.server]
            with patch.object(loop, 'select', side_effect=[(ready, [], []), ([], [], [])]), \
                    patch.object(loop, '_receive', return_value=_message(next_prompt, [])):
                if failed:
                    with self.assertRaises(ValueError):
                        listener._pair(first, body)
                else:
                    listener._pair(first, body)
            self.assertEqual(listener.count, 0 if failed else 2)
            self.assertEqual(first.sendall.call_count, 0 if failed else 1)
            self.assertEqual(second.sendall.call_count, 0 if failed else 1)
