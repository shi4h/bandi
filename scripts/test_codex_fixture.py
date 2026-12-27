"""只在新临时库重放虚构回执，覆盖联测控制接口。无模型调用，不能作为引擎准入记录。"""
import time
import unittest

from . import codex_probe as c


class FixtureTests(unittest.TestCase):
    """检查验证器不会把重复提交当作新调用，或把缺证、过期的受理写进历史。"""

    def test_personal_history(self):
        """三种规模各开新会话。只模拟本地领取与回执，不启动客户端或请求模型。"""
        markers = set()
        for size in (10, 100, 1000):
            with self.subTest(size=size), c.fixture_session() as (samples, query):
                seed = dict(op='seed', scope='P', size=size)
                result = query(seed)
                marker = result['marker']
                # 排除标记只加入控制程序的禁用清单，原样本及真实输入不含该标记。
                self.assertEqual(result, dict(size=size, unchanged=True, marker=marker))
                self.assertTrue(marker and marker not in markers)
                markers.add(marker)
                prompt = c.sample_input(samples['P'])
                samples['P']['forbidden'].append(marker)
                self.assertIn(marker, c.prohibited(samples, 'P'))
                self.assertNotIn(marker, prompt)
                self.assertEqual(c.sample_input(samples['P']), prompt)
                # 换一个规模也不能再次造数。重开连接后本题仍只领取一次。
                with self.assertRaisesRegex(ValueError, 'FIXTURE_FAILED'):
                    query(dict(seed, size=100 if size == 10 else 10))
                config = dict(profileRef='offline', model='offline', clientVersion='test', policyRevision='offline')
                claim = dict(op='claim', scope='P', configuration=config)
                self.assertTrue(query(claim)['first'])
                self.assertFalse(query(claim)['first'])
                # 即使历史已跨页也不能用最后一条模拟记录代替本题，或拿它补足调用计数。
                with self.assertRaisesRegex(ValueError, 'FIXTURE_FAILED'):
                    query(dict(op='inspect', scope='P'))
                answer = dict(text='模拟日期回执', citations=[1,2])
                self.assertTrue(query(dict(op='complete', scope='P', answer=answer))['saved'])
                stored = query(dict(op='inspect', scope='P'))
                self.assertEqual(stored, dict(answer=answer['text'], locations=['第 3 段','第 5 段'],
                                              calls=1, attempts=1, drafts=0, unrelated=size))

    def test_history_scope_and_timing(self):
        """拒绝跨库、同库另一聊天、非约定规模及个人题已领取后的造数，拒绝后原行为保持不变。"""
        with c.fixture_session() as (_, query):
            seed = dict(op='seed', scope='P', size=10)
            for scope in ('A', 'B', 'R'):
                with self.assertRaisesRegex(ValueError, 'FIXTURE_FAILED'):
                    query(dict(seed, scope=scope))
            for size in (0, 11, '10', 1001):
                with self.assertRaisesRegex(ValueError, 'FIXTURE_FAILED'):
                    query(dict(seed, size=size))
            # 无造数的个人题即使仅领取尚未完成，也不能再插入前置历史。
            config = dict(profileRef='offline', model='offline', clientVersion='test', policyRevision='offline')
            self.assertTrue(query(dict(op='claim', scope='P', configuration=config))['first'])
            with self.assertRaisesRegex(ValueError, 'FIXTURE_FAILED'):
                query(seed)
            answer = dict(text='模拟无历史回执', citations=[1,2])
            self.assertTrue(query(dict(op='complete', scope='P', answer=answer))['saved'])
            stored = query(dict(op='inspect', scope='P'))
            self.assertEqual(stored, dict(answer=answer['text'], locations=['第 3 段','第 5 段'],
                                          calls=1, attempts=1, drafts=0))

    def test_followup(self):
        """模拟一条个人回执和另一聊天撤销后的提问。失败不消耗草稿和调用机会。"""
        with c.fixture_session() as (samples,query):
            config = dict(profileRef='offline',model='offline',clientVersion='test',policyRevision='offline')
            claim = dict(op='claim',scope='P',configuration=config)
            self.assertTrue(query(claim)['first'])
            self.assertFalse(query(claim)['first'])
            # 仅构造本地可回查的来源，模拟文本不计入真实答案。
            answer = dict(text='模拟日期回执',citations=[1,2])
            self.assertTrue(query(dict(op='complete',scope='P',answer=answer))['saved'])
            stored = query(dict(op='inspect',scope='P'))
            self.assertEqual(stored['locations'],['第 3 段','第 5 段'])
            # 新题的原文和标牌代号可见，已撤销标记、未选邻段和之前的资料不可见。
            control = query(dict(op='afterRevoke',scope='P'))
            self.assertEqual(control['counts'],[0,1,0])
            samples['R'] = control['sample']
            prompt = c.sample_input(samples['R'])
            for token in c.prohibited(samples,'R'):
                self.assertNotIn(token,prompt)
            self.assertIn(samples['R']['expect'][0],prompt)
            # 故意破坏时间、记忆证据和缺失项，验证重复打开同一新库仍可恢复原草稿。
            checks = dict.fromkeys(['E01','E02','E03','E04'], True)
            binding = dict(configuration=config,runId='offline',accountRef='offline',
                           verifiedAt=int(time.time()*1000),checks=checks)
            for patch in [dict(verifiedAt=1),dict(checks=dict(checks,E03=False)),dict(checks={})]:
                with self.assertRaisesRegex(ValueError,'FIXTURE_FAILED'):
                    query(dict(op='accept',scope='R',binding=dict(binding,**patch)))
            # 通过后重送仍是一份受理，重开后只保留本题的一条记录及原件位置。
            accept = dict(op='accept',scope='R',binding=binding)
            self.assertTrue(query(accept)['first'])
            self.assertFalse(query(accept)['first'])
            reply = dict(text='模拟标牌回执',citations=[1])
            self.assertTrue(query(dict(op='complete',scope='R',answer=reply))['saved'])
            stored = query(dict(op='inspect',scope='R'))
            self.assertEqual(stored,dict(answer=reply['text'],locations=['第 1 段'],calls=1,attempts=1,drafts=0))
