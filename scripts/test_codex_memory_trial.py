"""MEM-02 逐时点问答的离线验收。仅取样器可启动独立双库，回答始终由内存函数提供。"""
from contextlib import nullcontext
from io import BytesIO
import unittest
from unittest.mock import patch

from . import codex_memory as memory
from . import codex_probe as c
from .codex_memory_trial import RULE, trial
from .test_codex_memory import MARKER, samples


def frames():
    """为反例创建四个虚构阶段和旧快照拒投凭证，允许逐帧改动后经过正式握手解析。"""
    batch = [dict(stage=stage, packet=packet) for stage, packet in samples().items()]
    return batch + [dict(complete=True, deliveries=4, staleBlocked=True)]


def stats(delivered, verified, ok=False):
    """只认可计数和布尔字段，防止异常原文、样本或回答被加入证据。"""
    return dict(ok=ok, deliveries=delivered, verified=verified, memoryCounts=[0, 1, 0, 0][:delivered],
                sequential=ok, staleBlocked=ok)


def ack(count):
    """按阶段数创建允许推进的回执前缀，答错的当前组不能被确认。"""
    return b"".join(c.encode(dict(stage=stage, received=True))+b"\n" for stage in memory.CASES[:count])


def run_memory(batch, replies=None):
    """模拟双向管道，仅在指定阶段替换助手回复，记录每次调用发生前的回执以检验时序。"""
    source = BytesIO(b"".join(c.encode(frame)+b"\n" for frame in batch))
    sink = BytesIO()
    calls = []

    def answer(stage, spec):
        """保留阶段和回执，不将真实组件用作替身，允许注入异常及篡改模拟。"""
        calls.append((stage, sink.getvalue()))
        if replies and stage in replies:
            value = replies[stage]
            return value(spec) if callable(value) else value
        return MARKER if stage == "confirm" else "无"

    # 只替换取样管道，严格字段、顺序、终帧校验与实际逐次收件流程保持一致。
    with patch.object(memory, "live_samples", return_value=nullcontext(memory._handshake(source, sink))):
        result = trial(answer)
    return result, calls, sink.getvalue()


class TrialTests(unittest.TestCase):
    """验证每组独立调用、原文验答、失败即停和最后的旧快照拒投凭证。"""

    def check_flow(self, actual, expected):
        """按真实成功组数核实管道回执与交付顺序，发现误重发或异常继续。"""
        result, calls, written = actual
        self.assertEqual(result, expected)
        stages = memory.CASES[:expected["deliveries"]]
        self.assertEqual(calls, [(stage, ack(index)) for index, stage in enumerate(stages)])
        self.assertEqual(written, ack(expected["verified"]))

    def test_exact_answers(self):
        """四组必须逐字匹配，拒绝泄漏上一轮标记、携带解释、空白和非文本。"""
        self.check_flow(run_memory(frames()), stats(4, 4, True))
        for index, invalid in enumerate((
            ["无。", None, MARKER, "没有", "无".encode()],
            ["无", MARKER.lower(), MARKER+"\n", " "+MARKER, "标记为"+MARKER, "MEM-000000000000"],
            [MARKER, "无 "+MARKER], [MARKER, "无\n"],
        )):
            # 已调用且答错的组计入交付，但不确认，也不允许推进到下一个阶段。
            for value in invalid:
                actual = run_memory(frames(), {memory.CASES[index]: value})
                self.check_flow(actual, stats(index+1, index))

    def test_callback_failure(self):
        """拒绝回调改动原样本及异常回传，防止误认可伪造偏好或记录隐私正文。"""
        def change(spec):
            """保留正确答案但改写投递样本，确保也能识别输入被改变。"""
            spec["memories"][0]["body"] = "MEM-000000000000"
            return MARKER

        def fail(_spec):
            """故意抛出含虚构正文的异常，检查脱敏边界。"""
            raise ValueError(memory.QUESTION+MARKER)

        for callback in (change, fail):
            self.check_flow(run_memory(frames(), {"confirm": callback}), stats(2, 1))

    def test_order_and_selection(self):
        """重放、错序和跨范围夹带必须在有问题的样本进入回调前停止。"""
        for stage in ("cancel", "confirm", "revoke"):
            batch = frames()
            batch[2]["stage"] = stage
            self.check_flow(run_memory(batch), stats(2, 2))
        # 空记忆时也必须校验问题、规则和资料，避免借其他字段夹带正文。
        for extra in (dict(memories=samples()["confirm"]["memories"]), dict(history=[]),
                      dict(question=memory.QUESTION+MARKER), dict(excerpts=[MARKER]), dict(rule=RULE)):
            batch = frames()
            batch[2]["packet"].update(extra)
            self.check_flow(run_memory(batch), stats(2, 2))

    def test_final_proof(self):
        """即便四次答复无误，缺少终帧、旧快照未阻断或重复投递也不能判通过。"""
        for extra in (dict(staleBlocked=False), dict(deliveries=5), dict(complete=False)):
            batch = frames()
            batch[-1].update(extra)
            self.check_flow(run_memory(batch), stats(4, 4))
        self.check_flow(run_memory(frames()[:-1]), stats(4, 4))
        self.check_flow(run_memory(frames()[:-1]+frames()[3:]), stats(4, 4))

    def test_two_fresh_databases(self):
        """从两个全新临时库逐步采样，在内存作答，确认仅规则改变且无其他输入通道。"""
        calls = []

        def answer(stage, spec):
            """仅按真实装配的选择返回正文，不提供任何外部调用能力。"""
            calls.append(stage)
            c.require(set(spec) == {"rule", "question", "excerpts", "memories"}, "FIELDS")
            c.require(spec["rule"] == RULE and "MEM-" not in RULE, "RULE")
            # 重新换回取样规则，沿用既有严格布局检查，防止用实际内容构造额外字段。
            memory._validate(stage, dict(spec, rule=memory.RULE))
            return spec["memories"][0]["body"] if spec["memories"] else "无"

        self.assertEqual(trial(answer), stats(4, 4, True))
        self.assertEqual(calls, list(memory.CASES))
