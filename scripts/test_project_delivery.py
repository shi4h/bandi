"""W17 双仓归档离线反例。只验证虚构状态和收件，不允许连真实客户端或重建一份可用外发授权。"""
from copy import deepcopy
from functools import partial
from unittest import TestCase
from unittest.mock import Mock, call, patch

from . import project_delivery as delivery
from .project_delivery import Route, _check, _proof, exercise
from .test_project_trial import FIRST, LINKS, RESERVED, SECOND, window


QUESTION_ID = 'W17-Q-0123456789abcdef'
DRAFT = dict(question=QUESTION_ID, text='请只给一条建议，核对导出列顺序。')
# 只给独立函数反例提供内存判断，不创建能传给实窗的执行器或复核端。
_select = partial(delivery._select, eligible=lambda: True)


def result(*, drift=False):
    """用同一份虚构开发与审批还原两种互斥终态。截图、提交和验收按各自阶段独立列出。"""
    reply = window('allow-command')
    delivered = {
        '宽度': 1440, '高度': 900, '窗口': 1, '布局核对': True, '原任务不变': True, '分工版': 1,
        '写入': 1, '命令启动': 1, '命令正常退出': 1, '用户备注保留': True, '服务约定未变': True, '虚构用例单独新增': True,
        '首版': dict(阶段='已退回', 测试项=1, 原回执一致=True, 独立复核=False, 已提交=False),
        '二版': dict(阶段='已验收', 测试项=2, 复核引擎='Antigravity', 复核次数=1, 意见核对=['01', '02'], 先提交后验收=True),
        '计量': dict(尝试=3, 额度=3, 已用=3, 占用=0, 模拟事件=0),
        '截图': ['双仓交付-' + label + '-1440.png' for label in
               ('首版退回意见', '新版待补测', '本版补测回执', '独立复核回执', '提交待验收', '本版已验收')]}
    if drift:
        # 仅在本人提交后改动服务约定。原审批阶段的事实和测试不变，旧回执不能用于验收新原件。
        delivered.update(服务约定未变=False, 用户修改保留=True,
                         截图=['双仓交付-服务变化拒绝验收-1440.png', '双仓交付-变更后保留旧回执-1440.png'])
        delivered['二版'].pop('先提交后验收')
        delivered['二版'].update(阶段='旧依据失效', 已提交=True, 已验收=False, 旧验收已拒绝=True,
                              原测试和复核保留=True, 重新核对无可用决定=True)
    reply['delivered'] = delivered
    return reply


def steps():
    """按真实控制器次序分别返回提问许可、无任务事实、选择后的分工及开发预留，每组独享一套内存回包。"""
    proof = dict(selected=1, tasks=1, queued=2, attempts=0, unselectedExcluded=True,
                 override=True, defaults=True, nextDefault=True)
    return [dict(permitted=True), dict(asked=True, tasks=0, drafts=0, queued=0, attempts=0),
            dict(proof=proof), RESERVED.copy()]


def final_answer():
    """本题只给一条固定建议。独立构造三种关联和用量，避免用被测函数自身生成正确答案。"""
    return dict(links=LINKS.copy(), answer=dict(case=QUESTION_ID, goal='核对导出列顺序'),
                usage=dict(input_tokens=12, output_tokens=5, total_tokens=17))


class SelectionTests(TestCase):
    """所有答复和投递都由内存函数完成。只核对专用控制器实际发送的命令和停止位置。"""

    def setUp(self):
        """阻断真实窗口、外部连接、客户端进程及文件归档。误入生产路径时立即让测试失败。"""
        for name in ('subprocess.Popen', 'socket.create_connection', 'socket.getaddrinfo'):
            self.enterContext(patch(name, side_effect=AssertionError('禁止真实调用')))
        self.controller = self.enterContext(patch.object(delivery, '_controller', side_effect=AssertionError('不应开窗')))
        self.archive = self.enterContext(patch.object(delivery, '_archive', side_effect=AssertionError('不应归档')))

    def answer(self, question, permit):
        """仅在本题唯一许可已核实后给出虚构定稿。传输凭据不随定稿进入后续任务。"""
        self.assertEqual(question, QUESTION_ID)
        self.assertIs(permit(LINKS.copy()), True)
        return final_answer()

    def test_choose_one_answer_before_reserving(self):
        """问答回包和用户选择必须各自确认。只传原题号和已核验回答，不能将整个草稿或关联摘要写入证明。"""
        responses = steps()
        exchange = Mock(side_effect=responses)
        reservation, proof = _select(QUESTION_ID, self.answer, exchange, DRAFT)
        first = dict(case=QUESTION_ID, links=LINKS)
        self.assertEqual(exchange.call_args_list, [call(first), call(dict(first, answer=final_answer()['answer'])),
                                                   call(dict(choose=QUESTION_ID)), call(dict(proceed=True))])
        # 预留归属于下一笔开发，问答只保留本次独立实报用量、提问后的无任务事实和选择后的计数。
        self.assertEqual(reservation, RESERVED)
        self.assertEqual(proof, {'问答用量': final_answer()['usage'], '收到定稿': responses[1], '选择后': responses[2]['proof']})
        self.controller.assert_not_called()
        self.archive.assert_not_called()

    def test_wrong_question_type_and_changed_draft_never_start(self):
        """即使输入文本看似一致，开发题、登录题、其他题的草稿、临时改动和多余字段也不能交给提问者。"""
        for question, first in [(FIRST, dict(DRAFT, question=FIRST)), (SECOND, dict(DRAFT, question=SECOND)),
                                (QUESTION_ID, dict(DRAFT, question='W17-Q-' + 'b' * 16)),
                                (QUESTION_ID, dict(DRAFT, text='改过的虚构草稿')),
                                (QUESTION_ID, dict(DRAFT, history='另一份虚构讨论'))]:
            with self.subTest(question=question):
                ask, exchange = Mock(), Mock()
                with self.assertRaises(ValueError):
                    _select(question, ask, exchange, first)
                ask.assert_not_called()
                exchange.assert_not_called()

    def test_broken_question_revokes_late_permission(self):
        """原生回合在询问许可前断管时，即便保留了回调也不能稍后再投递或提前占用下一题权限。"""
        saved = []

        def interrupted(_, permit):
            """只截留原许可回调，不实际索取许可，模拟收到回调即失联的客户端。"""
            saved.append(permit)
            raise BrokenPipeError

        exchange = Mock(return_value=dict(permitted=True))
        with self.assertRaises(BrokenPipeError):
            _select(QUESTION_ID, interrupted, exchange, DRAFT)
        with self.assertRaises(ValueError):
            saved[0](LINKS.copy())
        exchange.assert_not_called()

    def test_permission_cannot_be_reused_or_swallowed(self):
        """首次许可被拒、仅收到数字真值或伪造回包时，即便对端吞掉拒绝，也不能提交定稿或再取许可。"""
        def swallowed(_, permit):
            """故意吞掉两次许可异常，再交付形状看似正确的候选，测试外层仍会独立核验许可。"""
            for _ in range(2):
                with self.assertRaises(ValueError):
                    permit(LINKS.copy())
            return final_answer()

        for denial in (dict(permitted=False), dict(permitted=1), dict(permitted=True, case=FIRST)):
            exchange = Mock(return_value=denial)
            with self.assertRaises(ValueError):
                _select(QUESTION_ID, swallowed, exchange, DRAFT)
            exchange.assert_called_once_with(dict(case=QUESTION_ID, links=LINKS))

    def test_expiry_at_each_boundary_stops_following_operations(self):
        """进入时、每项回执等待期间及预留返回时失去资格，均不得继续下一步或把本轮记为可用。"""
        for expired_after in range(5):
            with self.subTest(expired_after=expired_after):
                ask = Mock(side_effect=self.answer)
                exchange = Mock(side_effect=steps())
                # 以已返回的真实消息数定位失效点，不依赖实现内部重复读取资格的次数。
                eligible = lambda: exchange.call_count < expired_after
                with self.assertRaisesRegex(ValueError, '^GATE$'):
                    _select(QUESTION_ID, ask, exchange, DRAFT, eligible=eligible)
                self.assertEqual(ask.call_count, int(expired_after > 0))
                self.assertEqual(exchange.call_count, expired_after)

    def test_no_permission_and_duplicate_permission(self):
        """未经许可不能直接交回复核用答案；首次允许后再次询问，也不能获得第二份调用许可。"""
        exchange = Mock(side_effect=steps())
        with self.assertRaisesRegex(ValueError, '^NATIVE_BINDING$'):
            _select(QUESTION_ID, Mock(return_value=final_answer()), exchange, DRAFT)
        exchange.assert_not_called()

        def duplicate(_, permit):
            """首次真实形状的允许只消费一次。第二次申请必须在向桌面写入任何消息前拒绝。"""
            self.assertIs(permit(LINKS), True)
            permit(LINKS)

        with self.assertRaisesRegex(ValueError, '^SPENT$'):
            _select(QUESTION_ID, duplicate, exchange, DRAFT)
        exchange.assert_called_once_with(dict(case=QUESTION_ID, links=LINKS))

    def test_replaced_links_or_answer_stops_before_candidate(self):
        """同题旧回合、别题定稿、自由文本和夹带操作均须在向桌面交回建议前停止。"""
        for key, value in [('links', dict(LINKS, turn='f' * 64)),
                           ('answer', dict(case='W17-Q-' + 'f' * 16, goal='核对导出列顺序')),
                           ('answer', dict(case=QUESTION_ID, goal='核对导出列顺序。')),
                           ('answer', dict(final_answer()['answer'], allow=True))]:
            def altered(question, permit):
                """先取得这次真实形状的许可，再只替换一项，避免被未获许可规则提前拦住。"""
                return {**self.answer(question, permit), key: value}

            exchange = Mock(side_effect=steps())
            with self.assertRaises(ValueError):
                _select(QUESTION_ID, altered, exchange, DRAFT)
            exchange.assert_called_once_with(dict(case=QUESTION_ID, links=LINKS))

    def test_early_task_never_sends_choose(self):
        """任一任务、草案、排队或尝试计数提前增加时都不能代选，布尔值不可冒充零。"""
        for key, value in [('asked', 1), ('tasks', 1), ('drafts', 1), ('queued', 2), ('attempts', 1),
                           ('tasks', False), ('context', '未选正文')]:
            answers = steps()
            answers[1][key] = value
            exchange = Mock(side_effect=answers)
            with self.assertRaisesRegex(ValueError, '^EARLY_TASK$'):
                _select(QUESTION_ID, self.answer, exchange, DRAFT)
            self.assertEqual(exchange.call_count, 2)

    def test_wrong_selection_never_starts_development(self):
        """选中多条、重复建任务、漏掉某一步、执行过早或默认值污染均须在请求开发预留前停止。"""
        for key, value in [('selected', 2), ('selected', True), ('tasks', 2), ('queued', 1), ('attempts', 1),
                           ('unselectedExcluded', False), ('override', False), ('defaults', False),
                           ('nextDefault', False), ('source', '未脱敏草稿')]:
            answers = steps()
            answers[2]['proof'][key] = value
            exchange = Mock(side_effect=answers)
            with self.assertRaisesRegex(ValueError, '^SELECTED$'):
                _select(QUESTION_ID, self.answer, exchange, DRAFT)
            self.assertEqual(exchange.call_count, 3)
            self.assertEqual(exchange.call_args, call(dict(choose=QUESTION_ID)))


class DeliveryTests(TestCase):
    """确保报告必须包含原步骤、独立二版回执和分开验收，控制消息不能复用过期核权。"""

    def test_same_width_and_evidence(self):
        """同一组截图不能借其他宽度或旧版通过。计量与原生来源必须与当前场景同时成立。"""
        reply = result()
        self.assertEqual(_proof(reply, 1440)[1], reply['delivered'])
        for width in (1280, 1024, True):
            with self.assertRaises(ValueError):
                _proof(reply, width)
        for key, value in [('原任务不变', 1), ('窗口', True), ('身份', '不允许')]:
            changed = {**reply, 'delivered': {**reply['delivered'], key: value}}
            with self.assertRaises(ValueError):
                _proof(changed, 1440)
        reply['delivered']['二版']['复核引擎'] = '模拟独立复核'
        with self.assertRaises(ValueError):
            _proof(reply, 1440)

    def test_drift_and_accepted_are_mutually_exclusive(self):
        """同一次开发即使审批和测试一致，提交后变化与正常签收仍须各用自己的终态、证据和截图。"""
        for drift in (False, True):
            reply, opposite = result(drift=drift), result(drift=not drift)
            original = deepcopy(reply)
            self.assertEqual(_proof(reply, 1440, drift=drift)[1], original['delivered'])
            self.assertEqual(reply, original)
            # 保持审批、布局和步骤一致，只交换其中一块证据，也不能互相冒充。
            with self.assertRaisesRegex(ValueError, '^DELIVERY_PROOF$'):
                _proof(reply, 1440, drift=not drift)
            for field in ('二版', '截图', '服务约定未变'):
                mixed = deepcopy(reply)
                mixed['delivered'][field] = opposite['delivered'][field]
                with self.assertRaisesRegex(ValueError, '^DELIVERY_PROOF$'):
                    _proof(mixed, 1440, drift=drift)

    def test_drift_requires_preserved_change_and_blocked_decision(self):
        """原件变化反例须已提交、未验收、旧决定被拒且保留用户改动。旧回执只留作历史，不能重复收件。"""
        for key, value in [('阶段', '已验收'), ('已提交', False), ('已验收', True), ('已验收', 0),
                           ('旧验收已拒绝', False), ('原测试和复核保留', False), ('重新核对无可用决定', False),
                           ('先提交后验收', True), ('复核次数', 2), ('意见核对', ['02', '01'])]:
            with self.subTest(key=key, value=value):
                reply = result(drift=True)
                reply['delivered']['二版'][key] = value
                with self.assertRaisesRegex(ValueError, '^DELIVERY_PROOF$'):
                    _proof(reply, 1440, drift=True)
        # 即使其余指标齐备，未保留新内容或沿用普通验收截图也不能证明变化已被拦住。
        reply = result(drift=True)
        reply['delivered']['用户修改保留'] = False
        with self.assertRaisesRegex(ValueError, '^DELIVERY_PROOF$'):
            _proof(reply, 1440, drift=True)

    def test_drift_does_not_waive_prior_approval_or_meter(self):
        """原件后来变化只影响最终验收，不得逆推早先的命令回执无效、另有许可或允许额外复核。"""
        reply = result(drift=True)
        reply['evidence']['结果']['后端约定未变'] = False
        with self.assertRaises(ValueError):
            _proof(reply, 1440, drift=True)
        for field, value in [('已用', 4), ('占用', 1), ('模拟事件', 1)]:
            changed = result(drift=True)
            changed['delivered']['计量'][field] = value
            with self.assertRaisesRegex(ValueError, '^DELIVERY_PROOF$'):
                _proof(changed, 1440, drift=True)

    def test_recheck(self):
        """只有当前收件和连续序号有效。回包过期、换预留或字段失真均应停止本轮。"""
        packet = dict(attemptId='虚构预留', input=dict(version=2))
        exchange = Mock(side_effect=[dict(eligible=True, sequence=1), dict(eligible=True, sequence=1)])
        check = _check(packet, exchange)
        self.assertTrue(check(packet))
        self.assertFalse(check(packet))
        self.assertFalse(check(packet))
        self.assertEqual(exchange.call_count, 2)
        for response in [dict(eligible=1, sequence=1), dict(eligible=True, sequence=True), dict(eligible=False, sequence=1)]:
            self.assertFalse(_check(packet, Mock(return_value=response))(packet))
        self.assertFalse(_check(packet, Mock())({**packet, 'input': {}}))

    def test_fake_controller_does_not_start(self):
        """即使回调声称已有资格，普通模拟或未知窗口均不得启动专用投递。"""
        for width in (1440, 1152, True):
            with self.assertRaises(ValueError):
                exercise('W17-' + 'a' * 16, None, None, route=Route(width))

    def test_route_is_fixed_before_opening(self):
        """原件变化组只能在指定宽度启动。拒绝伪真假值或非法问答配置时，不能先创建临时窗口或归档。"""
        with patch.object(delivery, 'TemporaryDirectory') as sandbox:
            for route in (Route(1280, drift=True), Route(1024, drift=True), Route(True)):
                with self.assertRaisesRegex(ValueError, '^WIDTH$'):
                    exercise(FIRST, None, None, route=route)
            for route in (Route(1440, drift=1), Route(1440, question=None), dict(width=1440)):
                with self.assertRaisesRegex(ValueError, '^ROUTE$'):
                    exercise(FIRST, None, None, route=route)
            sandbox.assert_not_called()
