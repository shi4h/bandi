"""同一普通工作区拒测控制器的闭环离线测试。复用内存传输样本，不定位本机客户端或真实配置。"""
from dataclasses import replace
from json import dumps
from unittest import TestCase
from unittest.mock import Mock, patch

from . import project_live as live
from . import test_project_live as sample
from . import w20_desk_refusal as desk
from . import w20_ownership
from .test_project_trial import LINKS, RESERVED


KEEP, UNDO, COMMAND = 'w20-refusal-keep', 'w20-refusal-undo', 'w20-refusal-command'
PROGRESS = dict(frames=1, bytes=11)


def _frame(mode):
    """独立逐项列出保留、另批撤销、重提命令的合法结果，分别覆盖真实窗口的三档宽度。"""
    name, width = {KEEP: ('拒测保留', 1440), UNDO: ('拒测后撤销', 1280), COMMAND: ('拒测后重提', 1024)}[mode]
    fields = dict(场景='T07', 分支=name, 宽度=width, 写入=1, 原命令拒绝=1, 原命令领取=0, 原命令回执=0,
                  原拒绝可查=True, 申请=2, 决定记录=3, 静置毫秒=1200, 新号待批=0, 旧号拒绝冲突=0, 新号批准=0,
                  领取=1, 实际回执=1, 关联原写入=True, 撤销=0, 命令=0, 命令退出码=None, 已写保留=True,
                  备注保留=True, 原尝试='已停止', 保留占用=0, 补样=0, 复核=0, 补发=0)
    if mode != KEEP:
        fields.update(申请=3, 决定记录=4, 新号待批=1, 旧号拒绝冲突=1, 新号批准=1, 领取=2, 实际回执=2)
    if mode == UNDO:
        fields.update(撤销=1, 已写保留=False)
    # 命令真正且仅执行一次的分支，原服务必须先送到已完成，再明确没有使用复核资格。
    steps = ('写入申请', '已写回执', '拒绝测试', '保留差异' if mode == KEEP else '另批静置', '终态')
    frame = dict(settled='stopped', frames=1, bytes=11, refusal=fields, images=[f'{name}-{s}-{width}.png' for s in steps], extra=0)
    if mode == COMMAND:
        fields.update(命令=1, 命令退出码=0, 原尝试='已完成')
        frame.update(settled='done', review='unused')
    return frame


class RefusalTests(TestCase):
    """沿原单题守卫验证许可和一次业务回报。失联后不向其他引擎或备用题尝试恢复。"""

    native = staticmethod(sample.LiveTests.native)

    def setUp(self):
        """锁定内存收发、单题额度及明确禁止复核的外部边界，不使用实际本机配置。"""
        sample.LiveTests.setUp(self)
        self.enterContext(patch.object(w20_ownership, 'which', side_effect=AssertionError('禁止定位客户端')))
        self.enterContext(patch.object(w20_ownership, '_review', side_effect=AssertionError('禁止复核')))
        self.dev = live._prepare(self.config)
        self.http, self.size = sample.LiveTests.transfer(self, self.dev)
        self.prepare = self.enterContext(patch.object(live, '_prepare', return_value=self.dev))

    def _exercise(self, mode, final, *, permit=True):
        """建一个首帧、一次预留及一次许可，再交回真实控制器的单条进度和本例合成结果。"""
        self.channel.side_effect = [dict(begin=True, build='a'*64), RESERVED.copy(), dict(permitted=permit),
                                    dict(seq=1, tracking=True), final]
        return desk.run(mode, self.channel, self.config)

    def _success(self, mode):
        """检查窗口帧顺序、唯一原生题目及全部脱敏计量，没有夹带关联号、凭据、外部答复或未批复核。"""
        frame = _frame(mode)
        data = self._exercise(mode, frame)
        case, = self.dev.batch.cases
        target = dict(case=case, attemptId=RESERVED['reserved'])
        self.http.assert_called_once()
        self.sent.assert_not_called()
        # 实际原生答复只在运行时可用，归档限固定字段。测试不允许外部全局配置兜底。
        rows = [call.args[0] for call in self.channel.call_args_list]
        self.assertEqual(rows, [dict(scenario='workbench', mode=mode), dict(case=case), dict(target, links=LINKS),
                                dict(target, progress=dict(seq=1, bytes=11)),
                                dict(target, links=LINKS, answer=live.project.expected(case))])
        meter, = self.dev.relay.report['http']
        self.assertEqual(data, dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1,
                                    开发用量=20, 进度次数=1, 进度字节=11, 响应字节=self.size, 请求字节=meter['requestBytes'],
                                    耗时毫秒=meter['elapsedMs'], 费用=None, 额外窗口=0, 结果=frame['refusal'], 截图=frame['images']))
        raw = dumps(data, ensure_ascii=False)
        for hidden in (case, RESERVED['reserved'], *LINKS.values(), self.config.token, self.config.base_url):
            self.assertNotIn(hidden, raw)

    def test_keep(self):
        """原拒绝不产生任何后续申请或命令。"""
        self._success(KEEP)

    def test_undo(self):
        """仅在原拒绝后的独立申请有领取及回执时确认撤销。"""
        self._success(UNDO)

    def test_command(self):
        """新命令通过只代表开发完成，未使用复核资格。"""
        self._success(COMMAND)

    def test_loss(self):
        """窗口失联保留单次消耗，不得借用新的命令许可重做原提议。"""
        with self.assertRaisesRegex(ValueError, 'WINDOW_EXIT'):
            self._exercise(COMMAND, ValueError('WINDOW_EXIT'))
        self.http.assert_called_once()
        self.assertEqual(self.dev.batch.consumed, set(self.dev.batch.cases))
        self.assertEqual(self.channel.call_count, 5)

    def test_limits(self):
        """旧模式、额外额度和未经确认的首帧不能开启真实投递。"""
        send = Mock()
        for mode in ('w20-desk-undo', 'w20-refusal-keep-local', None):
            self.assertRaises(ValueError, desk.run, mode, send, self.config)
        for limit in (True, 0, 2):
            self.assertRaises(ValueError, desk.run, KEEP, send, replace(self.config, limit=limit))
        send.assert_not_called()
        # 握手只接收预定两字段，禁止捎带批准或命令路径。
        for change in [dict(begin=1), dict(build='a'*63), dict(allow=True)]:
            send.return_value = {**dict(begin=True, build='a'*64), **change}
            self.assertRaises(ValueError, desk.run, UNDO, send, self.config)
        self.prepare.assert_not_called()
        self.http.assert_not_called()

    def test_rejected_permission(self):
        """首题许可拒绝则无业务收件，不得自动改选保留分支。"""
        with self.assertRaisesRegex(ValueError, 'PERMISSION'):
            self._exercise(COMMAND, _frame(COMMAND), permit=False)
        self.http.assert_not_called()
        self.assertEqual(self.channel.call_count, 3)


class TerminalTests(TestCase):
    """按单个字段变异拒绝错组、额外回执或用失联补齐审批。"""

    def test_wrong_frame(self):
        """同一次原生控制中不能换成未授权的另一项业务决定。"""
        for mode in (KEEP, UNDO, COMMAND):
            frame = _frame(mode)
            self.assertEqual(desk._terminal(mode, frame, PROGRESS), (frame['refusal'], frame['images']))
            for other in set((KEEP, UNDO, COMMAND)) - {mode}:
                self.assertRaises(ValueError, desk._terminal, mode, _frame(other), PROGRESS)
            # 旧回合状态、额外复核及未实际运行的退出码一律不能当作对应终态。
            for change in [dict(bytes=12), dict(settled='unknown'), dict(review='reviewed'), dict(extra=1),
                           dict(images=frame['images'][1:]), dict(frames=True), dict(text='虚构')]:
                self.assertRaises(ValueError, desk._terminal, mode, {**frame, **change}, PROGRESS)

    def test_wrong_facts(self):
        """数字和布尔严格区分。短于静置下限、保留占用、本次旧许可可用或漏记用量均不得通过。"""
        for mode in (KEEP, UNDO, COMMAND):
            for change in [dict(静置毫秒=1199), dict(静置毫秒=100000), dict(原命令拒绝=True), dict(关联原写入=1),
                           dict(原拒绝可查=False), dict(原命令回执=1), dict(命令退出码=False), dict(命令=2),
                           dict(审批正文='虚构'), dict(保留占用=1), dict(补样=1), dict(复核=1), dict(补发=1)]:
                frame = _frame(mode)
                frame['refusal'].update(change)
                self.assertRaises(ValueError, desk._terminal, mode, frame, PROGRESS)
