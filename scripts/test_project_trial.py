"""W17 窗口控制与取证边界的纯内存测试。只用合成字典，不读取实测报告、客户端或第三方配置。"""
from contextlib import nullcontext
from copy import deepcopy
from io import BytesIO
from pathlib import Path
from subprocess import TimeoutExpired
import unittest
from unittest.mock import MagicMock, Mock, patch

from . import codex_probe as c
from . import project_codex as project
from . import project_relay as transport
from . import project_trial as trial
from .test_codex_trial import MODEL, response, wire
from .test_project_relay import CONFIG


FIRST = "W17-0123456789abcdef"
SECOND = "W17-L-abcdef0123456789"
RESERVED = {"reserved": "11111111-1111-4111-8111-111111111111"}
FOLLOW = {"reserved": "22222222-2222-4222-8222-222222222222"}
LINKS = dict(thread="1" * 64, turn="2" * 64, installation="3" * 64)
LEAK = "禁止带入证据的虚构原文"
SIMULATED = "本机演练，无第三方传输凭证"
RELAYED = "第三方中转与本机 Codex"


def observation(write, command=None):
    """观察值依据文件、命令两个实际效果分别建立，待批与拒绝都不能产生启动记录或回执。"""
    writes, commands = int(write == "成功"), int(command == "成功")
    actions = [dict(类型="写入", 状态=write, 有回执=bool(writes), 退出码=None, 原写入回执及后态相符=None)]
    if command:
        actions.append(dict(类型="测试", 状态=command, 有回执=bool(commands), 退出码=0 if commands else None,
                            原写入回执及后态相符=True if commands else None))
    # 即使文件与命令都已成功，原步骤也尚未结算，不能把截图当作独立复核或交付验收。
    count = writes + commands
    return dict(写入=writes, 命令启动=commands, 命令正常退出=commands, 允许=count, 拒绝=int("已拒绝" in (write, command)),
                已领取=count, 回执=count, 已完成步骤=0, 下游未启动=1, 用户原备注保留=True, 后端约定未变=True, 动作=actions)


def window(scenario):
    """独立构造三组决定及对应截图，返回控制器看到的窗口数据，不预填来源或最终归档字段。"""
    title, width, result = {
        "deny-write": ("拒绝写入", 1024, observation("已拒绝")),
        "deny-command": ("拒绝命令", 1280, observation("成功", "已拒绝")),
        "allow-command": ("分别允许", 1440, observation("成功", "成功")),
    }[scenario]
    # 首笔被拒时根本没有命令申请，不以零值对象代替未发生的中间阶段。
    written = scenario != "deny-write"
    stages = ["写入申请", "写入回执", "命令申请", "最终结果"] if written else ["写入申请", "最终结果"]
    evidence = dict(场景=scenario, 宽度=width, 高度=900, 窗口=1, 原总览申请失效=True, 布局核对=True,
                    基线=observation("待授权"), 写入后=observation("成功") if written else None,
                    命令待批=observation("成功", "待授权") if written else None, 结果=result,
                    截图=[f"{title}-{label}-{width}.png" for label in stages])
    return dict(evidence=evidence, settled="done" if scenario == "allow-command" else "stopped")


def revision():
    """建立登录追加前后各自独立的观测和第二版本机六项检查，固定旧命令始终未执行。"""
    counts = dict(宽度=1280, 高度=900, 窗口=1, 写入=1, 命令启动=0, 命令正常退出=0, 回执=1, 允许=1, 拒绝=0,
                  用户原备注保留=True, 后端约定未变=True, 分页未变=True)
    before = dict(counts, 登录版本=1, 旧命令待批=True, 旧命令已失效=False,
                  截图=["登录-写入申请-1280.png", "登录-写入回执-1280.png", "登录-命令待批-1280.png"])
    after = dict(counts, 登录版本=2, 旧命令待批=False, 旧命令已失效=True, 截图=["登录-新版分工-1280.png", "登录-分页原状-1280.png"])
    # 到期秒与到期前一秒是两个不同事实；重发后也须分别核对新旧码。
    outcomes = [("login", "第 0 秒可登录"), ("wrong", "错误输入被拒绝"), ("before", "第 299 秒可登录"),
                ("expiry", "第 300 秒被拒绝"), ("after", "第 301 秒被拒绝"), ("resend", "重发后旧码失效，新码可登录")]
    checks = [dict(name=name, observed=value, passed=True) for name, value in outcomes]
    return dict(before=before, after=after, revision=dict(version=2, checks=checks, ordersUnchanged=True))


class EvidenceTests(unittest.TestCase):
    """校验跨语言窗口回执中的字段、类型、阶段和脱敏范围，所有破坏均发生在内存副本。"""

    def reject(self, callback, *args):
        """异常只能给出固定码，不能通过报错原文或附带上下文复制受限字段。"""
        with self.assertRaises(ValueError) as failure:
            callback(*args)
        self.assertRegex(str(failure.exception), r"^[A-Z_]+$")
        self.assertIsNone(failure.exception.__context__)

    def test_three_decisions(self):
        """三类原始窗口结果只补充正确的开发结算；不同的 JSON 字段顺序不改变同一业务事实。"""
        for scenario in ("deny-write", "deny-command", "allow-command"):
            data = window(scenario)
            expected = dict(deepcopy(data["evidence"]), 开发结算=data["settled"])
            self.assertEqual(trial._confirmed(scenario, data), expected)
            # 方法必须保留数字与布尔的区别，但不能强制不同语言的对象字段插入次序。
            result = data["evidence"]["结果"]
            data["evidence"]["结果"] = dict(reversed(list(result.items())))
            self.assertEqual(trial._confirmed(scenario, data), expected)

    def test_reject_unapproved_output_and_mixed_types(self):
        """逐层插入原文，篡改计数或用数字冒充真值。即使其他阶段正确，也不得形成已核实的结果。"""
        for path, value in [
            (("附带原文",), LEAK), (("settled",), "stopped"), (("evidence", "来源"), RELAYED),
            (("evidence", "窗口"), True), (("evidence", "布局核对"), 1), (("evidence", "原总览申请失效"), False),
            (("evidence", "基线", "原文"), LEAK), (("evidence", "写入后", "命令启动"), 1),
            (("evidence", "命令待批", "已领取"), 2), (("evidence", "结果", "下游未启动"), 0),
            (("evidence", "结果", "动作", 0, "路径"), LEAK), (("evidence", "结果", "动作", 1, "退出码"), False),
            (("evidence", "结果", "动作", 1, "原写入回执及后态相符"), False),
        ]:
            # 每组只改一项，避免上一次异常掩盖另一个未受保护的嵌套字段。
            data = window("allow-command")
            node = data
            for key in path[:-1]:
                node = node[key]
            # 即使未知键携带虚构原件，错误也只能返回约定码。
            node[path[-1]] = value
            self.reject(trial._confirmed, "allow-command", data)

    def test_screenshots_and_absent_steps(self):
        """禁止跨场景借图、重用单张截图或补造拒绝写入之后的命令时点。"""
        correct = window("deny-write")["evidence"]["截图"]
        for images in ([], correct * 2, correct[::-1], [correct[0]] * 2, ["../" + correct[0], correct[1]],
                       window("deny-command")["evidence"]["截图"]):
            # 即使文件总数一致，仍须检查每张图对应的场景、阶段、次序和尺寸。
            data = window("deny-write")
            data["evidence"]["截图"] = images
            self.reject(trial._confirmed, "deny-write", data)
        # 拒绝后没有后续动作，中间节点必须明确为空。
        for stage in ("写入后", "命令待批"):
            data = window("deny-write")
            data["evidence"][stage] = observation("已拒绝")
            self.reject(trial._confirmed, "deny-write", data)

    def test_login_timing_and_other_project(self):
        """确认旧许可已失效、B 未变化与六个第二版边界，拒绝以第一版、短信动作或虚假时间替代。"""
        trial._login_checks(revision())
        for part, changes in [
            ("before", dict(旧命令待批=False)), ("before", dict(命令启动=1)), ("before", dict(用户原备注保留=1)),
            ("after", dict(旧命令已失效=False)), ("after", dict(登录版本=1)), ("after", dict(分页未变=False)),
            ("after", dict(截图=revision()["before"]["截图"])), ("after", dict(接收正文=LEAK)),
            ("revision", dict(version=1)), ("revision", dict(ordersUnchanged=1)),
        ]:
            # 分别破坏最初写入、更新现场和汇总证明，不允许后一个阶段覆盖前一个阶段的矛盾。
            data = revision()
            data[part].update(changes)
            self.reject(trial._login_checks, data)
        # 同一轮即使已有五个成功观察，也不能借限时前的成功或重发文案补足其余位置。
        checks = revision()["revision"]["checks"]
        for wrong in (checks[:-1], checks + checks[:1], checks[:3] + checks[2:3] + checks[4:]):
            data = revision()
            data["revision"]["checks"] = wrong
            self.reject(trial._login_checks, data)
        # 逐项确认检查器返回的是真实布尔结论，不能由某一项的数值冒充通过。
        for index in range(6):
            data = revision()
            data["revision"]["checks"][index]["passed"] = 1
            self.reject(trial._login_checks, data)

    def test_archive_rejects_paths_links_and_non_images(self):
        """以虚构路径对象核对存档白名单、链接数和头标记，拒绝前不得打开任何输出文件。"""
        root, output = MagicMock(), MagicMock()
        directory = root.__truediv__.return_value
        directory.resolve.return_value = directory
        image = directory.__truediv__.return_value
        image.resolve.return_value = image
        # 名称异常不得进入文件读取逻辑；硬链接和伪造图像也不允许归档。
        name = "登录-分页原状-1280.png"
        self.reject(trial._archive, root, FIRST, ["../" + name], output)
        directory.__truediv__.assert_not_called()
        # 同名文件若有其他硬链接，也不能作为本轮独立生成的图。
        image.stat.return_value.st_nlink = 2
        self.reject(trial._archive, root, FIRST, [name], output)
        image.read_bytes.assert_not_called()
        # 合法文件名也不能让任意正文冒充受控窗口的截图。
        image.stat.return_value.st_nlink = 1
        image.read_bytes.return_value = LEAK.encode()
        self.reject(trial._archive, root, FIRST, [name], output)
        output.__truediv__.assert_not_called()
        # 只在内存模拟通过检查的图，核实最终打开模式不会截断上一组同名档案。
        image.read_bytes.return_value = b"\x89PNG\r\n\x1a\n"
        trial._archive(root, FIRST, [name], output)
        destination = output.__truediv__.return_value
        destination.open.assert_called_once_with("xb")
        destination.open.side_effect = FileExistsError
        with self.assertRaises(FileExistsError):
            trial._archive(root, FIRST, [name], output)


class DriverTests(unittest.TestCase):
    """以字节流模拟窗口的标准输入和输出，保留真实的解码、超时边界及结束后禁止迟到消息的检查。"""

    def setUp(self):
        """同时替换环境、程序解析与进程构造，避免测试依赖系统搜索路径、现有安装或用户目录。"""
        self.enterContext(patch("subprocess.Popen", side_effect=AssertionError("禁止启动进程")))
        self.enterContext(patch.object(trial, "os", Mock(name="synthetic")))
        trial.os.name = "nt"
        self.enterContext(patch.object(trial, "_environment", return_value={}))
        self.enterContext(patch.object(trial, "shutil", Mock()))
        # 不跨文件系统解析路径；程序对象只提供控制器所需的静态名称与内存句柄。
        binary = Mock(parents=())
        binary.name = "node.exe"
        self.enterContext(patch.object(trial, "Path", Mock())).return_value.resolve.return_value = binary
        self.launch = self.enterContext(patch.object(trial, "subprocess", Mock())).Popen

    def read(self, *rows):
        """回送一条或多条合成消息，只消费首条；控制器必须在退出之前核实没有重复消息。"""
        pipe = BytesIO(b"".join(c.encode(row) + b"\n" for row in rows))
        self.launch.return_value = Mock(stdin=BytesIO(), stdout=pipe, returncode=0)
        with trial._controller(None) as exchange:
            return exchange(dict(scenario="deny-write", case=FIRST))

    def test_error_redaction(self):
        """只允许固定阶段和合法行号进入诊断，不能输出控制器附加的路径、身份或原始断言。"""
        for line, suffix in ((23, "_23"), (True, ""), (5000, ""), (0, ""), (LEAK, "")):
            with self.assertRaises(ValueError) as caught:
                self.read(dict(failed="inspect", line=line, source=LEAK))
            self.assertEqual(str(caught.exception), "WINDOW_INSPECT" + suffix)

    def test_duplicate_reply_after_completion(self):
        """最后一份正常答复后如还有相同回执，整条通道都不能作为单次交付的证据。"""
        self.assertEqual(self.read(RESERVED), RESERVED)
        with self.assertRaisesRegex(ValueError, "^LATE_EVENT$"):
            self.read(RESERVED, RESERVED)

    def disconnected(self):
        """提供关闭时仍有未写完数据的虚构控制端，记录清理调用；不真正启动读线程、窗口或进程。"""
        process = self.launch.return_value
        process.returncode = 0
        process.stdin.close.side_effect = BrokenPipeError(LEAK)
        reader = self.enterContext(patch.object(trial, "threading", Mock())).Thread.return_value
        return process, reader

    def test_broken_close_still_reaps(self):
        """最后答复后若关闭输入时断管，拒绝归档且仍须回收进程、读线程与输出管道。"""
        process, reader = self.disconnected()
        with self.assertRaisesRegex(ValueError, "^WINDOW_INPUT$"):
            with trial._controller(None):
                pass
        process.wait.assert_called_once_with(timeout=12)
        reader.join.assert_called_once_with(timeout=3)
        process.stdout.close.assert_called_once_with()
        process.kill.assert_not_called()

    def test_rejected_handoff_survives_broken_close_and_timeout(self):
        """交接先被拒绝，关闭时再断管且等候超时。保留最初拒绝原因，终止范围只限本例驱动。"""
        process, reader = self.disconnected()
        trial.subprocess.TimeoutExpired = TimeoutExpired
        process.wait.side_effect = [TimeoutExpired("虚构驱动", 12), 0]
        process.stdin.write.side_effect = len
        # 只注入驱动允许输出的失败阶段和行号。多余的虚构原文不能进入最终错误，断管不能覆盖拒绝事实。
        queue = self.enterContext(patch.object(trial, "queue", Mock())).Queue.return_value
        queue.get.return_value = dict(failed="handoff", line=105, source=LEAK)
        with self.assertRaisesRegex(ValueError, "^WINDOW_HANDOFF_105$"):
            with trial._controller(None) as exchange:
                exchange(dict(opinion=dict(status="denied", attemptId=FOLLOW["reserved"])))
        # 终止后须再等进程实际结束，禁止仅发终止请求就丢弃读线程或补发另一份交接。
        process.kill.assert_called_once_with()
        self.assertEqual(process.wait.call_count, 2)
        reader.join.assert_called_once_with(timeout=3)
        process.stdout.close.assert_called_once_with()
        self.assertEqual(self.launch.call_count, 1)

    def test_failed_flush_does_not_send_again(self):
        """写入已抵达缓冲区但刷新失联时既不能重发，也不能让后续关闭的原始异常取代脱敏错误。"""
        process, reader = self.disconnected()
        process.stdin.write.side_effect = len
        process.stdin.flush.side_effect = BrokenPipeError(LEAK)
        with self.assertRaisesRegex(ValueError, "^WINDOW_INPUT$"):
            with trial._controller(None) as exchange:
                exchange(dict(scenario="deny-write", case=FIRST))
        process.stdin.write.assert_called_once()
        process.stdin.flush.assert_called_once()
        process.wait.assert_called_once_with(timeout=12)
        reader.join.assert_called_once_with(timeout=3)
        process.stdout.close.assert_called_once_with()

    def test_partial_frame_has_no_second_write(self):
        """写入部分消息后既不等待可疑成功答复，也不能把剩余字节另发成第二份命令。"""
        process, reader = self.disconnected()
        process.stdin.write.return_value = 1
        process.stdin.close.side_effect = None
        with self.assertRaisesRegex(ValueError, "^WINDOW_INPUT$"):
            with trial._controller(None) as exchange:
                exchange(dict(verify=True))
        process.stdin.write.assert_called_once()
        process.stdin.flush.assert_not_called()
        reader.join.assert_called_once_with(timeout=3)
        process.stdout.close.assert_called_once_with()

    def test_reader_start_failure_reaps_without_join(self):
        """驱动已创建但读取线程未启动时，仍须回收管道和进程，禁止等待一个从未运行的线程。"""
        process, reader = self.disconnected()
        reader.start.side_effect = RuntimeError("虚构读取失败")
        reader.ident = None
        with self.assertRaisesRegex(RuntimeError, "^虚构读取失败$"):
            with trial._controller(None):
                self.fail("读取线程启动失败时不得进入交换阶段")
        process.wait.assert_called_once_with(timeout=12)
        reader.join.assert_not_called()
        process.stdout.close.assert_called_once_with()


class ControlTests(unittest.TestCase):
    """仅替换真实窗口、原生客户端和传输边界，保留原审批核对、批次、来源与一次性逻辑。"""

    def setUp(self):
        """在任何测试进入控制器前封死外部连接和进程启动，临时路径也只用空的上下文替身。"""
        for target in ("subprocess.Popen", "socket.create_connection", "socket.getaddrinfo"):
            self.enterContext(patch(target, side_effect=AssertionError("禁止实际调用")))
        self.enterContext(patch.object(c, "native_probe", side_effect=AssertionError("禁止原生启动")))
        self.enterContext(patch.object(transport, "_connection", side_effect=AssertionError("禁止连接")))
        # 即使测试错选了来源也不能真的启动窗口、写文件或触碰已有报告。
        self.enterContext(patch.object(trial.tempfile, "TemporaryDirectory", return_value=nullcontext("synthetic")))
        self.exchange = Mock()
        self.controller = self.enterContext(patch.object(trial, "_controller", return_value=nullcontext(self.exchange)))
        self.archive = self.enterContext(patch.object(trial, "_archive"))

    def test_one_shot_and_owner(self):
        """一份预留不能二次核准，也不能把未获得许可或不属原生回合的答复交入审批。"""
        def candidate(case, permit):
            """模拟错误驱动忽略拒绝或回传另一线程，控制器须在第二次交换之前中止。"""
            permit(LINKS)
            if mode == "重复":
                permit(LINKS)
            return dict(links=LINKS if mode != "错投" else dict(LINKS, thread="4" * 64), answer=project.expected(case))

        for mode, allowed in (("重复", True), ("错投", True), ("拒绝", False), ("数字", 1)):
            exchange = Mock(return_value=dict(permitted=allowed))
            with self.subTest(mode=mode):
                with self.assertRaises(ValueError):
                    trial._round(FIRST, candidate, exchange, RESERVED)
                exchange.assert_called_once()

    def test_interrupted_round_cannot_acquire_permission_later(self):
        """开发或登录回合在登记前断管时，保存下来的许可回调不得重新触达原任务。"""
        saved = []

        def interrupted(_case, permit):
            """记录尚未使用的回调即断开，模拟原生服务在取得工作资格之前退出。"""
            saved.append(permit)
            raise BrokenPipeError

        with self.assertRaises(BrokenPipeError):
            trial._round(FIRST, interrupted, self.exchange, RESERVED)
        self.exchange.return_value = dict(permitted=True)
        with self.assertRaisesRegex(ValueError, "^SPENT$"):
            saved[0](LINKS)
        self.exchange.assert_not_called()

    def test_round_cannot_skip_permit_or_change_case(self):
        """即使提出的结果形状正确，也不能跳过原卡许可、传入其他预留或把另一题答复投到本题。"""
        plausible = Mock(return_value=dict(links=LINKS, answer=project.expected(FIRST)))
        for wrong in ({}, dict(RESERVED, raw=LEAK), dict(reserved="{" + RESERVED["reserved"] + "}")):
            with self.assertRaisesRegex(ValueError, "^RESERVATION$"):
                trial._round(FIRST, plausible, self.exchange, wrong)
        plausible.assert_not_called()
        # 收到提议端的成功报告却没有核对记录时，候选仍不得接入审批。
        with self.assertRaises(ValueError):
            trial._round(FIRST, plausible, self.exchange, RESERVED)
        self.exchange.assert_not_called()

        def switched(case, permit):
            """携带正确的原生关联和一次许可，但用另一题回执替换业务结果。"""
            self.assertTrue(permit(LINKS))
            return dict(links=LINKS, answer=project.expected(SECOND))

        self.exchange.return_value = dict(permitted=True)
        with self.assertRaisesRegex(ValueError, "^CANDIDATE$"):
            trial._round(FIRST, switched, self.exchange, RESERVED)
        self.exchange.assert_called_once()

    def test_simulation_cannot_archive_or_claim_transport(self):
        """本机回放只能留下模拟来源，无第三方用量。指定存档时应在建窗前拒绝。"""
        with self.assertRaisesRegex(ValueError, "^NO_SIMULATION_ARCHIVE$"):
            trial.exercise("deny-write", FIRST, trial._rehearsal, output=Path("fake"))
        with self.assertRaisesRegex(ValueError, "^NO_SIMULATION_ARCHIVE$"):
            trial.login((FIRST, SECOND), trial._rehearsal, output=Path("fake"))
        self.controller.assert_not_called()
        # 允许离线联调窗口流程；核验回放即使返回正确答案也没有第三方传输凭证。
        self.exchange.side_effect = [RESERVED, dict(permitted=True), window("deny-write")]
        result, usage = trial.exercise("deny-write", FIRST, trial._rehearsal)
        self.assertEqual(result["来源"], SIMULATED)
        self.assertIsNone(usage)
        self.archive.assert_not_called()

    def test_login_uses_two_distinct_reservations(self):
        """模拟接收回执也必须使用新的预留和追加题，且不能把身份或候选正文写进证据。"""
        self.exchange.side_effect = [RESERVED, dict(permitted=True), dict(pending=True),
                                     FOLLOW, dict(permitted=True), revision()]
        result, usage = trial.login((FIRST, SECOND), trial._rehearsal)
        self.assertEqual(result, dict(revision(), 来源=SIMULATED))
        self.assertEqual(usage, [None, None])
        # 按交接顺序核对两份许可的尝试号，第二题只能确认补充，不能复用原写入。
        messages = [call.args[0] for call in self.exchange.call_args_list]
        self.assertEqual(messages[0], dict(scenario="login-change", case=FIRST))
        self.assertEqual(messages[3], dict(next=SECOND))
        # 审批号只在管道两端关联，第二次确认不能带回原来的写入题或原预留。
        self.assertEqual([messages[i]["attemptId"] for i in (1, 4)], [RESERVED["reserved"], FOLLOW["reserved"]])
        self.assertTrue(messages[-1]["answer"]["received"])
        self.archive.assert_not_called()

    def test_login_rejects_downgrade_before_followup(self):
        """题型颠倒、旧命令未获确认或重复预留时，拒绝向第二份提议申请许可。"""
        for cases in ((SECOND, FIRST), (FIRST, FIRST), (SECOND, SECOND)):
            with self.assertRaisesRegex(ValueError, "^CASE$"):
                trial.login(cases, trial._rehearsal)
        self.controller.assert_not_called()
        # 不接受数值 1 冒充待批准，避免状态不明时仍把原任务交给第二个回合。
        for pending, expected in ((False, 3), (1, 3), (True, 4)):
            self.exchange.reset_mock()
            self.exchange.side_effect = [RESERVED, dict(permitted=True), dict(pending=pending), RESERVED]
            with self.assertRaises(ValueError):
                trial.login((FIRST, SECOND), trial._rehearsal)
            # 缺少待批确认就停在原卡；重号则必须停在核实新预留之后、批准第二题之前。
            self.assertEqual(self.exchange.call_count, expected)
        self.archive.assert_not_called()

    def approved(self, *, reverse=False):
        """在测试进程内构造原类型批次和中转，替换最后的原生运行与网络两步，只产出合成数据。"""
        batch = project.Batch(Path("synthetic.exe"), MODEL, 2, login=True)
        packets = batch.approved
        if reverse:
            packets = dict(reversed(list(packets.items())))
        relay = transport.Relay(CONFIG, packets, enabled=True)

        def native(case, exchange):
            """回放当前题的一次核实结果，保持业务验答与许可回调真实执行。"""
            links = {name: str(i + 3 * batch.cases.index(case)) * 64 for i, name in enumerate(LINKS, 1)}
            text, usage = exchange(links)
            return dict(links=links, answer=project.candidate(text, case), usage=usage)

        def send(target, token, body, row, deadline):
            """仅从已批准的题目重建合成 SSE，在内存返回唯一身份，不能向任何目标发出字节。"""
            case = batch.cases[row["index"] if not reverse else 1 - row["index"]]
            self.assertEqual(body, c.encode(batch.approved[case]))
            # 固定成功结构让上层真实流解析和业务验答执行，不能直接注入已验答标记。
            answer = c.encode(project.expected(case)).decode()
            raw = wire(response(answer, "resp_" + str(row["index"])))
            row.update(requestBytes=len(body), responseBytes=len(raw), status=200)
            return raw

        self.enterContext(patch.object(batch, "_run", side_effect=native))
        sent = self.enterContext(patch.object(transport, "_exchange", side_effect=send))
        for case in batch.cases:
            batch.preflight(case)
        return trial.ApprovedRun(batch, relay), sent

    def test_verified_source_and_spent_case(self):
        """用真实类型的两层核对检查来源分支，不将合成结果写入档案；重复题不能再接触传输。"""
        run, sent = self.approved()
        first = run.batch.cases[0]
        self.exchange.side_effect = [RESERVED, dict(permitted=True), window("allow-command")]
        evidence, usage = trial.exercise("allow-command", first, run, output=Path("fake"))
        # 证据来源与独立用量分别验证，避免由来源文字倒推出已发生的传播。
        self.assertEqual(evidence["来源"], RELAYED)
        self.assertEqual(usage["total_tokens"], 20)
        # 档案只接收固定图名，不能带入中转令牌、原生身份或原始消息。
        self.assertEqual(self.archive.call_args.args[2], evidence["截图"])
        for hidden in (CONFIG.token, CONFIG.base_url, first, RESERVED["reserved"], LINKS["thread"], MODEL):
            self.assertNotIn(hidden, str(evidence))
        # 即使对方重新表示允许，也不能第二次请求这道题。
        with self.assertRaisesRegex(ValueError, "^NOT_READY$"):
            run(first, lambda _: True)
        sent.assert_called_once()

    def test_transport_index_must_match_batch(self):
        """相同题目错排白名单后仍可返回合规流，但不能把其他登记序号的统计冒充本题证明。"""
        run, sent = self.approved(reverse=True)
        with self.assertRaisesRegex(ValueError, "^TRANSPORT$"):
            run(run.batch.cases[0], lambda _: True)
        sent.assert_called_once()
        self.archive.assert_not_called()

    def test_approved_login_has_two_separate_transfers(self):
        """以合成传输贯通两次独立接收和来源核对，截图只按原题归档，候选及身份均不进入结果。"""
        run, sent = self.approved()
        self.exchange.side_effect = [RESERVED, dict(permitted=True), dict(pending=True),
                                     FOLLOW, dict(permitted=True), revision()]
        result, usage = trial.login(run.batch.cases, run, output=Path("fake"))
        self.assertEqual(result, dict(revision(), 来源=RELAYED))
        # 两条传输与两组用量均须对应两份独立预留，不能从一次成功推算第二次投递。
        self.assertEqual([item["total_tokens"] for item in usage], [20, 20])
        self.assertEqual(sent.call_count, 2)
        self.assertEqual([row["index"] for row in run.relay.report["http"]], [0, 1])
        # 两次回合归属同一份本机工作，按第一次建窗时的目录合并五张截图。
        self.archive.assert_called_once()
        self.assertEqual(self.archive.call_args.args[1], run.batch.cases[0])
        self.assertEqual(self.archive.call_args.args[2], result["before"]["截图"] + result["after"]["截图"])

    def test_missing_transfer_or_wrong_source(self):
        """没有本题新传输的旧用量不能算作真实来源，伪装类型的回调也不能进入归档分支。"""
        run, sent = self.approved()
        with patch.object(run.batch, "propose", return_value=dict(usage=project.USAGE)):
            with self.assertRaisesRegex(ValueError, "^TRANSPORT$"):
                run(run.batch.cases[0], lambda _: True)
        sent.assert_not_called()
        # 模拟对象可以应答相同的方法名，但不能为真实传输或客户端建立来源证明。
        with self.assertRaisesRegex(ValueError, "^PROJECT_CHANNEL$"):
            trial.ApprovedRun(run.batch, Mock(spec=transport.Relay))
        with self.assertRaisesRegex(ValueError, "^NO_SIMULATION_ARCHIVE$"):
            trial.exercise("deny-write", FIRST, Mock(spec=trial.ApprovedRun), output=Path("fake"))
        self.controller.assert_not_called()
