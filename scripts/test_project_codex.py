"""W17 仅用虚构模型和进程回执校验新版独立身份，不访问本机用户设置或联网。"""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from . import codex_probe as c
from . import project_codex as project
from .test_codex_trial import MODEL, response, wire


class NativeIdentityTest(TestCase):
    """旧问答程序与项目尝试分开识别，客户端请求也不能替换原生身份。"""

    def test_distinct_profiles(self):
        """保留旧版本与真实程序摘要的原配对，两版不得凭相同数字前缀混用。"""
        self.assertEqual(c.AGENT, "0.180.0")
        if sys.platform == 'darwin':
            self.assertEqual(c.BINARY, "80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c")
        else:
            self.assertEqual(c.BINARY, "1ced3037c27ab68bd7e53e7ef5801293fea743ec7474b6318d2788c8d0bbf9a2")
        self.assertEqual(c.QUESTION_CLIENT.digest, c.BINARY)
        self.assertEqual(project.CLIENT.version, "0.180.0-alpha.5.1")
        self.assertEqual(project.CLIENT.digest, "354298e06c4272b6e5413bfd0554bc8f35e7862bc0dabe432909948964751beb")
        for version in (c.AGENT, project.CLIENT.version + "0", "1" + project.CLIENT.version):
            self.assertFalse(project.CLIENT.matches("bandi_local_check/" + version + " (Windows)"))
        self.assertTrue(project.CLIENT.matches("bandi_local_check/" + project.CLIENT.version + " (Windows)"))

    def test_unverified_program_cannot_start(self):
        """用临时占位文件替代二进制，两条路径都应在创建子进程前停止。"""
        with TemporaryDirectory() as directory, patch.object(c.subprocess, "Popen") as launch:
            binary = Path(directory) / "codex.exe"
            binary.write_bytes(b"fixture")
            with self.assertRaisesRegex(ValueError, "BINARY_CHANGED"):
                c.launch(binary, Path(directory))
            with self.assertRaisesRegex(ValueError, "BINARY_CHANGED"):
                project.CLIENT.launch(binary, Path(directory))
            launch.assert_not_called()


class ProposalTest(TestCase):
    """每组只核实当前题的有限业务答案，补丁和命令完全由本机按原许可构造。"""

    def setUp(self):
        """只生成本轮的虚构题号，不接触用户的客户端、模型或历史记录。"""
        self.batch = project.Batch(Path("fixture.exe"), MODEL, 3)
        self.case = self.batch.cases[0]

    def test_projection(self):
        """每题只交付两条指定消息，不允许带入身份、原始上下文、路径、备注或缓存。"""
        self.assertEqual(len(set(self.batch.cases)), 3)
        packet = self.batch.approved[self.case]
        self.assertEqual(set(packet), {"input", "model", "store", "stream"})
        self.assertEqual([m["role"] for m in packet["input"]], ["developer", "user"])
        user = c.decode_object(packet["input"][1]["content"][0]["text"])
        self.assertEqual(user, {"case": self.case, "before": ["姓名", "电话", "房间"],
                                "required": ["姓名", "房间", "电话"]})
        for token in ("用户备注", "csv", "thread_id", "cache_key", "PRESET_", self.batch.cases[1]):
            self.assertNotIn(token, str(packet))
        with self.assertRaises(ValueError):
            project.Batch(Path("fixture.exe"), MODEL, 6)

    def test_single_draft(self):
        """选择单条定稿的问答只占本批首题。问答不得自建任务或夹带第二条草稿和审批动作。"""
        pair = project.Batch(Path("fixture.exe"), MODEL, 2, selection=True)
        prompt, task = pair.cases
        self.assertTrue(prompt.startswith("W17-Q-"))
        packet = pair.approved[prompt]
        user = c.decode_object(packet["input"][1]["content"][0]["text"])
        self.assertEqual(user, dict(case=prompt, question="请只给一条建议，核对导出列顺序。"))
        final = dict(case=prompt, goal="核对导出列顺序")
        self.assertEqual(project.candidate(c.encode(final).decode(), prompt), final)
        self.assertNotIn(prompt, str(pair.approved[task]))
        for answer in [dict(final, approved=True), dict(final, case=task), dict(final, goal="请立即执行")]:
            with self.assertRaises(ValueError):
                project.candidate(c.encode(answer).decode(), prompt)
        for invalid in (dict(selection=1), dict(login=True, selection=True)):
            with self.assertRaises(ValueError):
                project.Batch(Path("fixture.exe"), MODEL, 2, **invalid)

    def test_login_supplement(self):
        """接收只传最小进度、原要求和新题号。旧题或把“真”写成数字都不能作为接收证据。"""
        pair = project.Batch(Path("fixture.exe"), MODEL, 2, login=True)
        first, second = pair.cases
        projected = pair.approved[second]
        self.assertNotIn(first, str(projected))
        for blocked in ("订单", "分页", "备注", "csv", "线程号", "电话", "姓名", "用户目录"):
            self.assertNotIn(blocked, str(projected))
        expected = project.expected(second)
        self.assertEqual(expected["seconds"], 300)
        for row in (dict(expected, seconds=600), dict(expected, received=1), dict(expected, validAt300=True),
                    dict(expected, case=first), dict(expected, mode="send")):
            with self.assertRaises(ValueError):
                project.candidate(c.encode(row).decode(), second)

    def test_narrow_answer(self):
        """错题、改行、夹带授权、重复键、空结果和代码块均没有提议资格。"""
        expected = project.expected(self.case)
        text = c.encode(expected).decode()
        self.assertEqual(project.candidate(text, self.case), expected)
        invalid = [dict(expected, case=self.batch.cases[1]), dict(expected, columns=["姓名"]),
                   dict(expected, allow=True), dict(expected, test="shell")]
        for raw in [c.encode(obj).decode() for obj in invalid] + [
                "", text[:-1] + ',"test":"columns"}', "```" + text + "```", "已完成"]:
            with self.assertRaises(ValueError):
                project.candidate(raw, self.case)

    def test_unverified_clock_and_refusal(self):
        """未通过本批本机演练或资格刚被撤回时，拒绝转发，也不允许补发同一题。"""
        send = Mock()
        with self.assertRaisesRegex(ValueError, "NOT_READY"):
            self.batch.propose(self.case, lambda _: True, send)
        self.batch.prepared.add(self.case)
        with patch.object(c, "native_probe", side_effect=self.local), patch.object(self.batch, "_inspect", return_value={}):
            with self.assertRaisesRegex(ValueError, "PERMISSION"):
                self.batch.propose(self.case, lambda _: False, send)
            with self.assertRaisesRegex(ValueError, "NOT_READY"):
                self.batch.propose(self.case, lambda _: True, send)
        send.assert_not_called()

    def local(self, program, model, prompt, inspect):
        """用虚构进程回调检查重建的最小回执；实际原生模板仍由单独的本机环回联测核实。"""
        packet = inspect({}, Path("work"), "PRESET_00")
        self.assertNotIn(b"passthrough", packet)
        return self.final

    def test_native_answer_must_match(self):
        """中转完整终态和原生最终正文必须一致，即使失联也仅消费一次。"""
        send = Mock(return_value=wire(response(c.encode(project.expected(self.case)).decode())))
        self.batch.prepared.add(self.case)
        self.final = "改过的回执"
        with patch.object(c, "native_probe", side_effect=self.local), patch.object(self.batch, "_inspect", return_value={}):
            with self.assertRaisesRegex(ValueError, "FINAL_MISMATCH"):
                self.batch.propose(self.case, lambda _: True, send)
        send.assert_called_once_with(self.case, self.batch.approved[self.case])
