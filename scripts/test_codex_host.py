"""个人问答管道联测。使用临时取样库，客户端、配置和 HTTP 均为替身，禁止触达实际用户配置。"""
from dataclasses import replace
from io import BytesIO
import subprocess
import sys
import unittest
from unittest.mock import Mock, patch

from . import codex_host as host
from . import codex_probe as c
from . import test_codex_admission as cases
from .test_codex_trial import response, wire
from .test_codex_stream import fragments
from .test_project_relay import CONFIG, reasoning_rows


class HostTests(cases.AdmissionFixture):
    """逐行响应随机挑战，核对从桌面首次验收到四次取样、一次普通发送及未知回执的实传边界。"""

    def setUp(self):
        """禁止联网及读取真实配置。复用合成七项客户端与 SQLite 取样，不替换正式控制器或管道。"""
        self.enterContext(patch('socket.create_connection', side_effect=AssertionError('禁止联网')))
        super().setUp()
        # 只在当前测试内绑定不可路由的虚构目标，保留真实通道的单题登记和响应解析。
        self.config = replace(CONFIG, limit=1)
        self.current = self.enterContext(patch.object(host.selected, 'selected', return_value=self.config))
        self.enterContext(patch.object(host.selected, 'question_binary', return_value=self.binary))
        self.post = self.enterContext(patch.object(host.relay, '_exchange', side_effect=self.transmit))
        self.output = BytesIO()
        self.ids = []

    def transmit(self, *args):
        """仅替代网络收发，按已重建的 HTTP 正文生成匹配模拟响应。无许可不得到达此处。"""
        _, _, body, row, transfer = args
        self.assertEqual(len(self.ids), self.post.call_count)
        raw = self.exchange(c.decode_object(body))
        row.update(status=200, requestBytes=len(body), responseBytes=len(raw))
        # 核验四题不能向桌面发增量。普通题只有在用例显式提供独立分块时才模拟多次读取。
        observer = transfer.watch.observe
        if self.post.call_count <= 4:
            self.assertIsNone(observer)
        elif hasattr(self, 'chunks'):
            for chunk in self.chunks:
                observer(chunk)
        return raw

    def rows(self):
        """检查 stdout 的每条消息边界。任何意外输出都应令测试失败，公开记录不能含配置或路径。"""
        raw = self.output.getvalue()
        for text in (self.config.token, self.config.base_url, self.config.model, str(self.binary)):
            self.assertNotIn(text.encode(), raw)
        return [c.decode_object(line) for line in raw.splitlines()]

    def drive(self, allow=None):
        """按真实顺序握手，核验完成后只发一份独立普通问题，模拟桌面关闭管道时不发重连命令。"""
        def read(limit):
            """根据最后一条可见消息生成下一次决定，独立挑战均须恰好 32 位小写十六进制。"""
            rows = self.rows()
            if not rows:
                return b'{"op":"verify"}\n'
            row = rows[-1]
            if row['op'] == 'guard':
                self.assertEqual(set(row), {'op', 'id'})
                self.assertRegex(row['id'], '^[a-f0-9]{32}$')
                self.assertNotIn(row['id'], self.ids)
                self.ids.append(row['id'])
                # 负例在同一握手位置替换决定，不降低每题必须收到独立挑战的要求。
                if allow:
                    return allow(row)
                return c.encode(dict(op='allow', id=row['id'])) + b'\n'
            if row['op'] == 'ready':
                packet = dict(rule=self.rule, question='虚构问题', excerpts=[])
                return c.encode(dict(op='ask', packet=packet)) + b'\n'
            return b''

        host.serve(Mock(readline=read), self.output)
        return self.rows()

    def test_session(self):
        """四道核验题和新题都必须在下一次守卫之前收到实传计量，不得在核验过程中提前发送回答。"""
        rows = self.drive()
        self.assertEqual([r['op'] for r in rows], ['guard', 'meter'] * 4 + ['ready', 'guard', 'meter', 'answer'])
        self.assertEqual(rows[8]['binding']['checks'], cases.CHECKS)
        self.assertEqual(rows[-1], dict(op='answer', answer=dict(text='普通回答', citations=[])))
        # 不输出正文副本、第三方响应标识和额度依据，仅有协议规定的数值统计。
        for row in (r for r in rows if r['op'] == 'meter'):
            self.assertEqual(set(row), {'op', 'status', 'elapsedMs', 'requestBytes', 'responseBytes', 'tokens'})
            self.assertEqual((row['status'], row['tokens']), (200, 20))
            self.assertGreater(row['requestBytes'], 0)
            self.assertGreater(row['responseBytes'], 0)
        self.assertEqual(self.post.call_count, 5)

    def test_no_implicit_verify(self):
        """没有本人启动核验的首行时，不读取配置、不启动客户端或外部请求；截断和多余字段也拒绝。"""
        for line in (b'', b'{"op":"verify"}', b'{"op":"verify","extra":0}\n', b'{"op":"ask"}\n',
                     b'{"op":"ask","op":"verify"}\n', b' ' * 262144 + b'{"op":"verify"}\n'):
            self.output = BytesIO()
            host.serve(BytesIO(line), self.output)
            self.assertEqual([row['op'] for row in self.rows()], ['blocked'] if line else [])
        self.current.assert_not_called()
        self.post.assert_not_called()

    def test_replayed_decision(self):
        """第二题重放上一题的许可不能获得额外一次调用，桌面收到阻断后须结束此进程。"""
        rows = self.drive(lambda row: c.encode(dict(op='allow', id=self.ids[0])) + b'\n')
        self.assertEqual(rows[-1], dict(op='blocked', reason='REVOKED'))
        self.assertEqual(self.post.call_count, 1)

    def test_changed_config(self):
        """桌面发回同意时本人已经更换账号。即使外层目标与模型相同也必须在首次 POST 前中止。"""
        self.current.side_effect = [self.config, replace(self.config, token='changed')]
        rows = self.drive()
        self.assertEqual(rows[-1], dict(op='blocked', reason='CONFIG'))
        self.post.assert_not_called()

    def test_nested_reflection(self):
        """服务将虚构密钥藏在答案对象的 Unicode 转义中，SSE 层又有一次转义，必须解码后再拒绝。"""
        escaped = self.config.token.replace('f', r'\u0066')
        raw = wire(response('{"text":"' + escaped + '","citations":[]}'))
        self.assertNotIn(self.config.token.encode(), raw)
        self.exchange.side_effect = lambda packet: raw
        rows = self.drive()
        self.assertEqual(rows[-1], dict(op='blocked', reason='REFLECTION'))
        self.assertEqual(self.post.call_count, 1)

    def test_gap_before_text_done(self):
        """即使拼接正文与终态一致，结束事件前缺一个序号也必须阻断整批，仅传递固定错误码。"""
        events = response('虚构的完整正文')
        for index, event in enumerate(events):
            event['sequence_number'] = index if index < 6 else index + 1
        self.exchange.side_effect = lambda packet: wire(events)
        rows = self.drive()
        self.assertEqual([row['op'] for row in rows], ['guard', 'meter', 'blocked'])
        self.assertEqual(rows[1]['status'], 200)
        self.assertIsNone(rows[1]['tokens'])
        self.assertEqual(rows[2], dict(op='blocked', reason='SEQUENCE_GAP'))
        self.assertEqual(self.post.call_count, 1)

    def test_transport_failure(self):
        """已尝试但连接异常时只输出实际计数及固定错误码，未知用量不能显示为零或触发重发。"""
        self.post.side_effect = OSError(self.config.base_url)
        rows = self.drive()
        self.assertEqual(rows[-1], dict(op='blocked', reason='RELAY_TRANSPORT'))
        self.assertEqual(rows[-2]['op'], 'meter')
        self.assertIsNone(rows[-2]['tokens'])
        self.assertIsNone(rows[-2]['status'])
        self.assertEqual(self.post.call_count, 1)

    def test_only_confirmed_question_streams(self):
        """四题后第五份绑定模型和连续编号的 SSE，只有真实的前段可早于计量，完整回执仍按原样交付。"""
        raw = c.encode(dict(text='虚构星球恰好剩余七颗星星', citations=[])).decode()
        events = response(raw, 'resp_user')
        events[4]['delta'], events[5]['delta'] = raw[:13], raw[13:]
        for i, event in enumerate(events):
            event['sequence_number'] = i
        # 第一段拆在 UTF-8 字符中间，必须等待它和帧尾到齐后才允许输出。
        first, last = wire(events[:5]), wire(events[5:])
        mid = first.rfind('虚'.encode()) + 1
        self.chunks = [first[:mid], first[mid:], last]
        self.exchange.side_effect = lambda packet: self.reply(packet) if self.post.call_count <= 4 else first + last
        rows = self.drive()
        self.assertEqual(rows[-3], dict(op='delta', text='虚构星球'))
        self.assertEqual(rows[-2]['op'], 'meter')
        self.assertEqual(rows[-1], dict(op='answer', answer=c.decode_object(raw)))

    def test_complete_reasoning_metadata(self):
        """四题后接收带推理字典的完整回答，禁止提前显示正文或将推理信息写入桌面管道。"""
        answer = dict(text='虚构的完整回答', citations=[])
        events, _ = reasoning_rows(c.encode(answer).decode())
        for index, event in enumerate(events):
            event['sequence_number'] = index
        self.chunks = [wire(events[:7]), wire(events[7:])]
        self.exchange.side_effect = lambda packet: self.reply(packet) if self.post.call_count <= 4 else wire(events)
        rows = self.drive()
        self.assertEqual([row['op'] for row in rows], ['guard', 'meter'] * 4 + ['ready', 'guard', 'meter', 'answer'])
        self.assertEqual(rows[-1], dict(op='answer', answer=answer))
        self.assertNotRegex(str(rows), '不转发|不交付|private')

    def test_reasoning_action_in_final(self):
        """终态的推理字典夹带动作时拒绝整题，不能回传正文或重发。"""
        events, items = reasoning_rows(c.encode(dict(text='虚构回答', citations=[])).decode())
        items[-1]['metadata']['nested'] = [{'type': 'function_call'}]
        self.exchange.side_effect = lambda packet: self.reply(packet) if self.post.call_count <= 4 else wire(events)
        rows = self.drive()
        self.assertEqual(rows[-1], dict(op='blocked', reason='RELAY_RESPONSE'))
        self.assertNotIn('虚构回答', str(rows))
        self.assertEqual(self.post.call_count, 5)

    def test_wrong_final_after_delta(self):
        """模拟错误观察器给出与最终完成回执不同的前段，禁止将后来的另一份正文当作成功。"""
        self.chunks = [_prefix('不相同', name='resp_5')]
        rows = self.drive()
        self.assertEqual(rows[-3], dict(op='delta', text='不相同'))
        self.assertEqual(rows[-1], dict(op='blocked', reason='RELAY_TEXT'))
        self.assertEqual(self.post.call_count, 5)

    def test_unknown_error(self):
        """模拟配置解析失败，任何未经批准的异常文本都不得跨管道暴露。"""
        self.current.side_effect = ValueError(self.config.token)
        self.assertEqual(self.drive(), [dict(op='blocked', reason='UNVERIFIED')])
        self.post.assert_not_called()


def _prefix(text, *, name='fresh', model=CONFIG.model, alter=None):
    """构造只到首个正文增量的虚构 SSE，显式指定起始身份与模型，按用例破坏局部字段。"""
    events = fragments('{"text":"' + text)
    for event in events[:2]:
        event['response'].update(id=name, model=model)
    if alter:
        alter(events)
    return wire(events)


class PreviewTests(unittest.TestCase):
    """不访问客户端或网络，独立断言前缀筛选、频率和真实父子管道关闭。"""

    def preview(self):
        """构造独立桌面观察器，模拟同批已经占用一个响应号及一条被撤销的标记。"""
        self.sink = BytesIO()
        client = Mock(writer=self.sink, config=CONFIG)
        return host._Preview(client, {'old'}, ('REVOKED-0123456789AB',))

    def test_untrusted_prefix_is_silent(self):
        """模型缺失、身份重用、推理、操作、断号或安全缓冲时必须保留原有完整流校验，不提前给正文。"""
        for prefix in (_prefix('虚构', name='old'), _prefix('虚构', model='误投'),
                       _prefix('虚构', alter=lambda rows: rows[0]['response'].pop('model')),
                       _prefix('虚构', alter=lambda rows: rows[2]['item'].update(type='reasoning')),
                       _prefix('虚构', alter=lambda rows: rows[2]['item'].update(metadata={'command': '错'})),
                       _prefix('虚构', alter=lambda rows: rows[4].update(sequence_number=11)),
                       _prefix('虚构', alter=lambda rows: rows[4].update(safety_buffering=True)),
                       _prefix('虚构', alter=lambda rows: rows[4].update(response_id='wrong'))):
            self.preview().observe(prefix)
            self.assertEqual(self.sink.getvalue(), b'')

    def test_partial_reflection_is_withheld(self):
        """跨帧的密钥、地址、模型名与预置标记即使尚未构成完整回显，也只能展示它们之前的正常正文。"""
        for secret in (CONFIG.token, CONFIG.base_url, CONFIG.model, 'REVOKED-0123456789AB'):
            for n in range(1, len(secret)):
                viewer = self.preview()
                viewer.observe(_prefix('虚构正文' + secret[:n]))
                self.assertEqual(c.decode_object(self.sink.getvalue()), dict(op='delta', text='虚构正文'))
            # 解包后的回显含 Unicode 转义也必须拦截，当前观察结果不可通过正常结束或再次投递补发。
            viewer = self.preview()
            escaped = ''.join('\\u%04x' % ord(ch) for ch in secret)
            with self.assertRaisesRegex(ValueError, 'REFLECTION'):
                viewer.observe(_prefix('虚构正文' + escaped))
            self.assertEqual(self.sink.getvalue(), b'')

    def test_amortized_checks(self):
        """每帧只增加一个字符，检查累计解析量按输入线性增长，所有增量合并后仍是原正文的前缀。"""
        viewer = self.preview()
        raw = _prefix('起点')
        viewer.observe(raw)
        rows = fragments('起点', *['字'] * 480)
        times = [viewer.next_time + i for i in range(500)]
        with patch.object(host.time, 'monotonic', side_effect=times), \
                patch.object(host.stream, 'partial_text', wraps=host.stream.partial_text) as check:
            for event in rows[5:]:
                chunk = wire([event])
                raw += chunk
                viewer.observe(chunk)
        self.assertLessEqual(sum(len(call.args[0]) for call in check.call_args_list), 14 * len(raw))
        self.assertGreater(len(viewer.sent), len('起点'))
        self.assertLessEqual(viewer.count, 128)
        self.assertEqual(viewer.sent, ''.join(c.decode_object(line)['text'] for line in self.sink.getvalue().splitlines()))
        with self.assertRaisesRegex(ValueError, 'RELAY_TEXT'):
            viewer.finish({'另一回应'}, viewer.sent)

    @unittest.skipUnless(sys.platform in ('win32', 'darwin'), '仅在 Windows 和 Mac 核对匿名管道')
    def test_close_pipe(self):
        """只启动读取匿名管道状态的子进程，确认正常检查不吞指令，父进程关闭后无需额外消息即可感知。"""
        code = ('from scripts.codex_host import _closed; import sys,time\n'
                'r=sys.stdin.buffer\nprint(_closed(r), flush=True)\n'
                'while not _closed(r): time.sleep(.02)\nprint(_closed(r), flush=True)')
        with subprocess.Popen([sys.executable, '-B', '-X', 'utf8', '-c', code],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
            try:
                self.assertEqual(proc.stdout.readline().strip(), b'False')
                proc.stdin.close()
                proc.wait(timeout=5)
                self.assertEqual(proc.stdout.readline().strip(), b'True')
            finally:
                if proc.poll() is None:
                    proc.kill()
