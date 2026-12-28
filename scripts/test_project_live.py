"""W19 项目入口离线回归。程序定位、配置和传输均使用替身，真实控制器只处理虚构身份和试验库。"""
from contextlib import nullcontext
from dataclasses import replace
from email.message import Message
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from . import project_live as live
from . import project_relay as relay
from .test_codex_trial import MODEL, response, wire
from .test_project_relay import CONFIG
from .test_project_trial import LINKS, RESERVED, window


class LiveTests(TestCase):
    """从内存中提供单次目标，核对本人未同意、切换实例和受理后失联时的行为。"""

    def setUp(self):
        """构造仅能在本例使用的伪程序与空目录，禁止启动子进程、访问实际账号或打开业务库。"""
        self.enterContext(patch("subprocess.Popen", side_effect=AssertionError("禁止启动")))
        self.sent = self.enterContext(patch.object(relay, "_connection", side_effect=AssertionError("禁止外发")))
        self.config = replace(CONFIG, limit=1)
        self.selected = self.enterContext(patch.object(live, "selected", return_value=self.config))
        self.now = self.enterContext(patch.object(live, "monotonic", return_value=1))
        # 临时程序文件只用来核对本轮路径，不执行。原生收件另由虚构回合提供三个不同的关联摘要。
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.enterContext(patch.object(live.trial, "ROOT", root))
        stub = root / "试验.exe"
        stub.touch()
        self.which = self.enterContext(patch.object(live.shutil, "which", return_value=str(stub)))
        self.enterContext(patch.object(live.project.Batch, "_run", self.native))
        self.channel = Mock()
        self.controller = self.enterContext(patch.object(live.trial, "_controller", return_value=nullcontext(self.channel)))

    @staticmethod
    def native(batch, case, exchange):
        """只模拟客户端管道，保留原有单题消费、权限核实和发送前的目标重查。"""
        text, usage = exchange(LINKS)
        return dict(links=LINKS, answer=live.project.candidate(text, case), usage=usage)

    def test_cancel_before_reserving(self):
        """用户取消只产生一次本机核对，不能创建尝试或通过另一个自动化场景发送。"""
        self.channel.return_value = dict(canceled=True)
        run = live._prepare()
        self.assertEqual(live._window(run, "manual")["请求"], 0)
        self.channel.assert_called_once_with(dict(scenario="manual", case=run.batch.cases[0]))
        self.assertTrue(self.controller.call_args.kwargs["manual"])
        # 项目索引拒绝隐藏祖先，包括早期的 .smoke。所有新库只在独立的非隐藏临时目录中生成。
        root, = self.controller.call_args.args
        self.assertEqual(root.parent, live.trial.ROOT / "release")
        self.assertFalse(root.exists())
        self.assertEqual(run.batch.consumed, set())
        self.sent.assert_not_called()

    def test_configuration_changed_after_reservation(self):
        """切换地址、模型或账户时即使原生线程和原工作都已许可，也要停止且不能回退或重新消费原题。"""
        for change in (dict(base_url="https://other.invalid"), dict(model=MODEL+"-other"), dict(token="other")):
            self.selected.return_value = self.config
            run = live._prepare()
            self.selected.return_value = replace(self.config, **change)
            case, = run.batch.cases
            with self.assertRaisesRegex(ValueError, "PROJECT_REVOKED"):
                run(case, lambda _: True)
            self.assertEqual(run.relay.report["attempts"], 0)
            with self.assertRaisesRegex(ValueError, "NOT_READY"):
                run(case, lambda _: True)
        self.sent.assert_not_called()

    def transfer(self, run, *, advance=0, width=11):
        """用分块 HTTP 替身复用真实传输与候选解析；只推进本次内存时钟，不启动网络或客户端。"""
        case, = run.batch.cases
        answer = live.c.encode(live.project.expected(case)).decode()
        raw = wire(response(answer, 'response_project'))
        chunks = iter(raw[i:i+width] for i in range(0, len(raw), width))
        headers = Message()
        headers['Content-Type'] = 'text/event-stream'
        headers['Content-Length'] = str(len(raw))

        def read(limit):
            """分块时间由本例指定，空串只在完整回执之后返回，序号应跟随实际观察而非读取次数。"""
            self.now.return_value += advance
            piece = next(chunks, b'')
            self.assertLessEqual(len(piece), limit)
            return piece

        def exchange(*args):
            """只替代底层套接字，仍检查已许可原包、实际净字节以及仅本题的观察器。"""
            _, _, body, row, transfer = args
            self.assertEqual(body, live.c.encode(run.batch.approved[case]))
            row.update(requestBytes=len(body))
            peer = Mock(status=200, headers=headers, read1=read)
            return relay._read(peer, row, transfer.watch)

        sent = self.enterContext(patch.object(relay, '_exchange', side_effect=exchange))
        return sent, len(raw)

    def test_tracked_round(self):
        """同窗模式先核权，每条进度仅发尝试、题号和两个整数，短时密集分块与长流都不得刷屏。"""
        for interval, expected in ((0, 1), (0.25, 32)):
            run = live._prepare()
            case, = run.batch.cases
            sent, size = self.transfer(run, advance=interval)
            # 完成旧协议的许可和候选交付，只有中间新增回信，其余工序和计费依据不变。
            decisions = [dict(permitted=True)] + [dict(seq=i, tracking=True) for i in range(1, expected+1)]
            channel = Mock(side_effect=decisions + [dict(settled='done')])
            result, usage = live.tracked_round(run, channel, RESERVED)
            self.assertEqual((result, usage['total_tokens']), (dict(settled='done'), 20))
            owner = dict(case=case, attemptId=RESERVED['reserved'])
            frames = [call.args[0] for call in channel.call_args_list]
            self.assertEqual(frames[0], dict(owner, links=LINKS))
            self.assertEqual(frames[-1], dict(owner, links=LINKS, answer=live.project.expected(case)))
            # 限频不截断后续字节，也不能把传输成功、实际模型回答或凭据混入进度帧。
            self.assertEqual(frames[1:-1], [dict(owner, progress=dict(seq=i, bytes=i*11))
                                           for i in range(1, expected+1)])
            self.assertEqual(run.relay.report['http'][0]['responseBytes'], size)
            sent.assert_called_once()

    def test_stop_after_first_chunk(self):
        """只在第一块到达后明确停止，外部调用保持已消耗，候选不得送去审批或再次使用原题。"""
        run = live._prepare()
        sent, _ = self.transfer(run)
        self.channel.side_effect = [dict(permitted=True), dict(seq=1, tracking=False)]
        with self.assertRaisesRegex(ValueError, '^TRACKING_STOPPED$'):
            live.tracked_round(run, self.channel, RESERVED)
        row, = run.relay.report['http']
        self.assertEqual((row['responseBytes'], row['verified']), (11, False))
        # 只记录一份核权和第一条进度。原生重入也不得再发核权、提议或创建第二次中转。
        with self.assertRaisesRegex(ValueError, '^NOT_READY$'):
            live.tracked_round(run, self.channel, RESERVED)
        self.assertEqual(self.channel.call_count, 2)
        sent.assert_called_once()

    def test_unknown_progress_reply(self):
        """严格拒绝错序、布尔冒充数字、夹带指令和断管，均不能当作本人停止或成功回执。"""
        for wrong in (dict(seq=2, tracking=True), dict(seq=True, tracking=False), dict(seq=1, tracking=0),
                      dict(seq=1, tracking=False, action='越权'), BrokenPipeError(self.config.token)):
            run = live._prepare()
            sent, _ = self.transfer(run)
            channel = Mock(side_effect=[dict(permitted=True), wrong])
            with self.assertRaisesRegex(ValueError, '^RELAY_TRANSPORT$'):
                live.tracked_round(run, channel, RESERVED)
            self.assertEqual(channel.call_count, 2)
            self.assertEqual(run.relay.report['completed'], 0)
            sent.assert_called_once()

    def test_disconnected_during_transfer(self):
        """接到第一帧时断管，第二块即使已从连接读取也不能发送新观察或候选。"""
        run = live._prepare()
        sent, _ = self.transfer(run)
        self.channel.side_effect = [dict(permitted=True), dict(seq=1, tracking=True)]
        with self.assertRaisesRegex(ValueError, '^RELAY_TRANSPORT$'):
            live.tracked_round(run, self.channel, RESERVED, cancelled=lambda: self.channel.call_count >= 2)
        self.assertEqual(self.channel.call_count, 2)
        sent.assert_called_once()

    def test_no_watch_on_legacy_flow(self):
        """旧单题回执仍只经历一次许可与一次候选，不向未声明的窗口发送任何进度。"""
        run = live._prepare()
        sent, _ = self.transfer(run)
        self.channel.side_effect = [dict(permitted=True), dict(settled='done')]
        live.trial._round(run.batch.cases[0], run, self.channel, RESERVED)
        self.assertEqual(self.channel.call_count, 2)
        self.assertIsNone(sent.call_args.args[-1].watch)

    def test_expired_or_removed(self):
        """到时和程序入口消失都不能借此前预检的许可发送新内容。"""
        run = live._prepare()
        self.now.return_value += live.LIMIT
        with self.assertRaisesRegex(ValueError, "PROJECT_REVOKED"):
            run(run.batch.cases[0], lambda _: True)
        run = live._prepare()
        self.which.return_value = None
        with self.assertRaisesRegex(ValueError, "PROJECT_REVOKED"):
            run(run.batch.cases[0], lambda _: True)
        self.sent.assert_not_called()

    def test_verification_batch_keeps_target(self):
        """各档使用不同题号，切换中转或身份时必须在下一档副本启动前停下，不能借自动验收扩权。"""
        self.selected.return_value = replace(self.config, token="switched")
        with self.assertRaisesRegex(ValueError, "PROJECT_REVOKED"):
            live._prepare(self.config)
        self.controller.assert_not_called()
        self.sent.assert_not_called()

    def test_disconnected_permit(self):
        """本机受理后等待投递许可时失联，控制器不得自动换题、回退到演练或重启窗口。"""
        self.channel.side_effect = [RESERVED, BrokenPipeError()]
        run = live._prepare()
        with self.assertRaises(BrokenPipeError):
            live._window(run, "manual")
        self.assertEqual(self.channel.call_count, 2)
        self.assertEqual(run.batch.consumed, set(run.batch.cases))
        self.controller.assert_called_once()
        self.sent.assert_not_called()

    def test_redaction(self):
        """外层终止只允许固定错误码。含目标或凭据的任意错误不可成为公开诊断，也不能继续三档联测。"""
        self.selected.side_effect = ValueError(self.config.token)
        with patch("builtins.print") as output:
            self.assertEqual(live.main(["--verify"]), 1)
            self.assertNotIn(self.config.token, str(output.call_args))
        self.selected.assert_called_once()
        self.controller.assert_not_called()

    def test_dual_explicit_only(self):
        """附带多余参数不视为复核授权，任何客户端都不应因此启动或读取目标。"""
        with patch("builtins.print"), patch.object(live.delivery, "Reviewer") as reviewer:
            self.assertEqual(live.main(["--verify-dual", "--verify"]), 2)
            reviewer.assert_not_called()
        self.selected.assert_not_called()

    def test_dual_preflight_failure(self):
        """独立核验即使只是退出清理报错也不能重试或启动开发，不把异常中的私人信息带入日志。"""
        with patch("builtins.print") as output, patch.object(live.delivery, "Reviewer") as reviewer:
            reviewer.return_value.preflight.side_effect = PermissionError(self.config.token)
            self.assertEqual(live.main(["--verify-dual"]), 1)
            reviewer.return_value.preflight.assert_called_once()
            self.assertNotIn(self.config.token, str(output.call_args_list))
        self.controller.assert_not_called()
        self.selected.assert_called_once()

    def test_dual_projection(self):
        """核对本次虚构开发题、固定宽度和公开计数，原始资料和未列明的回执字段不进入输出。"""
        with patch("builtins.print") as output, patch.object(live.delivery, "Reviewer") as reviewer, \
                patch.object(live.delivery, "exercise") as exercise:
            reviewer.return_value.reports = [{"实报用量": {"totalTokens": n}} for n in (13, 17, 19)]
            exercise.return_value = {"开发用量": {"total_tokens": 31}, "其他": self.config.token}
            self.assertEqual(live.main(["--verify-dual"]), 0)
            # 用户只选定一题，后续独立核验不能复用开发引擎作为复核人或进入第二个场景。
            case, developer, actual = exercise.call_args.args
            self.assertEqual(developer.batch.cases[0], case)
            self.assertIs(actual, reviewer.return_value)
            self.assertEqual(exercise.call_args.kwargs, dict(route=live.delivery.Route(1280)))
            self.assertNotIn(self.config.token, str(output.call_args_list))
            self.assertIn("[13, 17, 19]", str(output.call_args))

    def test_summary(self):
        """实窗脚本代点和手动结算严格分开。缺少真实传输、用量错误或附带正文均不可当成交付凭证。"""
        usage = dict(total_tokens=12)
        transport = dict(attempts=1, completed=1, http=[dict(elapsedMs=10)])
        for scenario, (width, writes, commands) in live.trial.SCENARIOS.items():
            result = live._summary(scenario, window(scenario), usage, transport)
            self.assertEqual((result["宽度"], result["写入"], result["命令"]), (width, writes, commands))
            self.assertEqual(result["决定"], "脚本代点")
        self.assertEqual(live._summary("manual", dict(settled="done"), usage, transport)["决定"], "本人操作")
        for result in (dict(settled="done", text="额外正文"), dict(settled="unknown")):
            with self.assertRaisesRegex(ValueError, "SETTLEMENT"):
                live._summary("manual", result, usage, transport)
        for cost, proof in ((dict(total_tokens=True), transport), (usage, dict(transport, completed=0))):
            with self.assertRaisesRegex(ValueError, "TRANSPORT"):
                live._summary("manual", dict(settled="done"), cost, proof)
