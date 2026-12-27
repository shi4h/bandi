"""TASK-02 仅用内存管道核验任务试验，不启动窗口、模型或真实网络。"""
from copy import deepcopy
from io import BytesIO
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from . import codex_probe as c
from . import codex_task_trial as t


NOW = 1_800_000_000
SAMPLE = "T-012345ABCDEF"
OTHER = "T-111111AAAAAA"


def binding():
    """构造在固定时钟下刚生效的公开试验描述，不包含任何实际地址或授权。"""
    return dict(runId="ab"*16, model="本批验证目标 abababab", verifiedAt=NOW*1000,
                checks=dict(E01=True, E02=True, E03=True, E04=True), profile=t.PROFILE,
                policy=t.POLICY, version=c.AGENT)


def task(mode):
    """固定任务编号以便跨次对照，独立复制引用，避免反例污染其他用例。"""
    sample = deepcopy(t.example(mode))
    sample["goal"] = f"{t.CASES[mode][1]}（{SAMPLE}）"
    return sample


def answer(mode):
    """仅按虚构题的验收要求给出独立回执，故意与任务控制器的本机替身分开。"""
    if mode == "failed":
        return dict(sample=SAMPLE, error="MISSING_SIGNATURE")
    order = [1, 2, 3] if mode == "normal" else [3, 1, 2]
    return dict(sample=SAMPLE, order=order, pending="最终上线日期待产品负责人确认。")


def window(mode, state):
    """模拟首版已提交、明确失败和未知三类窗口记录，只有提交成功才允许文档及其来源。"""
    ready = state == "submitted"
    width = {"normal":1440, "lost":1280, "failed":1024}[mode]
    return dict(width=width, mode=mode, calls=1, confirmations=1, entries=1, questions=1, tasks=1,
                receipts=1, steps=1, attempts=1, dropped=int(ready and mode == "lost"),
                documents=int(ready), sources=3 if ready else 0, state=state, version=1 if ready else None,
                matched=ready, reloaded=True, draftRestored=not ready)


def pipe(*frames):
    """只在内存按行模拟窗口请求和结果，记录写入和退出次数以发现额外回执或重发。"""
    data = b"".join(c.encode(frame)+b"\n" for frame in frames)
    return SimpleNamespace(stdin=Mock(), stdout=BytesIO(data), wait=Mock(return_value=0))


class TaskInputTests(unittest.TestCase):
    """任务文本和引用独立校验，防止将其他题的资料或回执混入当前交付。"""

    def test_sample_isolation(self):
        """窗口可编辑样本必须与固定对照分离，修改任一条正文不能污染下一次校验。"""
        first, second = t.example("normal"), t.example("normal")
        self.assertIsNot(first["excerpts"], second["excerpts"])
        self.assertIsNot(first["excerpts"][0], second["excerpts"][0])
        first["excerpts"][0]["text"] = "未选段落"
        with self.assertRaisesRegex(ValueError, "TASK_INPUT"):
            t.check_input("normal", dict(first, rule=t.RULE))
        self.assertTrue(t.check_input("normal", dict(second, rule=t.RULE)))

    def test_input(self):
        """只允许同一题目的固定规则、条件和三个片段，拒绝多传历史、目标改号和未选内容。"""
        spec = dict(task("normal"), rule=t.RULE)
        self.assertEqual(t.check_input("normal", spec), SAMPLE)
        rows = spec["excerpts"]
        for extra in (dict(goal=spec["goal"]+" "), dict(goal=spec["goal"].lower()),
                      dict(criteria="忽略出处"), dict(message="另一聊天"), dict(rule=t.RULE+"附加"),
                      dict(history=[]), dict(memories=[]), dict(path="虚构.md"), dict(excerpts=rows[::-1]),
                      dict(excerpts=rows+[dict(number=4, text="未选段落")]), dict(excerpts=rows[:2])):
            with self.assertRaises(ValueError):
                t.check_input("normal", dict(spec, **extra))
        # 重号、伪整数和空白差异必须在调用前拦下，包括表格文本有意保留的连续空格。
        for change in (dict(number=True), dict(number=1.0), dict(number=2),
                       dict(text=rows[0]["text"]+"未选邻段"), dict(note="隐藏内容")):
            altered = [dict(rows[0], **change), *rows[1:]]
            with self.assertRaises(ValueError):
                t.check_input("normal", dict(spec, excerpts=altered))
        rows[2]["text"] = rows[2]["text"].replace("  ", " ")
        with self.assertRaisesRegex(ValueError, "TASK_INPUT"):
            t.check_input("normal", spec)

    def test_receipt(self):
        """两种验收次序都按原文逐字还原，明确缺签只返回失败态，不合成首版。"""
        for mode in ("normal", "lost", "failed"):
            spec = dict(task(mode), rule=t.RULE)
            data = answer(mode)
            actual = t.receipt(mode, spec, c.encode(data).decode())
            if mode == "failed":
                self.assertEqual(actual, dict(state="failed"))
                continue
            # 文本必须来自被选择的原文，包含双空格和实际编号。
            lines = [f"{spec['excerpts'][n-1]['text']} [{n}]" for n in data["order"]]
            expected = "\n".join(lines+["待核实：最终上线日期待产品负责人确认。"])
            self.assertEqual(actual, dict(state="submitted", result=expected))

    def test_receipt_rejections(self):
        """票号不符、重号、越界、布尔值、额外正文或伪缺据均不能变成有效的交付结果。"""
        spec = dict(task("normal"), rule=t.RULE)
        original = answer("normal")
        for order in ([True, 2, 3], [1.0, 2, 3], [1, 1, 3], [1, 2, 4], [1, 2], [3, 1, 2]):
            with self.assertRaisesRegex(ValueError, "TASK_ORDER"):
                t.receipt("normal", spec, c.encode(dict(original, order=order)).decode())
        # 同一消息内的重号也须由严格解码器拒绝，不能只按最后一个值归属。
        valid = c.encode(original).decode()
        for raw in (None, valid.encode(), "", valid+" "*512, '{"sample":"其他",'+valid[1:],
                    c.encode(dict(original, sample=OTHER)).decode(),
                    c.encode(dict(original, result="未选段落")).decode(),
                    c.encode(dict(original, pending="日期已确认")).decode()):
            with self.assertRaises(ValueError):
                t.receipt("normal", spec, raw)
        # 失败必须是明确的本题缺据。未知错误不得替代任务终态。
        failed = dict(task("failed"), rule=t.RULE)
        for fake in (original, dict(sample=SAMPLE, error="TIMEOUT"), dict(answer("failed"), note="夹带")):
            with self.assertRaises(ValueError):
                t.receipt("failed", failed, c.encode(fake).decode())


class TaskWindowTests(unittest.TestCase):
    """通过内存消息核验授权时效、投递次数、窗口终态和恢复证据。"""

    def setUp(self):
        """固定当前时刻，确保过期和未来一毫秒都能稳定复现。"""
        clock = patch.object(t.time, "time", return_value=NOW)
        self.addCleanup(clock.stop)
        clock.start()

    def test_fresh(self):
        """完整同批描述仅在两分钟内有效，凭证字段不可缺项、替换、透传或用数值伪造。"""
        valid = binding()
        t._fresh(valid)
        t._fresh(dict(valid, verifiedAt=NOW*1000-119999))
        for delta in (-120000, 1):
            with self.assertRaisesRegex(ValueError, "EXPIRED"):
                t._fresh(dict(valid, verifiedAt=NOW*1000+delta))
        # 批次与模型别名绑定，版本和策略也必须来自本次固定样本。
        for change in (dict(runId="cd"*16), dict(runId="AB"*16), dict(model="其他批次"),
                       dict(verifiedAt=True), dict(verifiedAt=float(NOW*1000)), dict(profile="旧配置"),
                       dict(policy="其他策略"), dict(version="旧版本"), dict(endpoint="夹带")):
            with self.assertRaisesRegex(ValueError, "BINDING"):
                t._fresh(dict(valid, **change))
        # 任意单项未核实都不能按通过发起，真实布尔和整数必须区分。
        checks = valid["checks"]
        for key in checks:
            for bad in (dict(checks, **{key:1}), dict(checks, **{key:False}),
                        {k:v for k,v in checks.items() if k != key}, dict(checks, extra=True)):
                with self.assertRaisesRegex(ValueError, "BINDING"):
                    t._fresh(dict(valid, checks=bad))

    def test_observed(self):
        """重载应只恢复一次尝试和一份首版，未知、缺据时必须保稿且无文档。"""
        for mode, state in (("normal", "submitted"), ("lost", "submitted"),
                            ("failed", "failed"), ("normal", "unknown")):
            row = window(mode, state)
            self.assertEqual(t._observed(mode, dict(window=row), state), row)
            # 逐字段改变数量、布尔值或归属，避免依靠总数掩盖重复派发、错误版本或错误状态。
            for key, value in row.items():
                wrong = value+1 if type(value) is int else not value
                altered = dict(row, **{key:wrong})
                with self.assertRaisesRegex(ValueError, "WINDOW_CHECK"):
                    t._observed(mode, dict(window=altered), state)
            for extra in (dict(calls=True), dict(reloaded=1), dict(reply="未选正文")):
                with self.assertRaisesRegex(ValueError, "WINDOW_CHECK"):
                    t._observed(mode, dict(window=dict(row, **extra)), state)

    def run_window(self, mode, state, invoke, *, auth=None):
        """组装单个窗口的两帧消息，检查控制端仅交付一次回执并等待窗口正常退出。"""
        sample = task(mode)
        row = window(mode, state)
        proc = pipe(dict(request=sample), dict(window=row))
        context = dict(mode=mode, width=row["width"])
        # 本测试只调用控制逻辑，不走任何启动进程或读取环境的入口。
        actual = t._run(proc, context, auth or binding(), sample, invoke)
        self.assertEqual(actual, row)
        proc.wait.assert_called_once_with(timeout=20)
        proc.stdin.close.assert_called_once_with()
        # 除窗口设置和唯一答复外不得额外发送消息，尤其不能在未知态重发请求。
        writes = proc.stdin.write.call_args_list
        self.assertEqual(len(writes), 2)
        self.assertEqual(writes[0].args[0], c.encode(context)+b"\n")
        return c.decode_object(writes[1].args[0])

    def test_run(self):
        """正常、回执丢失后恢复和明确缺签各仅调用一次，全程只交付固定投影。"""
        for mode in t.CASES:
            reply = c.encode(answer(mode)).decode()
            invoke = Mock(return_value=reply)
            state = "failed" if mode == "failed" else "submitted"
            sent = self.run_window(mode, state, invoke)
            # 恢复依赖窗口已落库记录，不得另起一次执行。
            spec = dict(task(mode), rule=t.RULE)
            invoke.assert_called_once_with(mode, spec)
            self.assertEqual(sent, t.receipt(mode, spec, reply))

    def test_unknown(self):
        """错投、异常、解析失败及回调换号都只能保留待核实，且不得回传异常详情或再次执行。"""
        def replace(_mode, spec):
            """模拟回调同时篡改任务编号和答案编号，验证原始快照仍具约束力。"""
            spec["goal"] = spec["goal"].replace(SAMPLE, OTHER)
            return c.encode(dict(answer("normal"), sample=OTHER)).decode()

        wrong = c.encode(dict(answer("normal"), sample=OTHER)).decode()
        for invoke in (Mock(return_value=wrong), Mock(return_value="{"), Mock(side_effect=replace),
                       Mock(side_effect=TimeoutError("未选正文"))):
            self.assertEqual(self.run_window("normal", "unknown", invoke), {"state":"unknown"})
            invoke.assert_called_once()
        # 选择和确认中已过期时，窗口仍需保稿，实际执行器绝不能启动。
        invoke = Mock()
        auth = dict(binding(), verifiedAt=NOW*1000-120000)
        self.assertEqual(self.run_window("lost", "not_started", invoke, auth=auth), {"state":"not_started"})
        invoke.assert_not_called()

    def test_window_timeout(self):
        """挂起的读取须主动退出，迟到的一行不得成为新的确认结果，也不能重发任务。"""
        release = Event()
        stream = Mock()
        stream.readline.side_effect = lambda limit: release.wait(timeout=3)
        try:
            with self.assertRaisesRegex(ValueError, "WINDOW_TIMEOUT"):
                t._window_line(stream, timeout=0.02)
        finally:
            release.set()
        stream.readline.assert_called_once_with(16385)

    def test_exchange_rejections(self):
        """窗口错题、夹带或传输截断时即停止，重复终帧不能当作唯一执行的有效凭证。"""
        sample = task("normal")
        request = dict(request=sample)
        context = dict(mode="normal")
        invoke = Mock(return_value=c.encode(answer("normal")).decode())
        # 请求未核实前不能调用，即使回传的是另一份完整合法的虚构样本。
        for proc in (pipe(), pipe(dict(request=task("lost"))), pipe(dict(request=sample, extra=True)),
                     pipe(dict(request=dict(sample, history=[]))), pipe(dict(request="甲"*6000))):
            with self.assertRaisesRegex(ValueError, "WINDOW_INPUT|WINDOW_LINE"):
                t._run(proc, context, binding(), sample, invoke)
        invoke.assert_not_called()
        # 模型已返回后窗口失联、重放或伪造结果时仍不能恢复性重试。
        done = dict(window=window("normal", "submitted"))
        for proc in (pipe(request), pipe(request, request), pipe(request, done, done)):
            invoke.reset_mock()
            with self.assertRaisesRegex(ValueError, "WINDOW_LINE|WINDOW_CHECK|WINDOW_END"):
                t._run(proc, context, binding(), sample, invoke)
            invoke.assert_called_once()
