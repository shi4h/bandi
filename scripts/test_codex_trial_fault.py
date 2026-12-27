"""仅以进程内事件和窗口管道模拟故障，禁止启动客户端、监听器或任何外部执行器。"""
from copy import deepcopy
from pathlib import Path
import queue
import unittest
from unittest.mock import Mock, patch

from . import codex_probe as c
from . import codex_task_trial as task
from . import codex_trial_fault as fault
from . import test_codex_task_trial as window
from .test_codex_trial import CHECKS, MODEL, native


OWNER = dict(threadId="虚构线程", turnId="虚构回合")
ITEM = dict(type="agentMessage", text="不可交付正文")


class LateEventTests(unittest.TestCase):
    """只有本次客户端的实际管道彻底结束，才可把先前终态交给窗口。"""

    def test_pipe_closed_once(self):
        """正常关闭只留一个结束标记。重复终态、解析失败、迟到审批和未退出读线程都不能通过。"""
        reader = Mock()
        reader.is_alive.return_value = False
        for event in ({"method":"turn/completed"}, {"id":1}, {"method":"invalid/response"}, None):
            incoming = queue.Queue()
            incoming.put(event)
            incoming.put(None)
            with self.assertRaisesRegex(ValueError, "LATE_EVENT"):
                c._finished_pipe(reader, incoming)
        incoming = queue.Queue()
        incoming.put(None)
        reader.is_alive.return_value = True
        with self.assertRaisesRegex(ValueError, "CLIENT_TIMEOUT"):
            c._finished_pipe(reader, incoming)
        reader.is_alive.return_value = False
        c._finished_pipe(reader, incoming)


def completion():
    """构造同一回合的一条完整助手消息及其终态，供错投与重复回执反例逐一修改。"""
    end = dict(threadId=OWNER["threadId"], turn=dict(id=OWNER["turnId"], status="completed", error=None, items=[]))
    return end, [("item/completed", dict(OWNER, item=ITEM.copy())), ("turn/completed", end)]


def rejection():
    """创建本机明确拒绝的两份独立错误副本，保留原生是否重试和本回合归属信息。"""
    message = c.encode(dict(error=dict(type="invalid_request_error", message=c.FAULT_MARK))).decode()
    error = dict(message=message, codexErrorInfo="other", additionalDetails=None, misalignment=None)
    turn = dict(id=OWNER["turnId"], status="failed", error=error, items=[])
    end = dict(threadId=OWNER["threadId"], turn=turn)
    notice = dict(OWNER, willRetry=False, error=deepcopy(error))
    return end, [("error", notice), ("turn/completed", end)]


class ResultTests(unittest.TestCase):
    """只有完整且唯一的本机拒绝证明才能把未知判为明确失败。"""

    def test_mode(self):
        """本机拒绝必须由进程内信号触发，普通回包即使含标记也不能替代该信号。"""
        end, events = completion()
        self.assertEqual(c._completed_result(end, events, False), ITEM["text"])
        with self.assertRaises(ValueError):
            c._completed_result(end, events, True)
        # 反向检查同一份拒绝事件，未发出本机拒绝时不得认可。
        end, events = rejection()
        self.assertIs(c._completed_result(end, events, True), c.REJECTED_TURN)
        with self.assertRaises(ValueError):
            c._completed_result(end, events, False)

    def test_scope_and_count(self):
        """跨线程、跨回合、缺失及重复消息都不能关联本次任务，不按最后一次消息覆盖。"""
        for make, rejected in ((completion, False), (rejection, True)):
            for field in ("threadId", "turnId"):
                end, events = make()
                events[0][1][field] = "其他身份"
                with self.assertRaises(ValueError):
                    c._completed_result(end, events, rejected)
            # 一条错误或完成通知只允许关联一个终态。
            end, events = make()
            for broken in (events[1:], events[:-1], events[:1]+events, events+events[-1:]):
                with self.assertRaises(ValueError):
                    c._completed_result(end, broken, rejected)

    def test_evidence(self):
        """错误码、固定拒绝标记、是否重试和两处错误信息都必须相符。"""
        for value in (True, 0, None):
            end, events = rejection()
            events[0][1]["willRetry"] = value
            with self.assertRaises(ValueError):
                c._confirmed_rejection(end, events)
        # 两处均为错误码或均缺少本机标记时，即使相互一致仍不能推断已明确拒绝。
        wrong = c.encode(dict(error=dict(type="server_error", message=c.FAULT_MARK))).decode()
        for change in (dict(message="连接中断"), dict(codexErrorInfo="serverOverloaded"), dict(message=wrong),
                       dict(message=c.FAULT_MARK), dict(additionalDetails="夹带"), dict(misalignment=0)):
            end, events = rejection()
            events[0][1]["error"].update(change)
            end["turn"]["error"].update(change)
            with self.assertRaises(ValueError):
                c._confirmed_rejection(end, events)
        end, events = rejection()
        events[0][1]["error"]["additionalDetails"] = "来自另一回合"
        with self.assertRaises(ValueError):
            c._confirmed_rejection(end, events)

    def test_partial_output(self):
        """拒绝出现开始、完成、散落增量或终态内助手正文；成功若同时含错误也不能认作可靠回执。"""
        end, events = rejection()
        for mixed in (("item/started", dict(OWNER, item=ITEM)), ("item/completed", dict(OWNER, item=ITEM)),
                      ("item/agentMessage/delta", dict(OWNER, delta=ITEM["text"]))):
            with self.assertRaises(ValueError):
                c._confirmed_rejection(end, [mixed]+events)
        # 终态里单独夹带正文不一定伴随 item 通知，必须独立检查。
        end["turn"]["items"] = [ITEM]
        with self.assertRaises(ValueError):
            c._confirmed_rejection(end, events)
        success, output = completion()
        with self.assertRaises(ValueError):
            c._completed_result(success, events[:1]+output, False)
        success["turn"]["error"] = end["turn"]["error"]
        with self.assertRaises(ValueError):
            c._completed_result(success, output, False)


class FaultTests(unittest.TestCase):
    """在内存中联通故障注入、严格事件解析、回执映射和窗口的唯一记录检查。"""

    def setUp(self):
        """封闭真实程序入口，仅用替身提供虚构窗口和七项合成消息，故障与任务控制走正式代码。"""
        self.enterContext(patch("subprocess.Popen", side_effect=AssertionError("禁止启动进程")))
        self.enterContext(patch.object(fault._Fault, "_controls", return_value=CHECKS.copy()))
        self.enterContext(patch.object(c, "context_items", side_effect=lambda rows, root:
                                       [rows[i] for i in (1, 2, 5, 6)]))
        # 只允许原生消息和窗口走内存管道，不允许退回普通投递入口。
        self.probe = self.enterContext(patch.object(c, "probe", side_effect=self.local))
        self.opened = self.enterContext(patch.object(task, "trial", side_effect=self.in_memory))
        self.state = "failed"
        self.receipts = []

    def local(self, _binary, model, prompt, inject):
        """模拟本机客户端收件。截断异常原样上抛，只有明确拒绝对象才构造本回合的失败事件。"""
        self.assertEqual(model, MODEL)
        signal = inject(native(prompt), Path("虚构临时目录"), "PRESET_虚构")
        self.assertIs(signal, c.REFUSE_REQUEST)
        return c._completed_result(*rejection(), True)

    def in_memory(self, binding, mode, invoke):
        """虚构窗口只读两帧，额外保留实际收到的回执，以核实未知状态未被改为失败。"""
        sample = window.task(mode)
        proc = window.pipe(dict(request=sample), dict(window=window.window(mode, self.state)))
        result = task._run(proc, dict(mode=mode), binding, sample, invoke)
        self.receipts.append(c.decode_object(proc.stdin.write.call_args_list[-1].args[0]))
        return result

    def test_failures(self):
        """明确拒绝和截断均无外部调用、无重试、无首版，但只有前者可作为已知失败。"""
        for kind, self.state in (("rejected", "failed"), ("truncated", "unknown")):
            run = fault._Fault(None, MODEL, kind)
            report = run.exercise()
            self.assertEqual(self.receipts[-1], dict(state=self.state))
            self.assertTrue(report["localOnly"] and report["ok"])
            # 报告不得把窗口次数当成外部次数，不能标记已交付或携带原始错误内容。
            self.assertEqual((report["localRequests"], report["externalRequests"]), (1, 0))
            self.assertIs(report["explicitClientFailure"], kind == "rejected")
            self.assertIs(report["truncatedBlocked"], kind == "truncated")
            self.assertEqual(report["window"], window.window("failed", self.state))
            self.assertNotIn(c.FAULT_MARK, str(report))
            # 已消费的资格即使窗口已结束也不能再次投递。
            with self.assertRaisesRegex(ValueError, "REPEATED"):
                run.exercise()
            self.assertIsNone(run._binding)
            self.assertIsNone(run._exchange)
        self.assertEqual((self.probe.call_count, self.opened.call_count), (2, 2))

    def test_truncated(self):
        """仅有开始帧时不得给客户端制造终态、消耗完成编号或凭其他错误证明已观察截断。"""
        seen = set()
        with self.assertRaisesRegex(ValueError, "TRUNCATED"):
            fault.trial._reply(fault._partial(MODEL), MODEL, seen)
        self.assertEqual(seen, set())
        # 普通解析失败仍进入窗口的待核实状态，但不能作为本次指定断流证明。
        self.state = "unknown"
        with patch.object(fault, "_partial", return_value=b""):
            with self.assertRaisesRegex(ValueError, "WINDOW_STATE"):
                fault._Fault(None, MODEL, "truncated").exercise()
        self.assertEqual(self.receipts, [dict(state="unknown")])

    def test_no_fallback(self):
        """假标记、异常退出与回调返回错误对象都不代表已获明确拒绝，任何直接投递也须失败。"""
        with self.assertRaisesRegex(ValueError, "LOCAL_ONLY"):
            fault._offline()
        with self.assertRaisesRegex(ValueError, "FAULT"):
            fault._Fault(None, MODEL, "其他故障")
        # 只读内存信号不能被 JSON 文字、普通失败对象或回合超时替换。
        self.state = "unknown"
        self.probe.side_effect = [c.FAULT_MARK, dict(state="failed"), TimeoutError("断流")]
        for _ in range(3):
            with self.assertRaisesRegex(ValueError, "WINDOW_STATE"):
                fault._Fault(None, MODEL, "rejected").exercise()
        self.assertEqual(self.receipts, [dict(state="unknown")]*3)

    def test_control_identity(self):
        """即使窗口直接收到序列化拒绝内容也不能判明确失败，专用标志亦不适用于其他任务。"""
        run = fault._Fault(None, MODEL, "rejected")
        run._prepare("failed")
        self.state = "unknown"
        for forged in (c.FAULT_MARK, rejection()[0]["turn"]["error"]["message"], dict(state="failed"),
                       c.REFUSE_REQUEST, "REJECTED_TURN"):
            self.in_memory(run._binding, "failed", Mock(return_value=forged))
        # 非故障任务无权用内部标识绕过自身业务回执。
        self.in_memory(run._binding, "normal", Mock(return_value=c.REJECTED_TURN))
        self.assertEqual(self.receipts, [dict(state="unknown")]*6)

    def test_unknown_not_failed(self):
        """窗口谎报断流后明确失败时，控制器不得认可，也不得为补证据重试。"""
        run = fault._Fault(None, MODEL, "truncated")
        with self.assertRaisesRegex(ValueError, "WINDOW_CHECK"):
            run.exercise()
        self.assertEqual((run.calls, self.probe.call_count), (1, 1))
        self.assertIsNone(run._binding)
        self.assertIsNone(run._exchange)
