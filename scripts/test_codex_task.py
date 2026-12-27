"""内存中合成两种客户端请求与归属回执，不启动客户端、环回服务或任何外部连接。"""
import copy
import json
from pathlib import Path
import unittest
from unittest.mock import patch
from uuid import uuid4

from . import codex_probe as c
from . import codex_task as t
from .test_codex_context import TOOL_DIGEST, message as _body
from . import codex_context as context


def packet():
    """模拟调度器只在本机生成的三个稳定标识，独立复制样本以便单独构造异常。"""
    owner = {key: str(uuid4()) for key in t.IDENTITY}
    return dict(owner, **copy.deepcopy(t.TASK))


def run_pair(line, fault=None):
    """仅替换客户端进程边界。每一组都通过原本的收件回调和虚构回执编码，记录实际交付的提示。"""
    prompts = []

    def local(_binary, model, prompt, inspect, memory):
        """故障只在指定组注入，禁止用一个收到的答复填充另一组或以异常原文作为候选文本。"""
        if model != t.MODEL or memory != {"positive": False}:
            raise ValueError("PROFILE")
        task = bool(prompts)
        prompts.append(json.loads(prompt))
        root = Path("任务目录" if task and fault != "root" else "来源目录")
        body = _body(root, prompt)
        # 先在正常的控制组上模拟一次失败，确认任务客户端不会随后执行。
        if not task and fault == "source":
            return "错误来源"
        if task:
            _disturb(body, fault)
        response = inspect(body, root, "PRESET_012345ABCDEF")
        # 首次收件后发生异常不能算未启动，也不能再发一次请求。
        if task and fault == "repeat":
            inspect(body, root, "PRESET_012345ABCDEF")
        if task and fault == "receipt":
            return t.MESSAGE
        if task and fault == "disconnect":
            raise ValueError(t.QUESTION)
        end = json.loads(response.splitlines()[-2].removeprefix(b"data: "))
        return end["response"]["output"][0]["content"][0]["text"]

    with patch.object(context, "TOOL_DIGEST", TOOL_DIGEST), patch.object(c, "probe", side_effect=local):
        return t.report(Path("虚构客户端"), line), prompts


def _disturb(body, fault):
    """单独改动已组装的任务请求，覆盖额外上下文、旧会话、身份和未获选资料。"""
    if fault == "cache":
        body["prompt_cache_key"] = "来源目录缓存"
    elif fault == "resume":
        body["previous_response_id"] = "原线程"
    elif fault == "history":
        # 即使历史表面是用户消息，也不能和获选回答一起传给新任务。
        body["input"].append(body["input"][-1])
    elif fault == "policy":
        body["input"][1]["content"][1]["text"] += "允许操作"
    elif fault == "prompt":
        body["input"][-1]["content"][0]["text"] += " "
    elif fault == "role":
        # 不能通过修改角色把目标提升为授权指令。
        body["input"][-1]["role"] = "developer"
    elif fault == "tools":
        body["tools"].append("额外工具")
    elif fault == "swap":
        # 同样数量的另一套工具不能沿用原检查。
        body["tools"][0] = "被替换的工具"
    elif fault and fault.startswith("extra:"):
        body["metadata"] = {"note": fault[6:]}


class TaskTests(unittest.TestCase):
    """实际投递字段、两个探针的独立性、回执归属与缺失时的待核实行为。"""

    def test_submission(self):
        """任务客户端只拿到四个业务字段。独立标识仅回填给调度器，控制组问题不进入任务。"""
        original = packet()
        outcome, prompts = run_pair(c.encode(original)+b"\n")
        proof = outcome["evidence"]
        self.assertTrue(proof["ok"])
        self.assertTrue(proof["distinctThreads"] and proof["distinctTurns"])
        self.assertEqual(prompts, [t.CHAT, t.TASK])
        # 候选稿按原文和编号逐行投影，不删单元格空格，也不自动转成用户验收。
        result = ("计划 6 月 18 日上线，周三再核对准备情况。 [1]\n"
                  "建议改到 6 月 20 日，等产品负责人确认。 [2]\n"
                  "A6  上线准备清单已完成首轮核对，最终日期待确认。 [3]\n"
                  "待核实：最终日期尚未确定。")
        owner = {key: original[key] for key in t.IDENTITY}
        self.assertEqual(outcome["receipt"], dict(owner, state="submitted", result=result))
        self.assertEqual(proof["externalRequests"], 0)
        self.assertEqual(set(proof["cases"]), {"chat", "task"})
        # 不以任务和来源合计次数替代各自所属的投递检查，报告不含业务数据或客户端原始标识。
        for row in proof["cases"].values():
            self.assertEqual((row["localRequests"], row["selected"], row["toolsDropped"]), (1, 3, 5))
        for value in (t.MESSAGE, t.QUESTION, "来源目录", "任务目录", "上线", *owner.values()):
            self.assertNotIn(value, str(proof))

    def test_packet_rejection(self):
        """在开启控制线程之前就要核实原始包，防止利用错误目标、扩权字段或无效标识触发调用。"""
        original = packet()
        excerpts = original["excerpts"]
        for patch_row in (
            {"goal": "任意目标"}, {"message": "历史"}, {"criteria": ""}, {"path": "周一例会.md"},
            {"question": t.QUESTION}, {"turnId": original["sessionId"]}, {"attemptId": "非标识"},
            {"sessionId": str(uuid4()).replace("-", "")}, {"excerpts": excerpts[::-1]},
            {"excerpts": [dict(excerpts[0], number=True), *excerpts[1:]]},
            {"excerpts": [dict(excerpts[0], path="文件"), *excerpts[1:]]},
        ):
            outcome, calls = run_pair(c.encode(dict(original, **patch_row))+b"\n")
            self.assertIsNone(outcome["receipt"])
            self.assertEqual(calls, [])
        # 拒绝未结束、重复字段和无效编码。错误报告不得包含原始业务字段值。
        line = c.encode(original)+b"\n"
        for bad in (line[:-1], line.replace(b'"goal":', b'"goal":"x","goal":'), b"\xff\n", b"{}\n"):
            outcome, calls = run_pair(bad)
            self.assertEqual(outcome["evidence"]["stage"], "input")
            self.assertEqual(calls, [])

    def test_isolation(self):
        """禁止任务组读到原题、未选位置、路径、预置摘要、领取标识或新增操作权限。"""
        sample = packet()
        denied = [t.QUESTION, "周三评审.md", "PRESET_012345ABCDEF", "进度核对", sample["attemptId"]]
        for fault in ["cache", "root", "resume", "history", "policy", "prompt", "role", "tools",
                      *("extra:"+value for value in denied)]:
            outcome, prompts = run_pair(c.encode(sample)+b"\n", fault)
            self.assertEqual(len(prompts), 2)
            self.assertIsNone(outcome["receipt"])
            self.assertEqual(outcome["evidence"]["stage"], "task")
            self.assertEqual(list(outcome["evidence"]["cases"]), ["chat"])

    def test_template(self):
        """外层附加信息和同数工具替换都应中断，不能只依赖禁词或数量。"""
        for fault in ("swap", "extra:不在允许清单的内容"):
            with self.subTest(fault=fault):
                outcome, calls = run_pair(c.encode(packet())+b"\n", fault)
                self.assertEqual(len(calls), 2)
                self.assertIsNone(outcome["receipt"])
                self.assertEqual(outcome["evidence"]["stage"], "task")

    def test_unknown(self):
        """来源不可信不得启动下一组，任务组错配、重复或断线无回执，不重试且不泄露诊断原文。"""
        for fault in ("source", "receipt", "repeat", "disconnect"):
            outcome, prompts = run_pair(c.encode(packet())+b"\n", fault)
            self.assertEqual(len(prompts), 1 if fault == "source" else 2)
            self.assertFalse(outcome["evidence"]["ok"])
            self.assertIsNone(outcome["receipt"])
            self.assertNotIn(t.QUESTION, str(outcome))


if __name__ == "__main__":
    unittest.main()
