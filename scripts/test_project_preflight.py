"""用虚构模板检查项目环回诊断。禁止创建客户端、连接中转或读取任何用户设置。"""
from pathlib import Path
from queue import Empty
from unittest import TestCase
from unittest.mock import patch

from . import codex_probe as c
from . import project_codex as project
from .project_preflight import diagnose
from .test_codex_context import message
from .test_codex_trial import MODEL, native


_BINARY = Path.cwd() / "虚构客户端.exe"
_ROOT = Path("虚构运行目录")


def _template(items, root):
    """成功分支仅替换虚构的静态模板摘要，保留原生消息、题号、只读策略和两层身份的实际核对。"""
    return [items[1], items[2], items[5], items[6]]


class PreflightTests(TestCase):
    """所有观察都经过项目的原预检，只能生成本机计数，不产生可再用的执行许可。"""

    def simulate(self, build, *, terminal_error=None):
        """以 build 构造本轮原生投递，终态可故意失效。任何结果都只准进入一次原生检查。"""
        def local(program, model, prompt, inspect):
            """测试替身核实项目客户端和唯一题号，返回同题合成答复，拒绝调用实际外发分支。"""
            self.assertEqual(program, (project.CLIENT, _BINARY))
            self.assertEqual(model, MODEL)
            case = c.decode_object(prompt)["question"]["case"]
            reply = inspect(build(prompt), _ROOT, "PRESET_0123456789abcdef")
            # 请求通过仍可能遇到收尾失败，必须以完整回执为准。
            self.assertIn(b"response.completed", reply)
            if terminal_error:
                raise terminal_error
            return c.encode(project.expected(case)).decode()

        with patch.object(c, "native_probe", side_effect=local) as call, patch.object(project.Batch, "propose") as send:
            result = diagnose(_BINARY, MODEL)
            call.assert_called_once()
            send.assert_not_called()
        return result

    def test_four_item_profile(self):
        """四项消息即使是已知本机模板，也不等于项目可用。只汇报实际缺项和工具所在位置。"""
        result = self.simulate(lambda prompt: dict(message(_ROOT, prompt), model=MODEL))
        self.assertEqual(result, dict(loopback=False, reason="PROFILE",
                                     shape=dict(inputs=4, topTools=5, inlineTools=0, missing=["text"],
                                                changed=["parallel_tool_calls", "reasoning"], extraFields=1)))

    def test_seven_items_with_replaced_tools(self):
        """位置和数量完全正确的虚构定义也须拒绝，不能凭诊断形状绕过项目策略的摘要核验。"""
        result = self.simulate(native)
        self.assertEqual(result, dict(loopback=False, reason="CONTEXT_CHANGED",
                                     shape=dict(inputs=7, topTools=0, inlineTools=3,
                                                missing=[], changed=[], extraFields=0)))

    def test_settings_and_unknown_keys(self):
        """数字零伪装成关闭并行时要保留差异。未知键、内容和目标不能随错误报告回传。"""
        result = self.simulate(lambda prompt: dict(native(prompt), parallel_tool_calls=0, private_key=MODEL))
        self.assertEqual(result["reason"], "PROFILE")
        self.assertEqual(result["shape"]["changed"], ["parallel_tool_calls"])
        self.assertEqual(result["shape"]["extraFields"], 1)
        for value in ("private_key", MODEL, "W17-", str(_ROOT), "thread_id"):
            self.assertNotIn(value, str(result))

    @patch.object(c, "context_items", _template)
    def test_terminal_and_memory(self):
        """确认终态与退出后的记忆核验仍有效，失败时不再启动一轮补证。"""
        self.assertTrue(self.simulate(native)["loopback"])
        for reason in ("LATE_EVENT", "MEMORY_DB_CHANGED", "PROJECT_SUMMARY"):
            result = self.simulate(native, terminal_error=ValueError(reason))
            self.assertFalse(result["loopback"])
            self.assertEqual(result["reason"], reason)

    @patch.object(c, "context_items", _template)
    def test_revoked_marker(self):
        """预置摘要夹在本次业务消息时，正确模板也不能代替实际禁入标记核对。"""
        result = self.simulate(lambda prompt: native(prompt + "PRESET_0123456789abcdef"))
        self.assertEqual(result["reason"], "UNSELECTED")

    def test_start_failed(self):
        """未收到完整投递就只报状态码。非白名单异常即使形似代码也不能进入诊断。"""
        for error, reason in ((ValueError("PRIVATE_TOKEN"), "UNVERIFIED"), (OSError(str(_BINARY)), "UNVERIFIED"),
                              (Empty(), "CLIENT_TIMEOUT"), (ValueError("BINARY_CHANGED"), "BINARY_CHANGED")):
            with patch.object(c, "native_probe", side_effect=error) as probe:
                self.assertEqual(diagnose(_BINARY, MODEL), dict(loopback=False, reason=reason, shape=None))
                probe.assert_called_once()

    def test_invalid_target(self):
        """相对路径和畸形模型不允许进入原生流程，更不能改用默认目标。"""
        with patch.object(c, "native_probe") as probe:
            self.assertEqual(diagnose(Path("虚构.exe"), MODEL)["reason"], "BINARY")
            self.assertEqual(diagnose(_BINARY, "无效\n字段")["reason"], "MODEL")
            probe.assert_not_called()
