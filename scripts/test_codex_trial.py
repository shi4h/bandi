"""纯内存核验独立任务与记忆试验的准入、投影、响应和一次性约束，不启动任何进程。"""
from contextlib import nullcontext
from hashlib import sha256
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from . import codex_trial as trial
from . import codex_probe as c
from . import codex_task_trial as task
from . import test_codex_task_trial as window
from .test_codex_memory import MARKER, samples
from .test_codex_probe import fixture
from .test_codex_stream import events, wire
from .test_codex_trial_context import NESTED, trial_body


MODEL = "synthetic-target"
CHECKS = dict.fromkeys(("E01", "E02", "E03", "E04"), True)


def response(text="无", identity="resp_test"):
    """为单次助手回答构造独立的生命周期、正文增量及终态副本，便于单独篡改某一帧。"""
    rows = events()
    for i in (0, 1, -1):
        rows[i]["response"].update(model=MODEL, id=identity)
    # 从同一正文生成各层输出。保留原有用量明细及无关字段，核对后者未写入证据。
    rows[4]["delta"], rows[5]["delta"] = text[:1], text[1:]
    rows[6]["text"] = rows[7]["part"]["text"] = text
    rows[8]["item"]["content"][0]["text"] = text
    rows[-1]["response"]["output"][0]["content"][0]["text"] = text
    return rows


def native(prompt):
    """在七项虚构模板中绑定本次模型和业务题，保留独立线程、安装及回合标识。"""
    body = trial_body()
    meta = body["client_metadata"]
    details = c.decode_object(meta[NESTED])
    meta[NESTED] = c.encode(dict(details, model=MODEL)).decode()
    body["model"] = MODEL
    body["input"][-1]["content"][0]["text"] = prompt
    return body


class ProjectionTests(unittest.TestCase):
    """在进入回调前后逐个破坏投影与响应，避免误以为窗口返回正确就代表实际交付正确。"""

    def test_exact_payload(self):
        """只允许两条规定的消息，拒绝旧问答、路径、额外记忆和伪编号，不能剔除违规字段后照发。"""
        for stage in task.CASES:
            spec = dict(rule=task.RULE, **window.task(stage))
            packet = trial.projection(stage, spec, MODEL)
            self.assertEqual(set(packet), {"model", "stream", "store", "input"})
            self.assertEqual(packet["model"], MODEL)
            self.assertIs(packet["store"], False)
            self.assertIs(packet["stream"], True)
            # 逐字比较业务包，检查开发者指令没有被拼入用户输入或带出上一回合。
            developer, user = packet["input"]
            self.assertEqual((developer["role"], user["role"]), ("developer", "user"))
            self.assertEqual(developer["content"], [dict(type="input_text", text=task.RULE)])
            self.assertEqual(c.decode_object(user["content"][0]["text"]), window.task(stage))
            for extra in (dict(path="原件"), dict(question="旧题"), dict(memories=[]), dict(rule="换规则")):
                with self.assertRaises(ValueError):
                    trial.projection(stage, dict(spec, **extra), MODEL)
            spec["excerpts"][0]["number"] = True
            with self.assertRaises(ValueError):
                trial.projection(stage, spec, MODEL)

    def test_unselected_memory(self):
        """只有确认组能携带一条个人偏好，取消、跨范围和撤销均不得以同一题目为由带入。"""
        spec = dict(samples()["confirm"], rule=trial.preference.RULE)
        for stage in ("cancel", "other", "revoke", "normal"):
            with self.assertRaises((ValueError, KeyError)):
                trial.projection(stage, spec, MODEL)
        for changed in (dict(rule=trial.memory.RULE), dict(memories=[]), dict(extra=True), dict(question="旧题")):
            with self.assertRaises(ValueError):
                trial.projection("confirm", dict(spec, **changed), MODEL)

    def test_model_binding(self):
        """显式模型必须逐帧相符，终态不得漏报。拒绝无效流不应占用合规响应标识。"""
        seen = set()
        for index in (0, 1, -1):
            rows = response()
            rows[index]["response"]["model"] = "other-target"
            with self.assertRaisesRegex(ValueError, "RESPONSE_MODEL"):
                trial._reply(wire(rows), MODEL, seen)
        rows = response()
        del rows[-1]["response"]["model"]
        with self.assertRaisesRegex(ValueError, "RESPONSE_MODEL"):
            trial._reply(wire(rows), MODEL, seen)
        # 只有成功终态才能登记，后续题即使正文不同也不能重复使用该标识。
        self.assertEqual(seen, set())
        result = trial._reply(wire(response()) + b"data: [DONE]\n\n", MODEL, seen)
        self.assertEqual(result["text"], "无")
        self.assertEqual(result["usage"]["total_tokens"], 20)
        with self.assertRaisesRegex(ValueError, "RESPONSE_REUSE"):
            trial._reply(wire(response("另一题")), MODEL, seen)

    def test_incomplete_or_unsafe(self):
        """不允许凭正确模型补足截断、错误身份、额外动作、重复完成或超长流。"""
        changed, action = response(), response()
        changed[-1]["response"]["id"] = "resp_other"
        action[2]["item"]["type"] = "function_call"
        for data in (b"", "非字节", wire(response()[:-1]), wire(response()+response()[-1:]),
                     wire(changed), wire(action), b"x"*(trial.MAX_STREAM+1)):
            with self.assertRaises(ValueError):
                trial._reply(data, MODEL, set())

    def test_shared_context(self):
        """即使新业务问题不同，预检的根目录、线程、回合和安装标识也不得在后续样本中重复。"""
        first = ("线程甲", "回合甲", "安装甲")
        for reused in (None, *first):
            second = (reused or "线程乙", "回合乙", "安装乙")
            contexts = trial._Contexts(MODEL)
            with patch.object(trial.context, "trial_context", side_effect=[first, second]):
                contexts.observe({}, "目录甲")
                with self.assertRaisesRegex(ValueError, "CONTEXT_REUSE"):
                    contexts.observe({}, "目录乙" if reused else "目录甲")


class BatchTests(unittest.TestCase):
    """使用内存客户端、窗口管道和响应。控制器、逐阶段授权、终态解析及证据归并走实际代码。"""

    def setUp(self):
        """先封闭子进程和真实探针，任何反例都不得退回磁盘取样、实窗、真实程序或外部网络。"""
        self.enterContext(patch("subprocess.Popen", side_effect=AssertionError("禁止启动进程")))
        self.binary = Mock(read_bytes=Mock(return_value=b"test-only"))
        self.enterContext(patch.object(c, "BINARY", sha256(b"test-only").hexdigest()))
        self.probe = self.enterContext(patch.object(c, "probe", side_effect=self.local))
        # 仅将固定客户端模板摘要替换为合成位置，其他输入、策略和原生标识由正式核验器处理。
        self.enterContext(patch.object(c, "context_items", side_effect=lambda items, root:
                                       [items[i] for i in (1, 2, 5, 6)]))
        sources = fixture()[0]
        for key in ("A", "B"):
            sources[key].update(rule="只读回答", excerpts=[dict(number=1, text="DATA-"+key)])
        self.enterContext(patch.object(c, "fixtures", return_value=sources))
        # 每次取样都重建迭代器。预检与后续独立投递不能共用已经消耗的取样进度。
        self.pick = self.enterContext(patch.object(trial.memory, "live_samples",
                                      side_effect=lambda: nullcontext(iter(samples().values()))))
        self.window = self.enterContext(patch.object(task, "trial", side_effect=self.opened))
        self.exchange = Mock(side_effect=self.answer)

    def local(self, binary, model, prompt, inspect, memory=None):
        """按原生消息触发检查；只有预检阳性组故意夹带摘要。客户端返回从回送流中实际取出的正文。"""
        self.assertIs(binary, self.binary)
        self.assertEqual(model, MODEL)
        body = native(prompt)
        marker = (memory or {}).get("marker") or "PRESET_123456789ABC"
        if memory and memory.get("positive"):
            body["input"][1]["content"][0]["text"] += marker
        # 路径只充当内存身份，不创建或读取任何目录。未通过校验时不会有可用的回送流。
        raw = inspect(body, Path("虚构目录"+str(self.probe.call_count)), marker)
        end = c.decode_object(raw.splitlines()[-2].removeprefix(b"data: "))
        return end["response"]["output"][0]["content"][0]["text"]

    def opened(self, binding, mode, invoke, *, capture=False):
        """以两行内存响应替代独立窗口，实际走核对、确认投递、唯一回执及窗口结果校验。"""
        self.assertFalse(capture)
        task._fresh(binding)
        packet = window.task(mode)
        state = "failed" if mode == "failed" else "submitted"
        proc = window.pipe(dict(request=packet), dict(window=window.window(mode, state)))
        return task._run(proc, dict(mode=mode), binding, packet, invoke)

    def answer(self, stage, packet):
        """每个已核实样本只回送一份完整事件流，独立编号便于构造跨组重放。"""
        self.assertEqual(packet["model"], MODEL)
        if stage in task.CASES:
            text = c.encode(window.answer(stage)).decode()
        else:
            text = MARKER if stage == "confirm" else "无"
        return wire(response(text, "resp_"+stage))

    def batch(self, purpose="memory"):
        """每次构造全新验证器，模型和唯一回调固定在当前实例中。"""
        return trial.Trial(self.binary, MODEL, purpose, self.exchange)

    def test_task_cases(self):
        """三个窗口各用一份资格。明确缺据、首版和丢回执按不同条件核验，不能共享窗口结论。"""
        for mode in task.CASES:
            batch = self.batch("task")
            result = batch.run(mode)
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["localChecks"], CHECKS)
            self.assertEqual(result["localCases"], 8)
            # 对比窗口外的回调记录；窗口自己报告一次收件不能代替实际投递计数。
            self.exchange.assert_called_once()
            self.assertEqual(self.exchange.call_args.args[0], mode)
            self.assertEqual(result["cases"][mode]["exchanges"], 1)
            self.assertNotIn(window.SAMPLE, str(result))
            self.exchange.reset_mock()

    def test_sequential_once(self):
        """按真实时点交付偏好。最后一组预置已撤销值，回传报告的修改不能重新授权。"""
        batch = self.batch()
        report = batch.run()
        self.assertTrue(report["ok"], report)
        self.assertEqual(report["memory"]["memoryCounts"], [0, 1, 0, 0])
        self.assertEqual(tuple(call.args[0] for call in self.exchange.call_args_list), trial.memory.CASES)
        self.assertEqual(self.probe.call_args.args[-1], {"marker":MARKER})
        for secret in (MARKER, MODEL, "不应交付", "虚构目录"):
            self.assertNotIn(secret, str(report))
        # 修改外部副本和重复调用均不能覆盖内部统计，也不能使回调再次可用。
        report["cases"].clear()
        self.assertEqual(tuple(batch.report["cases"]), trial.memory.CASES)
        with self.assertRaisesRegex(ValueError, "REPEATED"):
            batch.run()
        self.assertEqual(self.exchange.call_count, 4)

    def test_reject_before_delivery(self):
        """缺失控制组、伪布尔和其他能力均不能补齐资格，首次失败也必须消耗本批。"""
        for checks in ({}, dict(CHECKS, E02=False), dict(CHECKS, E03=1), dict(CHECKS, E05=True)):
            batch = self.batch("task")
            with patch.object(batch, "_controls", return_value=checks):
                self.assertEqual(batch.run("normal")["blocked"], "CONTROL")
            with self.assertRaisesRegex(ValueError, "REPEATED"):
                batch.run("normal")
        with patch.object(c, "preflight", return_value=dict(P={}, A={}, memoryBlocked=True)):
            self.assertEqual(self.batch("task").run("lost")["blocked"], "PREFLIGHT")
        self.window.assert_not_called()
        self.exchange.assert_not_called()

    def test_strict_host_and_preflight(self):
        """宿主零写入和逐题预检不能依赖 Python 的宽松数字相等性，异常必须在打开窗口前阻断。"""
        host = c.host_controls()
        for patch_data in (dict(writtenBytes=False), dict(reverseRequestBlocked=1),
                           dict(blocked=[host["blocked"][0]]*5), dict(extra="夹带")):
            with patch.object(c, "host_controls", return_value=dict(host, **patch_data)):
                self.assertEqual(self.batch("task").run("normal")["blocked"], "CONTROL")
        # 预检 A 只有一项选区，布尔真、浮点数和整型 1 的业务含义不同。
        single = dict(selected=1, local=True, toolsDropped=3)
        control = dict(P=dict(single, selected=2), B=single, memoryBlocked=True)
        for change in (dict(selected=True), dict(selected=1.0), dict(local=1),
                       dict(toolsDropped=3.0), dict(extra="夹带")):
            with patch.object(c, "preflight", return_value=dict(control, A=dict(single, **change))):
                self.assertEqual(self.batch("task").run("normal")["blocked"], "PREFLIGHT")
        self.window.assert_not_called()
        self.exchange.assert_not_called()

    def test_strict_memory_boundaries(self):
        """只有逐时点交付全部合格才能认可记忆报告。本地预检和模型回执汇总都要拒绝同一批伪值。"""
        original = trial.preference.trial
        changes = (dict(ok=1), dict(verified=4.0), dict(deliveries=3), dict(memoryCounts=[False, True, 0, 0]),
                   dict(sequential=1), dict(staleBlocked=1), dict(extra="夹带"))
        for change in changes:
            # 保留完整取样与真实业务答案，只改变最终报告。拒绝原因不能是缺少调用或未提取确认值。
            def altered(invoke):
                """先完成四次虚构握手，再篡改单个字段，使拒绝只取决于汇总检查。"""
                result = original(invoke)
                self.assertTrue(result["ok"])
                return dict(result, **change)

            with patch.object(trial.preference, "trial", side_effect=altered):
                self.assertEqual(self.batch().run()["blocked"], "PREFLIGHT_MEMORY")
            self.exchange.assert_not_called()
            # 第二次让本地预检正常完成，仅改变外部组，不能因四次回调全部成功就忽略异常终帧。
            batch = self.batch()
            with patch.object(batch, "_controls", return_value=CHECKS), \
                    patch.object(trial.preference, "trial", side_effect=altered):
                self.assertEqual(batch.run()["blocked"], "MEMORY_CHECK")
                self.assertNotIn("memory", batch.report)
            self.assertEqual(self.exchange.call_count, 4)
            self.exchange.reset_mock()

    def test_expiry(self):
        """核实后即使只经过一次等待，墙钟回退、刚好超期或单调时间先到期都必须在请求前停下。"""
        for wall, elapsed in ((999, 0), (1120, 0), (1001, 120)):
            batch = self.batch()
            # 先通过启动检查，在本机核对原生消息时移动时钟，验证真正交付之前还有第二道检查。
            def delayed(*args):
                """保留原本机回执流程，只模拟接收客户端请求时已消耗的时间。"""
                clock.return_value = wall
                monotonic.return_value = elapsed
                return self.local(*args)

            with patch.object(batch, "_controls", return_value=CHECKS), \
                    patch.object(trial.time, "time", return_value=1000) as clock, \
                    patch.object(trial.time, "monotonic", return_value=0) as monotonic:
                self.probe.side_effect = delayed
                report = batch.run()
            self.assertFalse(report["ok"])
            self.assertEqual(report["cases"]["cancel"]["blocked"], "EXPIRED")
        self.exchange.assert_not_called()

    def test_hidden_inputs(self):
        """业务字段完全正确时，非业务位置的禁用标记和未确认偏好也必须挡在投递前。"""
        sample = trial._Sample("cancel", dict(samples()["cancel"], rule=trial.preference.RULE))
        for hidden in (MARKER, "mem-未知", "【模拟】何时上线？", "周三评审.md", "PRESET_ABC"):
            body = native(c.encode(sample.spec).decode())
            body["input"][3]["id"] = hidden
            with self.assertRaisesRegex(ValueError, "UNSELECTED|MEMORY_CONTEXT"):
                trial._Contexts(MODEL).inspect(body, Path("虚构目录"), "预置值", sample)

    def test_missing_case(self):
        """即使窗口声称成功也必须核对实际所属投递组，不能跳过确认或凭其他批次计数补齐。"""
        self.window.side_effect = None
        self.window.return_value = window.window("normal", "submitted")
        self.assertEqual(self.batch("task").run("normal")["blocked"], "ORDER")
        self.exchange.assert_not_called()
        # 记忆对照已通过，但本次投递缺最后一组，禁止用预检结果替代撤销后新题。
        rows = list(samples().values())
        self.pick.side_effect = [nullcontext(iter(rows)), nullcontext(iter(rows[:-1]))]
        report = self.batch().run()
        self.assertFalse(report["ok"])
        self.assertEqual(tuple(report["cases"]), ("cancel", "confirm", "other"))
        self.assertEqual(self.exchange.call_count, 3)

    def test_response_reuse(self):
        """第二组正文即使完全正确，也不能用第一组终态标识继续后三组。"""
        self.exchange.side_effect = [wire(response()), wire(response(MARKER))]
        result = self.batch().run()
        self.assertFalse(result["ok"])
        self.assertEqual(result["cases"]["confirm"]["blocked"], "RESPONSE_REUSE")
        self.assertEqual(self.exchange.call_count, 2)

    def test_duplicate_or_changed_client(self):
        """同一回合第二次收件不得触发重发，原生客户端改写返回文字也不能登记为已完成。"""
        for reason in ("REPEATED", "RELAY_TEXT"):
            def changed(*args):
                """先走一次真实投影和内存流式收件，再复现重复收件或客户端篡改。"""
                self.local(*args)
                if reason == "REPEATED":
                    return self.local(*args)
                return "无。"

            self.probe.side_effect = changed
            batch = self.batch()
            with patch.object(batch, "_controls", return_value=CHECKS):
                report = batch.run()
            row = report["cases"]["cancel"]
            self.assertEqual(row["blocked"], reason)
            self.assertFalse(row["completed"])
            self.assertFalse(report["ok"])
            self.exchange.assert_called_once()
            self.exchange.reset_mock()

    def test_stops_on_error(self):
        """业务错答、回执模型变化和未知异常均消费当前机会，报告不得输出异常原文或继续下一组。"""
        mismatch = response()
        mismatch[-1]["response"]["model"] = "other"
        for outcome, reason in ((wire(response(MARKER)), "TRIAL_REPLY"), (wire(mismatch), "RESPONSE_MODEL"),
                                (ValueError("虚构敏感信息"), "CHECK_FAILED")):
            self.exchange.side_effect = [outcome]
            result = self.batch().run()
            self.assertFalse(result["ok"])
            self.assertEqual(result["cases"]["cancel"]["blocked"], reason)
            self.assertNotIn("虚构敏感信息", str(result))
            self.exchange.assert_called_once()
            self.exchange.reset_mock()
