"""只用新临时根及内存虚构帧核对实装诊断，不运行任何客户端、外部请求或原件回放。"""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from . import codex_host as host
from . import codex_stream as stream
from .project_relay import Watch
from .test_codex_trial import response, wire
from .test_project_relay import CONFIG
from .w20_wire import arm, arm_stats, instrument, read_stats


_ANSWER = '{"text":"虚构湖畔说明","citations":[1]}'


def _rows(reasoning=False):
    """复用仓内的虚构终态，用独立的推理项验证完整流和可展示前缀的严格边界。"""
    rows = response(_ANSWER)
    if reasoning:
        for item in rows:
            if 'output_index' in item:
                item['output_index'] = 1
        # 虚构推理帧只用作负例，任何词或标识都不得出现在诊断文件。
        reason = dict(type='reasoning', id='hidden', summary=[])
        rows[-1]['response']['output'].insert(0, reason)
        rows[2:2] = [
            dict(type='response.output_item.added', item=reason, output_index=0),
            dict(type='response.reasoning_text.delta', item_id='hidden', output_index=0, delta='不公开'),
            dict(type='response.output_item.done', item=reason, output_index=0)]
    for number, item in enumerate(rows):
        item['sequence_number'] = number
    return rows


class StatsTest(TestCase):
    """所有检查均从本次独占根开始，原宿主仅使用内存写端和虚构设置。"""

    def _new(self, *, enable=True):
        """签发一个独立测试批次，返回原观察器及实际计时回调。禁止产生原生进程和读取系统管道。"""
        folder = TemporaryDirectory(prefix='bandi-w20-t05-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        arm(self.root)
        if enable:
            arm_stats(self.root)
        self.sink = BytesIO()
        self.preview = host._Preview(Mock(writer=self.sink, config=CONFIG), set(), ())
        self.watch, self.done = instrument(Watch(bool, self.preview.observe), self.root)
        self.watch.written(52)

    def _run(self, *chunks, enable=True, expected=_ANSWER):
        """按原顺序投递内存片段，完整终态和预览一致时才调用原收尾，返回父侧只读结果。"""
        self._new(enable=enable)
        self.assertEqual(stream.parse_stream(b''.join(chunks))['text'], expected)
        with patch.object(host, '_closed', return_value=False):
            for chunk in chunks:
                self.assertIsNone(self.watch.observe(chunk))
        # 原宿主先确认已见正文，再作数字旁证。未完成时读数必须是未知。
        self.preview.finish({'resp_test'}, '虚构湖畔说明')
        self.assertIsNone(read_stats(self.root))
        self.assertIsNone(self.done())
        return read_stats(self.root)

    def test_terminal_first(self):
        """单块连终态一起抵达时，终态前语法可解析不代表原观察器实际得到抽查机会。"""
        raw = wire(_rows()).replace(b'\n', b'\r\n') + b'data: [DONE]\r\n\r\n'
        result = self._run(raw)
        self.assertEqual((result['实收分块'], result['完整数据帧'], result['消息项']), (1, 10, 1))
        self.assertEqual((result['原抽查次数'], result['终态前抽查次数'], result['实发增量数']), (1, 0, 0))
        self.assertTrue(result['终态前完整前缀正文可解析'])
        self.assertEqual(result['严格片段首拒'], '无')
        self.assertFalse(self.sink.getvalue())

    def test_observe_then_finish(self):
        """含跨块多字节字符与心跳，实际发送仍早于诊断；与未开诊断时输出逐字相等。"""
        rows = _rows()
        rows[0]['safety_buffering'] = False
        head = b': keep\n\n' + wire(rows[:6])
        split = head.index('湖'.encode()) + 1
        chunks = head[:split], head[split:], wire(rows[6:])
        self.assertIsNone(self._run(*chunks, enable=False))
        original = self.sink.getvalue()
        self.assertFalse((self.root / 'stats0').exists())
        result = self._run(*chunks)
        self.assertEqual(self.sink.getvalue(), original)
        self.assertTrue(original)
        self.assertEqual((result['实收分块'], result['块尾整帧次数'], result['缓冲关闭帧']), (3, 2, 1))
        self.assertEqual((result['抽查正文可解析次数'], result['实发增量数'], result['正文片段帧']), (1, 1, 2))

    def test_empty_citations(self):
        """同一无资料回答仅改变分块时机。空引用闭合的原片段语法拒绝，闭合前仍有可能先收到增量。"""
        answer = _ANSWER.replace('[1]', '[]')
        rows = response(answer)
        for number, item in enumerate(rows):
            item['sequence_number'] = number
        result = self._run(wire(rows[:6]), wire(rows[6:]), expected=answer)
        self.assertEqual((result['实发增量数'], result['终态前正文语法']), (0, '空引用闭合被拒'))
        self.assertEqual(result['严格片段首拒'], '无')
        # 只将第一段截在正文中间，第二段在同一次事件序列补齐，绝不改变最终回答。
        rows[4]['delta'], rows[5]['delta'] = answer[:12], answer[12:]
        result = self._run(wire(rows[:5]), wire(rows[5:]), expected=answer)
        self.assertEqual((result['实发增量数'], result['终态前正文语法']), (1, '空引用闭合被拒'))

    def test_reasoning(self):
        """推理与消息同批时，终态成功不改变严格前缀的首拒。只允许数字列与内部批次绑定值。"""
        rows = _rows(reasoning=True)
        result = self._run(wire(rows[:-1]), wire(rows[-1:]))
        self.assertEqual((result['推理项'], result['消息项'], result['推理片段帧']), (1, 1, 1))
        self.assertEqual((result['严格片段首拒'], result['实发增量数']), ('推理项', 0))
        self.assertFalse(result['终态前完整前缀正文可解析'])
        self.assertRegex((self.root / 'stats0').read_bytes(), rb'^[0-9a-f]{64}( [0-9]+)+$')
        for forbidden in ('hidden', '不公开', '湖畔', CONFIG.model, CONFIG.token, 'response.', 'sequence_number'):
            self.assertNotIn(forbidden, str(result))

    def test_strict_classification(self):
        """额外字段、序号缺失和安全缓冲分别阻止部分正文，不把不可公开的未知字段当作诊断码。"""
        for bad, reason in ((dict(never_name_this=True), '附加字段'), (dict(safety_buffering=True), '缓冲未关闭'),
                            (None, '缺序号')):
            with self.subTest(reason=reason):
                rows = _rows()
                if bad:
                    rows[4].update(bad)
                else:
                    for row in rows:
                        del row['sequence_number']
                result = self._run(wire(rows[:-1]), wire(rows[-1:]))
                self.assertEqual((result['严格片段首拒'], result['实发增量数']), (reason, 0))
                self.assertEqual(result['应编号缺号帧'], 0 if bad else 9)
                self.assertEqual(result['缓冲开启帧'], int(reason == '缓冲未关闭'))
                self.assertNotIn('never_name_this', str(result))

    def test_truncated_observation(self):
        """超出原观察缓冲时只保留已有完整帧，后续半帧不解析，原 128 哨兵不得计作 128 次展示。"""
        raw = wire(_rows())
        head = raw[:raw.index('湖'.encode()) + 1]
        tail = raw[len(head):] + b':' + (b'x' * 524288) + b'\n\n'
        # 让超限前最后一块仍是半帧，避免把后续完成内容当作已经可观察的部分。
        result = self._run(head, tail)
        self.assertEqual(self.preview.count, 128)
        self.assertEqual((result['实发增量数'], result['观察字节'], result['完整数据帧']), (0, len(head), 5))
        self.assertTrue(result['观察截断'])
        self.assertFalse(result['已见终态'])

    def test_revoke_and_invalid(self):
        """缺收尾、同内容换诊断标记、第二次发送或恶意改列均无读数。原业务收尾仍可独立产生。"""
        self._new()
        self.watch.observe(wire(_rows()))
        marker = self.root / 'stats-armed'
        copy = self.root / 'copy'
        copy.write_bytes(marker.read_bytes())
        copy.replace(marker)
        self.done()
        self.assertTrue((self.root / 'read0').exists())
        self.assertIsNone(read_stats(self.root))
        self.assertIsNotNone(self._run(wire(_rows())))
        (self.root / 'sent1').write_bytes(b'1 2')
        self.assertIsNone(read_stats(self.root))
        self.assertIsNotNone(self._run(wire(_rows())))
        with (self.root / 'stats0').open('ab') as handle:
            handle.write(b' PRIVATE')
        self.assertIsNone(read_stats(self.root))

    def test_propagate_original_error(self):
        """原观察器拒绝时异常保持原样，半途终止没有可供收尾的诊断。"""
        self._new()
        with patch.object(host, '_closed', return_value=True):
            with self.assertRaisesRegex(ValueError, 'REVOKED'):
                self.watch.observe(wire(_rows()[:6]))
        self.assertIsNone(read_stats(self.root))
        self.assertFalse((self.root / 'stats0').exists())

    def test_observer_bug(self):
        """旁路故障不改变已有输出、原完成或原计时件，诊断只能留空。"""
        with patch('scripts.w20_stream_stats._Scan.scan', side_effect=RuntimeError('PRIVATE')):
            self.assertIsNone(self._run(wire(_rows()[:6]), wire(_rows()[6:])))
        self.assertTrue(self.sink.getvalue())
        self.assertTrue((self.root / 'read0').exists())
