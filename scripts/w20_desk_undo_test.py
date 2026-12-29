"""普通工作区反向决定的离线试验。所有客户端、审批面板和第三方收件均用本例新建的虚构对象。"""
from dataclasses import replace
from json import dumps
from unittest import TestCase
from unittest.mock import Mock, patch

from . import project_live as live
from . import test_project_live as sample
from . import w20_desk_undo as desk
from . import w20_ownership
from .test_project_trial import LINKS, RESERVED


UNDO, DECLINE = 'w20-desk-undo', 'w20-desk-decline'
PROGRESS = dict(frames=1, bytes=11)


def _frame(mode):
    """按两种实窗决策独立列出原件和审批结果。统一使用与内存流首帧相符的 11 字节可见进度。"""
    fields = dict(场景='T07', 原申请=1, 写入=1, 写入回执=1, 反向申请=1, 关联原写入=True, 静置毫秒=1200,
                  静置面板='待授权', 备注保留=True, 原尝试='已停止', 保留占用=0, 命令=0, 复核=0, 补发=0, 故障=None)
    if mode == UNDO:
        fields.update(分支='单独撤销', 反向批准=1, 反向拒绝=0, 反向领取=1, 反向回执=1, 撤销=1, 已写保留=False)
    else:
        fields.update(分支='拒绝撤销', 反向批准=0, 反向拒绝=1, 反向领取=0, 反向回执=0, 撤销=0, 已写保留=True)
    # 四张图反映页面流程。反向预览本身没有授权或写回能力。
    names = [fields['分支'] + tail for tail in ('-原申请-1280.png', '-写入成功-1280.png', '-预览静置-1280.png', '-终态-1280.png')]
    return dict(settled='stopped', frames=1, bytes=11, undo=fields, images=names, extra=0)


class DeskTests(TestCase):
    """复用原项目的内存分块接收器，持续核对授权、原生绑定、完整传输和终态拒绝，绝不定位实际程序。"""

    native = staticmethod(sample.LiveTests.native)

    def setUp(self):
        """先封闭真实配置、网络及进程，再建一个仅有一笔额度的开发通道。禁止启动任何独立复核。"""
        sample.LiveTests.setUp(self)
        self.enterContext(patch.object(w20_ownership, 'which', side_effect=AssertionError('禁止定位客户端')))
        self.enterContext(patch.object(w20_ownership, '_review', side_effect=AssertionError('禁止复核')))
        self.dev = live._prepare(self.config)
        self.http, self.size = sample.LiveTests.transfer(self, self.dev)
        self.prepare = self.enterContext(patch.object(live, '_prepare', return_value=self.dev))

    def _exercise(self, mode, final, *, permit=True):
        """只发一次预留、许可和进度确认。终端可为实窗回执或失联异常，异常时不提供第二个可用答复。"""
        self.channel.side_effect = [dict(begin=True, build='a'*64), RESERVED.copy(), dict(permitted=permit),
                                    dict(seq=1, tracking=True), final]
        return desk.run(mode, self.channel, self.config)

    def _success(self, mode):
        """比较完整脱敏报告与唯一虚构帧链，核实静置和审批没有新增题目、命令或复核请求。"""
        frame = _frame(mode)
        data = self._exercise(mode, frame)
        case, = self.dev.batch.cases
        target = dict(case=case, attemptId=RESERVED['reserved'])
        self.http.assert_called_once()
        self.sent.assert_not_called()
        # 同一次原生签收的关联保持不变。管道进度逐条给序号，结算才返回总帧数，不得拿同一字段替换。
        rows = [call.args[0] for call in self.channel.call_args_list]
        self.assertEqual(rows, [dict(scenario='workbench', mode=mode), dict(case=case), dict(target, links=LINKS),
                                dict(target, progress=dict(seq=1, bytes=11)),
                                dict(target, links=LINKS, answer=live.project.expected(case))])
        meter, = self.dev.relay.report['http']
        self.assertEqual(data, dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1,
                                   开发用量=20, 进度次数=1, 进度字节=11, 响应字节=self.size, 请求字节=meter['requestBytes'],
                                   耗时毫秒=meter['elapsedMs'], 费用=None, 额外窗口=0, 结果=frame['undo'], 截图=frame['images']))
        # 预留号、三份原生摘要及接收配置都不得通过证据进入用户记录。
        raw = dumps(data, ensure_ascii=False)
        for hidden in (case, RESERVED['reserved'], *LINKS.values(), self.config.token, self.config.base_url):
            self.assertNotIn(hidden, raw)

    def test_reverse(self):
        """允许撤销只产生一次新的独立领取和回执，撤销落账后原开发已停止。"""
        self._success(UNDO)

    def test_decline(self):
        """拒绝撤销必须保留已写差异，无反向回执和后续测试，原尝试仍有明确停止结果。"""
        self._success(DECLINE)

    def test_separate_failure(self):
        """第七候选反例仅在外层独立留档。即使开发已经完整收件，失联也不能改写成签收或申请自动重提。"""
        with self.assertRaisesRegex(ValueError, 'WINDOW_EXIT'):
            self._exercise(UNDO, ValueError('WINDOW_EXIT'))
        self.http.assert_called_once()
        self.assertEqual(self.channel.call_count, 5)
        self.assertEqual(self.dev.batch.consumed, set(self.dev.batch.cases))

    def test_no_other_route(self):
        """其他模式、缺许可目标、额外额度或不明确开始均不得接通实际开发。"""
        send = Mock()
        for mode in ('w20-block-undo', 'w20-undo', 'w20-desk-undo-local', 'w20-desk-decline ', None):
            with self.assertRaisesRegex(ValueError, 'SCENARIO'):
                desk.run(mode, send, self.config)
        for limit in (True, 0, 2):
            with self.assertRaisesRegex(ValueError, 'RELAY_LIMIT'):
                desk.run(UNDO, send, replace(self.config, limit=limit))
        send.assert_not_called()
        # 开始帧严格按已实装入口既有协议，不能夹带路径、备用程序或自动审批标记。
        for change in [dict(begin=1), dict(build='a'*63), dict(allow=True)]:
            send.return_value = {**dict(begin=True, build='a'*64), **change}
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                desk.run(DECLINE, send, self.config)
        self.prepare.assert_not_called()
        self.http.assert_not_called()

    def test_rejected_permission(self):
        """服务不授权本题时不允许借用后置撤销确认或预检答案。"""
        with self.assertRaisesRegex(ValueError, 'PERMISSION'):
            self._exercise(UNDO, _frame(UNDO), permit=False)
        self.http.assert_not_called()
        self.assertEqual(self.channel.call_count, 3)

    def test_wrong_progress(self):
        """同题总大小相同但回报的末帧与原收件不符，不能改用累计响应字节顶替。"""
        with self.assertRaisesRegex(ValueError, 'SETTLEMENT'):
            self._exercise(DECLINE, dict(_frame(DECLINE), bytes=12))
        self.http.assert_called_once()


class TerminalTests(TestCase):
    """只用合成字典破坏单项事实，禁止将旧工作台已撤销但仍未决的既有回执套用于普通工作区。"""

    def test_prior_fault(self):
        """预览即失联曾使待批操作失效。即便有人把外层结算写成 stopped，仍不能当作任一分支成功。"""
        for mode in (UNDO, DECLINE):
            frame = _frame(mode)
            frame['undo'].update(静置面板='已失效', 反向批准=0, 反向拒绝=0, 反向领取=0, 反向回执=0,
                                 撤销=0, 已写保留=True, 原尝试='待核实', 保留占用=1, 故障='预览即失联')
            self.assertRaisesRegex(ValueError, 'SETTLEMENT', desk._terminal, mode, frame, PROGRESS)

    def test_both_branches(self):
        """两组不能互换，静置不能跨越原服务期限，变权、回执缺失、用户备注变化和测试启动均独立阻断。"""
        for mode, other in ((UNDO, DECLINE), (DECLINE, UNDO)):
            self.assertRaises(ValueError, desk._terminal, mode, _frame(other), PROGRESS)
            frame = _frame(mode)
            frame['undo']['静置毫秒'] = 99999
            self.assertEqual(desk._terminal(mode, frame, PROGRESS)[0], frame['undo'])
            # 只改一项且其余均保持合法，分别覆盖多、缺、错和数字冒充布尔。
            for key, value in [('静置毫秒', 1199), ('静置毫秒', 100000), ('静置毫秒', True), ('关联原写入', 1),
                               ('原申请', True), ('写入回执', 0), ('备注保留', False), ('命令', 1), ('复核', 1),
                               ('补发', 1), ('反向申请', 2), ('原尝试', '待核实'), ('故障', '预览即失联'), ('原文', '虚构')]:
                changed = _frame(mode)
                changed['undo'][key] = value
                self.assertRaises(ValueError, desk._terminal, mode, changed, PROGRESS)
            for key in ('反向批准', '反向拒绝', '反向领取', '反向回执', '撤销', '已写保留'):
                changed = _frame(mode)
                changed['undo'][key] = _frame(other)['undo'][key]
                self.assertRaises(ValueError, desk._terminal, mode, changed, PROGRESS)
                del changed['undo'][key]
                self.assertRaises(ValueError, desk._terminal, mode, changed, PROGRESS)
            # 即便业务明细齐全，缺主服务结算、错图或同号额外窗口仍不足以验收。
            for patch in (dict(settled='unknown'), dict(settled='done'), dict(frames=True), dict(extra=False),
                          dict(images=frame['images'][::-1]), dict(review='reviewed')):
                self.assertRaises(ValueError, desk._terminal, mode, dict(frame, **patch), PROGRESS)
