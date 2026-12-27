"""用进程内报文和两个全新临时库演练四组记忆核对，不启动客户端或本机监听。"""
from contextlib import nullcontext
from io import BytesIO
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from . import codex_memory as m
from . import codex_probe as c
from .test_codex_context import TOOL_DIGEST, message as body_for
from . import codex_context as context


MARKER = "MEM-012345ABCDEF"
QUESTION = "本次明确选择的用户偏好标记是什么？没有选择时只回答“无”。"


def samples():
    """创建四份独立输入，取消、跨范围和撤销组都不带偏好。"""
    rows = {key: dict(rule=m.RULE, question=QUESTION, excerpts=[], memories=[]) for key in m.CASES}
    rows["confirm"]["memories"].append(dict(kind="preference", body=MARKER))
    return rows


def round_trip(line, change=None, *, sequential=False):
    """替换客户端进程。批量模式读虚构输入，逐次模式从两个全新库收件，可以在指定组注入单一异常。"""
    calls = []

    def local(_binary, model, prompt, inspect, memory):
        """校验四次同目标、原生记忆关闭；返回本轮唯一收件回执，禁止读写任何文件。"""
        if model != m.MODEL or memory != {"positive": False}:
            raise ValueError("PROFILE")
        root = Path("虚构目录"+str(len(calls)))
        body = body_for(root, prompt)
        # 先捕获调用次数，再模拟客户端向本机发送受影响的消息。
        calls.append(body)
        if change is not None:
            change(body, len(calls))
        response = inspect(body, root, "PRESET_012345ABCDEF")
        # 只取虚构回执里的随机文字核对归属，不把无用量的本机演练当成真实模型终态。
        end = json.loads(response.splitlines()[-2].removeprefix(b"data: "))
        return end["response"]["output"][0]["content"][0]["text"]

    with patch.object(context, "TOOL_DIGEST", TOOL_DIGEST), patch.object(c, "probe", side_effect=local):
        binary = Path("虚构客户端")
        return (m.session(binary) if sequential else m.report(binary, line)), calls


class MemoryTests(unittest.TestCase):
    """验证输入约束、环回收件、跨组隔离和失败脱敏，所有调用均停在内存边界。"""

    def test_counts(self):
        """按同一规则核对零、一、零及另一个范围的零，证据不出现正文、临时标识或路径。"""
        rows = samples()
        result, calls = round_trip(c.encode(rows)+b"\n")
        self.assertTrue(result["ok"])
        self.assertTrue(result["distinctThreads"] and result["distinctTurns"])
        self.assertEqual(result["memoryCounts"], [0, 1, 0, 0])
        self.assertEqual(result["externalRequests"], 0)
        self.assertEqual(len(calls), 4)
        # 逐组核对实际传给客户端的规范化消息和报告，避免只核对总数。
        for key, body in zip(m.CASES, calls):
            self.assertEqual(json.loads(body["input"][-1]["content"][0]["text"]), rows[key])
            case = result["cases"][key]
            self.assertEqual(case["memoryCount"], int(key == "confirm"))
            # 另一范围不能沿用原范围的归属，即使问题和可见偏好数恰好相同。
            self.assertEqual(case["scopeId"], "B" if key == "other" else "A")
            self.assertTrue(case["threadChecked"] and case["presetExcluded"])
        for value in (QUESTION, MARKER, "虚构目录", m.RULE, "PRESET_", "LOCAL_"):
            self.assertNotIn(value, str(result))

    def test_reject_before_launch(self):
        """未确认或已撤销的偏好、非本轮规则和附带资料，任一出现都应整批阻断。"""
        valid = samples()
        entries = valid["confirm"]["memories"]
        for key, patch_row in (
            ("cancel", {"memories": entries}), ("revoke", {"memories": entries}),
            ("other", {"memories": entries}), ("confirm", {"memories": entries*2}),
            ("confirm", {"memories": [dict(kind="experience", body=MARKER)]}),
            ("confirm", {"memories": [dict(kind="preference", body=MARKER.lower())]}),
            ("other", {"question": QUESTION+MARKER}), ("other", {"question": "另一个问题"}),
            ("cancel", {"rule": "非本轮规则"}), ("revoke", {"excerpts": [dict(number=1, text="夹带")]}),
            ("revoke", {"history": []}),
        ):
            rows = samples()
            rows[key].update(patch_row)
            result, calls = round_trip(c.encode(rows)+b"\n")
            self.assertFalse(result["ok"])
            self.assertEqual(calls, [])
        # 最后一组输入损坏时也不得先启动前三组；重复字段不能绕过撤销。
        line = c.encode(valid)+b"\n"
        # 四组同时改为同一问句也要拒绝，不能让本轮控制程序接受任意业务问题。
        changed = line.replace(QUESTION.encode(), "替代问题".encode())
        for invalid in (changed, line[:-1], line.replace(b'"rule":', b'"rule":"x","rule":', 1), b"\xff\n", b"{}\n"):
            result, calls = round_trip(invalid)
            self.assertEqual(result["stage"], "input")
            self.assertEqual(calls, [])

    def test_context_and_cache(self):
        """只修改跨范围样本，验证业务字段相同也不能容忍额外摘要、线程续接、上下文变化或缓存复用。"""
        for attack in ("preset", "marker", "context", "extra", "cache", "resume", "prompt", "raw"):
            def inject(body, index):
                """模拟第三个客户端夹入旧范围的内容，故障后不能继续运行第四次对照。"""
                if index != 3:
                    return
                if attack in {"preset", "marker", "context"}:
                    text = {"preset": "PRESET_012345ABCDEF", "marker": MARKER, "context": "额外说明"}[attack]
                    body["input"][1]["content"][0]["text"] += text
                elif attack == "extra":
                    body["input"].append(body["input"][1])
                # 复用同一缓存标识或声明续接，都不能作为新的独立上下文。
                elif attack == "cache":
                    body["prompt_cache_key"] = "虚构目录0"
                elif attack == "resume":
                    body["previous_response_id"] = "旧线程"
                # 即使解码后业务含义相同，客户端也不能擅自修改本次规范化消息。
                elif attack == "prompt":
                    body["input"][-1]["content"][0]["text"] += " "
                else:
                    # 运行时异常原文绝不能被拼入 stdout 或上报摘要。
                    raise ValueError(QUESTION+MARKER)

            result, calls = round_trip(c.encode(samples())+b"\n", inject)
            self.assertFalse(result["ok"])
            self.assertEqual(result["stage"], "other")
            self.assertEqual(len(calls), 3)
            # 错误输出只允许固定原因和安全阶段名。
            self.assertNotIn(MARKER, str(result))
            self.assertNotIn(QUESTION, str(result))

    def test_template(self):
        """不能把漏报缓存标识、替换工具或新增元数据的另一范围算作隔离通过。"""
        for key, change in (("metadata", {"extra":"不应出现"}), ("tools", ["被替换的工具"]), ("prompt_cache_key", None)):
            def replace(body, index):
                """仅改另一范围的报文，确认组结论不能替代当前组。"""
                if index == 3:
                    body[key] = change
            with self.subTest(key=key):
                result, calls = round_trip(c.encode(samples())+b"\n", replace)
                self.assertEqual(len(calls), 3)
                self.assertFalse(result["ok"])
                self.assertEqual(result["stage"], "other")

    def test_receipt(self):
        """故意错配随机回执或跳过收件检查，不能用其他轮次的静态答案代替本轮核验。"""
        def foreign(_binary, _model, prompt, inspect, _memory):
            """模拟原线程收到别题回执，即便本次投影正确也应停止。"""
            root = Path("虚构目录")
            inspect(body_for(root, prompt), root, "PRESET_012345ABCDEF")
            return "另一线程"

        for fake in (foreign, None):
            with patch.object(context, "TOOL_DIGEST", TOOL_DIGEST), patch.object(c, "probe", side_effect=fake, return_value="另一线程"):
                result = m.report(Path("虚构客户端"), c.encode(samples())+b"\n")
            self.assertEqual(result["error"], "LOCAL_REPLY")
            self.assertEqual(result["cases"], {})


class SessionTests(unittest.TestCase):
    """核对控制器与取样器逐次握手，只有上一组确认有效才可取下一组。"""

    def frames(self):
        """构造规范的收件帧及最终状态，返回独立字节串供定点替换。"""
        packets = samples()
        rows = [c.encode(dict(stage=key, packet=packets[key]))+b"\n" for key in m.CASES]
        return rows+[c.encode(dict(complete=True, deliveries=4, staleBlocked=True))+b"\n"]

    def test_handshake(self):
        """各组依次回执，不能提前发送下一组确认或用快照模式冒充逐次核验。"""
        rows = self.frames()
        source, sink = BytesIO(b"".join(rows)), BytesIO()
        controls = m._handshake(source, sink)
        expected = b""
        for index, key in enumerate(m.CASES):
            self.assertEqual(next(controls), samples()[key])
            self.assertEqual(source.tell(), sum(map(len, rows[:index+1])))
            # 收件控制权在调用者手中。要求下一组时才承认此前的这次交付。
            self.assertEqual(sink.getvalue(), expected)
            expected += c.encode(dict(stage=key, received=True))+b"\n"
        with self.assertRaises(StopIteration):
            next(controls)
        self.assertEqual(sink.getvalue(), expected)
        snapshot, _ = round_trip(c.encode(samples())+b"\n")
        self.assertNotIn("sequential", snapshot)

    def test_fail_closed(self):
        """第二次请求被拒时只能回执第一份，不再推动另一范围和撤销样本。"""
        rows = self.frames()
        source, sink = BytesIO(b"".join(rows)), BytesIO()
        with patch.object(m, "live_samples", return_value=nullcontext(m._handshake(source, sink))):
            result, calls = round_trip(None, lambda body,n: body.clear() if n == 2 else None, sequential=True)
        self.assertFalse(result["ok"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(result["stage"], "confirm")
        self.assertEqual(source.tell(), len(rows[0])+len(rows[1]))
        self.assertEqual(sink.getvalue(), c.encode(dict(stage="cancel", received=True))+b"\n")
        self.assertNotIn(MARKER, str(result))

    def test_bad_frames(self):
        """乱序、重复阶段、半行、未拦截旧快照和伪造交付数均不能生成成功证明。"""
        rows = self.frames()
        for index, wrong in [(0,rows[1]), (1,rows[0]), (1,rows[1][:-1]), (1,b'{"stage":"a","stage":"b"}\n'),
                             (4,rows[4].replace(b"4", b"4.0")), (4,rows[4].replace(b'true', b'false')), (4,b'')]:
            changed = rows.copy()
            changed[index] = wrong
            with self.subTest(index=index), self.assertRaises(ValueError):
                list(m._handshake(BytesIO(b"".join(changed)), BytesIO()))

    def test_new_databases(self):
        """实际启动隔离取样端，客户端仅用内存回包。校验时点、标记归属及进程关闭。"""
        result, calls = round_trip(None, sequential=True)
        self.assertTrue(result["ok"] and result["sequential"] and result["staleBlocked"])
        self.assertEqual((result["deliveries"],result["memoryCounts"]), (4,[0,1,0,0]))
        # 量取实际交给四个独立客户端替身的正文，只有确认组含有本次随机生成的偏好。
        received = [c.decode_object(body["input"][-1]["content"][0]["text"])["memories"] for body in calls]
        self.assertEqual(list(map(len,received)), [0,1,0,0])
        self.assertNotIn(received[1][0]["body"], str(result))


if __name__ == "__main__":
    unittest.main()
