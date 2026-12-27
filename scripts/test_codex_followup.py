"""只用内存响应与合成证据测试主动断流和实窗前置核对，不启动窗口或发起请求。"""
from io import BytesIO
import unittest
from unittest.mock import Mock, patch
from . import codex_followup as f
from . import codex_probe as c
from .codex_followup import checked_fragment, interrupt_at_delta
from .test_codex_probe import fixture
from .test_codex_stream import fragments, wire


class CutTests(unittest.TestCase):
    """片段只能对应当次新题和获选事实，不继承其他题、未选邻项或撤销内容。"""

    def setUp(self):
        """题号和日期均为虚构，另一题的资料用于构造串入反例。"""
        self.samples = {'P':dict(question='题号 Q-TEST。核对日期',expect=['6 月 18 日'],forbidden=['SKIP','REVOKED']),
                        'A':dict(question='题号 Q-OTHER。核对代号',expect=['A-DATA'],forbidden=[])}
        self.prefix = 'Q-TEST 记录一为 6 月 18 日'

    def test_cut(self):
        """第一处日期完整即可中断，此后原流剩余内容不再读，且不得补成终态。"""
        accepted = wire(fragments('{"text":"Q-TEST 记录一为 ', '6 月 18 日'))
        reader = BytesIO(accepted + b'NEVER READ')
        data, count = interrupt_at_delta(reader, self.samples)
        self.assertEqual(data, accepted)
        self.assertEqual(count, len(fragments('a','b')))
        self.assertEqual(checked_fragment(data, self.samples), self.prefix)
        self.assertEqual(reader.read(), b'NEVER READ')

    def test_denied(self):
        """遗漏题号或日期、夹带禁用标记、半帧和无法确认边界的内容均不可落库。"""
        for text in ['日期 6 月 18 日','Q-TEST',*(self.prefix+x for x in ['SKIP','REVOKED','A-DATA','Q-OTHER'])]:
            data = wire(fragments('{"text":"'+text))
            self.assertEqual(checked_fragment(data,self.samples), '')
            with self.assertRaisesRegex(ValueError,'NO_VERIFIED_PREFIX'):
                interrupt_at_delta(BytesIO(data),self.samples)
        self.assertEqual(checked_fragment(wire(fragments('{"text":"'+self.prefix))[:-1],self.samples),'')


def report():
    """只构造四份同批虚构证据，预检和宿主均在内存中模拟，不加载历史验证报告。"""
    cases, preflight = {}, dict(memoryBlocked=True)
    for key in 'PABR':
        locations = ['第 3 段','第 5 段'] if key == 'P' else ['第 1 段']
        counts = dict(selected=len(locations), toolsDropped=3)
        # 预检只有前三题；第四题必须另外核对实际发送与重开后的归属。
        if key != 'R':
            preflight[key] = dict(counts, local=True)
        cases[key] = dict(counts, runId='test', sent=1, status=200, completed=True, duplicateBlocked=True,
                          structure=dict(modelMatches=True), citations=[1,2] if key == 'P' else [1],
                          reopened=dict(locations=locations, attempts=1, calls=1, drafts=0))
    cases['P'].update(dateDisagreement=True, pending=True)
    return dict(cases=cases, runId='test', verifiedAt=1000000, version=c.AGENT, binary=c.BINARY,
                policy=c.POLICY, profile='CDX-local-projection-http-01', host=c.host_controls(), preflight=preflight,
                memoryCounts=[0,1,0], revokedMarkerExcluded=True, checks=dict.fromkeys(['E01','E02','E03','E04'],True))


class AdmissionTests(unittest.TestCase):
    """窗口与确认回调都有独立计数。前置条件不成立时不能靠稍后的驱动错误阻止调用。"""

    def attempt(self, batch, *, change=None, clock=(1001,1002), allowed=False):
        """替身在核对与确认之间执行可选变动，确认时才会尝试调用本机虚构回调。"""
        sample = fixture()[0]['P']
        verify = Mock(return_value='仅本机')

        def opened(context, confirm):
            """等待期间保留原始题目，仅在有意制造失效时改变本次输入或报告。"""
            self.assertEqual(context['expected']['question'], sample['question'])
            if change:
                change(batch, sample)
            return confirm()

        with patch.object(f, 'open_window', side_effect=opened) as window, patch.object(f.time, 'time', side_effect=clock):
            if allowed:
                self.assertEqual(f.exercise_window(batch, sample, verify), '仅本机')
                verify.assert_called_once_with()
            else:
                # 包括缺失字段和类型错误在内，外部只能看到固定错误码，不能回显原始内容。
                with self.assertRaisesRegex(ValueError, '^[A-Z_]+$'):
                    f.exercise_window(batch, sample, verify)
                verify.assert_not_called()
            self.assertEqual(window.call_count, int(allowed or change is not None))

    def test_positive(self):
        """新旧两种逐题统计字段都可核对，确认时限仍从原验证时间计算。"""
        self.attempt(report(), allowed=True)
        batch = report()
        for row in batch['cases'].values():
            row['inputMatched'] = True
        self.attempt(batch, clock=(1000,1119.999), allowed=True)

    def test_each_case(self):
        """只破坏单题一项，其余报告保持全通过。撤销题同样不能用重复调用或错误模型补齐。"""
        for key in 'PABR':
            for change in [dict(runId='old'), dict(completed=1), dict(sent=2), dict(sent=True), dict(status=500),
                           dict(duplicateBlocked=1), dict(structure=dict(modelMatches=False)), dict(toolsDropped=5),
                           dict(selected=True), dict(citations=[True]), dict(inputMatched=False), dict(reopened=None)]:
                with self.subTest(key=key, field=list(change)):
                    batch = report()
                    batch['cases'][key].update(change)
                    self.attempt(batch)
            # 原件位置和重开后的唯一尝试、唯一调用及零草案均不可借用其他题的记录。
            for change in [dict(locations=['第 2 段']), dict(attempts=True), dict(calls=2), dict(drafts=False)]:
                batch = report()
                batch['cases'][key]['reopened'].update(change)
                self.attempt(batch)
        batch = report()
        del batch['cases']['R']
        self.attempt(batch)

    def test_local_proofs(self):
        """更换预检工具、缺少本机对照、数字冒充布尔或错误类型都须在打开窗口前停止。"""
        for key in 'PAB':
            for change in [dict(local=1), dict(selected=0), dict(toolsDropped=5)]:
                batch = report()
                batch['preflight'][key].update(change)
                self.attempt(batch)
        for key, field, value in [('checks','E03',1), ('host','writtenBytes',False), ('host','reverseRequestBlocked',1),
                                  ('preflight','memoryBlocked',1), ('preflight','B',None), ('cases','R','不可回显')]:
            batch = report()
            batch[key][field] = value
            self.attempt(batch)
        # 等值的浮点数、列表中的布尔值及无效时间都不能当作真实证据。
        for change in [dict(runId=1),dict(verifiedAt=1000000.0),dict(memoryCounts=[False,True,False]),
                       dict(revokedMarkerExcluded=1),dict(checks=[]),dict(preflight=None),dict(host=None)]:
            self.attempt(dict(report(), **change))
        self.attempt(report(), clock=(1120,))
        self.attempt(report(), clock=(999,))

    def test_expired_while_open(self):
        """已开窗口不续期，哪怕只在确认瞬间过期、更新证据时间或改变原选区也不能执行回调。"""
        self.attempt(report(), change=lambda *_:None, clock=(1119,1120))
        self.attempt(report(), change=lambda batch,_:batch.update(verifiedAt=1001000))
        self.attempt(report(), change=lambda batch,_:batch['cases']['R'].update(sent=2))
        self.attempt(report(), change=lambda _,sample:sample.update(question='替换题目'))
        self.attempt(report(), change=lambda _,sample:sample['excerpts'][0].update(text='替换选区'))
        self.attempt(report(), change=lambda _,sample:sample['excerpts'][0].update(number=True))
