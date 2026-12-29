"""手动复核的离线边界。只用虚构二版与内存对端，不读凭据、不启动客户端、不发模型请求。"""
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from . import w20_delivery as delivery
from .test_project_agy import packet
from .test_project_delivery import result


class ManualReview(TestCase):
    """同一开发预留只接收本测试新造的二版，不得按浏览动作、默认值或超时触发重发。"""

    def setUp(self):
        """拦截进程、程序定位和复核端。仅将当前测试文件作为存在性替身，不探测任何登录或安装位置。"""
        self.enterContext(patch('subprocess.Popen', side_effect=AssertionError('禁止启动')))
        self.binary = self.enterContext(patch.object(delivery, 'which', return_value=__file__))
        self.client = self.enterContext(patch.object(delivery, 'Reviewer'))
        self.reservation = dict(reserved=str(uuid4()))
        self.input = packet()
        self.ready = dict(manualReview=self.input)
        self.report = dict(frames=1, bytes=100, settled='done', review='reviewed')

    def test_no_handoff(self):
        """本人拒绝开发或完成首版后直接退出时，不能发送挑战，更不能假称已完成二版复核。"""
        send = Mock(side_effect=AssertionError('不得发出任何帧'))
        for ready in [dict(frames=1, bytes=100, settled='stopped'), dict(self.report, review='unused')]:
            _, audit = delivery.finish_manual(send, ready, self.reservation)
            self.assertEqual((audit['独立复核'], audit['复核用量']), ('unused', []))
            with self.assertRaisesRegex(ValueError, 'HANDOFF'):
                delivery.finish_manual(send, ready, self.reservation, exercise='w20-accept')
        self.binary.assert_not_called()
        self.client.assert_not_called()

    def test_wrong_version_or_attempt(self):
        """旧版、开发端冒用复核尝试和多余字段一律在第一次核权前拒绝。"""
        send = Mock(side_effect=AssertionError('不得核权'))
        invalid = packet()
        invalid['input']['version'] = 1
        for ready in [dict(manualReview=invalid), dict(self.ready, proceed=True),
                      dict(manualReview=dict(self.input, attemptId=self.reservation['reserved']))]:
            with self.assertRaises(ValueError):
                delivery.finish_manual(send, ready, self.reservation)
        self.binary.assert_not_called()

    def test_revoked_before_launch(self):
        """错误序号和非布尔真值不能作为核权成功。失效时直接返回，不得再次查询或找程序。"""
        for answer in [dict(sequence=1, eligible=False), dict(sequence=2, eligible=True), dict(sequence=1, eligible=1)]:
            send = Mock(return_value=answer)
            with self.assertRaisesRegex(ValueError, 'REVOKED'):
                delivery.finish_manual(send, self.ready, self.reservation)
            send.assert_called_once_with(dict(check=self.input['attemptId'], sequence=1))
        self.binary.assert_not_called()

    def test_disconnect_during_challenge(self):
        """首次同意之后挑战阶段撤销，旧核权不能沿用到正式收件，不得自动补发。"""
        send = Mock(side_effect=[dict(sequence=1, eligible=True), dict(sequence=2, eligible=False)])
        self.client.return_value.preflight.side_effect = lambda current: current()
        with self.assertRaisesRegex(ValueError, 'REVOKED'):
            delivery.finish_manual(send, self.ready, self.reservation)
        self.assertEqual(send.call_count, 2)
        self.client.return_value.review.assert_not_called()

    def test_checked_once(self):
        """两题挑战和一次复核分别核权。认证失效时只记前两题，任何身份、材料和程序位置都不得进入摘要。"""
        for authenticated in (True, False):
            reviewer = self.client.return_value
            reviewer.preflight.side_effect = lambda current: (current(), current())
            opinion = dict(attemptId=self.input['attemptId'], status='authentication_required')
            if authenticated:
                opinion.update(status='candidate', columns=True, empty=True)

            def reply(document, permit):
                """只接受当前已封存的收件，正式答复之前再次核验。"""
                self.assertTrue(permit(document))
                return opinion

            reviewer.review.side_effect = reply
            tokens = [12, 16, 17] if authenticated else [12, 16]
            reviewer.reports = [{'实报用量': {'totalTokens': amount}} for amount in tokens]
            state = 'reviewed' if authenticated else 'authentication_required'
            final = dict(self.report, review=state)
            send = Mock(side_effect=[dict(sequence=n, eligible=True) for n in range(1, 5)] + [final])
            _, audit = delivery.finish_manual(send, self.ready, self.reservation)
            self.assertEqual(audit, dict(本人决定='done', 独立复核=state, 复核用量=tokens))
            self.assertEqual(send.call_count, 5)
            send.assert_called_with(dict(opinion=opinion))
            reviewer.review.assert_called_once()
            reviewer.reset_mock()

    def test_stale_view_only_on_exact_boundary(self):
        """旧版延迟只在独立实装组举证。缺读回、错序、已补测、混入额外字段都不能凭整单结算放行。"""
        report = result(drift=True)
        for stage in ('evidence', 'delivered'):
            report[stage]['宽度'] = 1280
            report[stage]['截图'] = [name.replace('-1440.', '-1280.') for name in report[stage]['截图']]
        # 先保留原件变化组的三次拒绝，再逐个替换此次只读响应的事实，避免误把缺测拦截当作迟到检查。
        view = dict(模拟展示延迟=True, 首版实测项=1, 只读转交=1, 二版后释放=1, 同窗同任务=True,
                    关重开交付面板=True, 旧测试未沿用=True, 二版待测项已通过=0, 新增尝试=0, 新增决定=0)
        report['delivered']['补测前阻断'] = dict(旧版决定拒绝=True, 缺测试提交拒绝=True, 缺测试验收拒绝=True, 新增决定=0, 新增尝试=0)
        for bad in (None, dict(view, 二版后释放=True), dict(view, 新增尝试=1), dict(view, 附带问题=True), dict(view, 二版待测项已通过=1)):
            report['delivered']['旧版展示'] = bad
            with self.assertRaisesRegex(ValueError, 'DELIVERY_PROOF'):
                delivery._exercise_proof(report, 'w20-stale')
        # 正组必须保留完整迟到事实。此前漂移用例仍应拒绝这组额外字段。
        report['delivered']['旧版展示'] = view
        _, delivered = delivery._exercise_proof(report, 'w20-stale')
        self.assertEqual(delivered['旧版展示'], view)
        with self.assertRaisesRegex(ValueError, 'DELIVERY_PROOF'):
            delivery._exercise_proof(report, 'w20-changed')

    def test_exercise_mutually_exclusive(self):
        """完整代点与本人操作必须分开计数。实窗先前通过不能掩盖变更后旧验收请求未被拒绝。"""
        for drift in (True, False):
            report = result(drift=drift)
            for stage in ('evidence', 'delivered'):
                report[stage]['宽度'] = 1280
                report[stage]['截图'] = [name.replace('-1440.', '-1280.') for name in report[stage]['截图']]
            if drift:
                # 服务应分别拒绝首版旧决定、二版缺测提交和验收。仅凭隐藏按钮或布尔值冒充零次均不能计入。
                negative = dict(旧版决定拒绝=True, 缺测试提交拒绝=True, 缺测试验收拒绝=True, 新增决定=0, 新增尝试=0)
                for bad in [None, {}, dict(negative, 缺测试提交拒绝=False), dict(negative, 旧版决定拒绝=1),
                            dict(negative, 新增尝试=False), dict(negative, 缺测试验收拒绝=False), dict(negative, 新增决定=1)]:
                    report['delivered']['补测前阻断'] = bad
                    with self.assertRaisesRegex(ValueError, 'DELIVERY_PROOF'):
                        delivery._exercise_proof(report, 'w20-changed')
                report['delivered']['补测前阻断'] = negative
            # 只模拟本次独立复核端，仍用原控制器逐项核验审批时点、回执和真实交付结果的固定字段。
            with patch.object(delivery, '_review', return_value=(dict(self.report, report=report), [3, 4, 5])):
                yes, no = ('w20-changed', 'w20-accept') if drift else ('w20-accept', 'w20-changed')
                _, audit = delivery.finish_manual(Mock(), self.ready, self.reservation, exercise=yes)
                self.assertEqual(audit['操作'], '脚本代点')
                self.assertEqual(audit['交付']['二版']['阶段'], '旧依据失效' if drift else '已验收')
                # 把另一批完成状态混入失败组，或误把代点结果用作本人的验收，都应在归档前失败。
                with self.assertRaisesRegex(ValueError, 'DELIVERY_PROOF'):
                    delivery.finish_manual(Mock(), self.ready, self.reservation, exercise=no)
                with self.assertRaisesRegex(ValueError, 'HANDOFF'):
                    delivery.finish_manual(Mock(), self.ready, self.reservation)
