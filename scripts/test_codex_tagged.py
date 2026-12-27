"""带题号的新聊天验收，只允许标准输入管道和临时虚构取样器，不启用模型客户端。"""
from contextlib import nullcontext
from io import BytesIO
import unittest
from unittest.mock import patch

from . import codex_memory as memory
from . import codex_memory_trial as pref
from . import codex_probe as c
from . import codex_trial as trial
from .test_codex_memory_trial import frames


def batch():
    """四组偏好选择与原样本一致，只有业务题号不同。终帧需分别证明聊天和题目都不重复。"""
    rows = frames()
    for i, row in enumerate(rows[:-1]):
        row["packet"]["question"] = f"虚构周报题 M-{i:012X}。" + memory.QUESTION
    rows[-1].update(distinctChats=4, distinctQuestions=4)
    return rows


def receive(rows, *, mix=False):
    """按实际回执逐次放行。可选地把第一组的正确空答案错投给跨范围组，检查题号能否识别。"""
    answers = []
    sink = BytesIO()
    source = BytesIO(b"".join(c.encode(row)+b"\n" for row in rows))

    def deliver(stage, spec):
        """每个模拟答案分别绑定自己收到的题号，不接受来自别组的客户端回执。"""
        actual = c.encode(pref.expected(spec)).decode()
        answers.append(actual)
        return answers[0] if mix and stage == "other" else actual

    with patch.object(memory, "live_samples", return_value=nullcontext(memory._handshake(source, sink, tagged=True))):
        result = pref.trial(deliver, tagged=True)
    return result, len(sink.getvalue().splitlines())


class TaggedTests(unittest.TestCase):
    """独立的两个本地范围与四个时点不因问句相似而共用答案、凭证或旧快照。"""

    def test_distinct(self):
        """四次当前题对应当前答复才可完成，三个空答案互换要在发出推进回执之前阻断。"""
        report, count = receive(batch())
        self.assertTrue(trial._memory_ok(report, tagged=True))
        self.assertFalse(trial._memory_ok(report))
        self.assertEqual(count, 4)
        mixed, count = receive(batch(), mix=True)
        self.assertFalse(mixed["ok"])
        self.assertEqual((mixed["verified"], count), (2, 2))

    def test_duplicates(self):
        """旧题、不同主题、带路径和重复编号都必须在本组模型入口外拦截。"""
        for invalid in (memory.QUESTION, "M-000000000001", "虚构周报题 M-00000000000a。"+memory.QUESTION,
                        batch()[0]["packet"]["question"], batch()[1]["packet"]["question"]+"文件名"):
            rows = batch()
            rows[1]["packet"]["question"] = invalid
            result, count = receive(rows)
            self.assertEqual((result["ok"], result["deliveries"], count), (False, 1, 1))

    def test_end_receipt(self):
        """旧的终帧可以证明旧顺序，不能证明本批聊天互异。数字冒充字段和多余正文也不接受。"""
        for patch_data in (dict(distinctChats=3), dict(distinctQuestions=4.0), dict(unknown="夹带")):
            rows = batch()
            rows[-1].update(patch_data)
            result, count = receive(rows)
            self.assertEqual((result["ok"], count), (False, 4))
            self.assertNotIn("distinctChats", result)

    def test_answer(self):
        """空选择也须答复本题。只接收两个规定字段，拒绝未确认标记、同名字段或额外动作。"""
        spec = dict(batch()[0]["packet"], rule=pref.TAGGED_RULE)
        answer = pref.expected(spec)
        valid = c.encode(answer).decode()
        pref.verify(spec, valid)
        for text in ("无", '{"sample":"其他",'+valid[1:], c.encode(dict(answer, value="其他")).decode(),
                     c.encode(dict(answer, action="写入")).decode(), valid+" "*180):
            with self.assertRaises(ValueError):
                pref.verify(spec, text)
        # 两组业务配置不能借用同一份问题。
        with self.assertRaises(ValueError):
            trial.projection("cancel", dict(spec, rule=pref.RULE), "local")

    def test_local_fixture(self):
        """用全新双库核对真实取样、旧快照拒绝和新聊天数量。答复只在内存生成。"""
        results = pref.trial(lambda stage, spec: c.encode(pref.expected(spec)).decode(), tagged=True)
        self.assertTrue(trial._memory_ok(results, tagged=True))
