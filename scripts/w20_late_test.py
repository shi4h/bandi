"""T12 单题迟到的离线控制协议。仅内存回执，不创建应用、客户端或外部请求。"""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from . import w20_late as late


class LateTrial(TestCase):
    """只替代网络、配置和启动程序，保留原生关联、原答题号、许可与传输计量核对。"""

    def setUp(self):
        """本次测试没有个人配置。模拟端只认可一个题号和一个原尝试，全部外部操作明确禁用。"""
        for name in ('socket.socket', 'subprocess.Popen', 'scripts.project_live.selected'):
            self.enterContext(patch(name, side_effect=AssertionError('禁止外部调用')))
        self.target = late.RelayConfig('虚构', '离线', '不可用', limit=1)
        self.begin = dict(begin=True, mode='w20-late', installed=True)
        self.case = 'W17-' + '1' * 16
        self.links = dict(thread='1' * 64, turn='2' * 64, installation='3' * 64)
        self.attempt = str(uuid4())
        self.allow = dict(permitted=True)
        self.answer = dict(case=self.case, columns=['姓名', '房间', '电话'], test='columns')
        self.window = dict(已核验后打断=True, 原管道首次交接=1, 服务关闭=True, 完成结算=0, 待核实=1, 占用=1, 启动=1,
                           已用=1, 审批=0, 重开=True, 原尝试一致=True, 重开新增启动=0, 自动补发=0, 额外窗口=0,
                           服务拒绝原因='已请求打断', 原帧已解析=True, 迟到未采纳=1, 重开原事件一致=True)
        self.row = dict(index=0, attempts=1, status=200, verified=True, requestBytes=310, responseBytes=481, elapsedMs=7)
        self.transport = dict(attempts=0, completed=0, http=[])
        self.usage = dict(total_tokens=17)
        self.propose = Mock(side_effect=self.respond)
        # 仅本地控制协议使用替代端，实际 ApprovedRun 的出站次数和结果身份检查保持原样。
        self.developer = object.__new__(late.trial.ApprovedRun)
        self.developer.batch = SimpleNamespace(cases=(self.case,), propose=self.propose)
        self.developer.relay = SimpleNamespace(report=self.transport)
        self.developer.recheck = Mock(return_value=True)
        self.prepare = self.enterContext(patch.object(late.live, '_prepare', return_value=self.developer))

    def respond(self, case, permit, send):
        """只在已收到唯一许可后模拟一份完整结果。禁止调用真实 send 或复用已核准原生关联。"""
        self.assertEqual(case, self.case)
        self.assertTrue(permit(self.links))
        self.assertEqual(self.transport['attempts'], 0)
        self.transport.update(attempts=1, completed=1, http=[self.row])
        return dict(answer=self.answer, links=self.links, usage=self.usage)

    def controller(self, outcome=None):
        """模拟四次原控制器交互；第一题仅准备、领取、核权，最后一步才出现首次本机交接。"""
        return Mock(side_effect=[self.begin, dict(reserved=self.attempt), self.allow,
                                 self.window if outcome is None else outcome])

    def test_only_once(self):
        """正常完整答复被本机拒收仍需保留实报计量。报告不得带身份、正文或实际拒绝原因推测。"""
        exchange = self.controller()
        result = late.run(exchange, self.target)
        self.prepare.assert_called_once_with(self.target)
        self.propose.assert_called_once()
        proof = dict(case=self.case, attemptId=self.attempt, links=self.links)
        self.assertEqual([call.args[0] for call in exchange.call_args_list], [
            dict(scenario='w20', mode='w20-late'), dict(case=self.case), proof, dict(proof, answer=self.answer)])
        self.assertEqual(result, dict(来源='已选第三方', 操作='脚本代点', 外发=1, HTTP状态=200, 请求字节=310,
                                      响应字节=481, 耗时毫秒=7, 实报Token=17, 费用=None, 原窗=self.window))

    def test_untrusted(self):
        """非当前安装、额外许可与缺失的安装握手不得消耗原生题号。"""
        for bad in [dict(self.begin, installed=False), dict(self.begin, begin=1), dict(self.begin, mode='w20-pair')]:
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                late.run(Mock(return_value=bad), self.target)
        for limit in [2, True]:
            with self.assertRaisesRegex(ValueError, 'RELAY_LIMIT'):
                late.run(self.controller(), late.RelayConfig('虚构', '离线', '不可用', limit=limit))
        self.prepare.assert_not_called()

    def test_permission(self):
        """缺许可、错布尔值与夹带附加决定均不得进入传输或本机交接。"""
        for self.allow in [dict(permitted=False), dict(permitted=1), dict(permitted=True, repeat=False)]:
            exchange = self.controller()
            with self.assertRaisesRegex(ValueError, 'PERMISSION'):
                late.run(exchange, self.target)
            self.assertEqual(exchange.call_count, 3)
            self.assertFalse(self.transport['attempts'])

    def test_bad_final(self):
        """错号、终态缺失或原凭据变化均不能作为有效交接。每个合成子例重新使用独立的内存台账。"""
        for change in ['case', 'verified', 'tokens', 'permission', 'extra']:
            self.transport.update(attempts=0, completed=0, http=[])
            self.row.update(verified=change != 'verified', attempts=True if change == 'extra' else 1)
            self.usage['total_tokens'] = None if change == 'tokens' else 17
            self.developer.recheck.return_value = change != 'permission'
            self.answer['case'] = 'W17-' + '9' * 16 if change == 'case' else self.case
            exchange = self.controller()
            with self.assertRaises(ValueError):
                late.run(exchange, self.target)
            self.assertEqual(exchange.call_count, 3)

    def test_unknown_no_repeat(self):
        """未见服务关闭或受理错回合均算失败，即使结果丢失也不重传。"""
        bad = [dict(self.window, **value) for value in [
            dict(服务关闭=False), dict(完成结算=1), dict(原管道首次交接=2), dict(占用=True),
            dict(服务拒绝原因='推测'), dict(原尝试一致=False), dict(重开新增启动=1), dict(审批=1),
            dict(原帧已解析=False), dict(迟到未采纳=2), dict(迟到未采纳=True), dict(重开原事件一致=False)]]
        # 旧档允许保留历史观察，不能把旧协议中未取得拒收原因的结果用于新一轮实装。
        old = {k: v for k, v in self.window.items() if k not in ('原帧已解析', '迟到未采纳', '重开原事件一致')}
        bad.append(dict(old, 服务拒绝原因=None))
        for answer in bad + [ValueError('WINDOW_EOF')]:
            self.transport.update(attempts=0, completed=0, http=[])
            self.propose.reset_mock()
            exchange = self.controller(answer)
            with self.assertRaisesRegex(ValueError, 'RECOVERY|WINDOW_EOF'):
                late.run(exchange, self.target)
            self.propose.assert_called_once()
            self.assertEqual(exchange.call_count, 4)
