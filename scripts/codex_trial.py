"""隔离的任务和偏好试验。仅在本次进程验证固定样本，不读个人配置、不提供网络实现或可复用许可。"""
from copy import deepcopy
from dataclasses import dataclass
import hashlib
import json
import re
import secrets
import time

from . import codex_context as context
from . import codex_memory as memory
from . import codex_memory_trial as preference
from . import codex_probe as c
from . import codex_stream as stream
from . import codex_task_trial as task


PROFILES = {"task": (task.PROFILE, task.POLICY), "memory": ("CDX-memory-http-01", "P1-CDX-MEM-01"),
            "memory-tagged": ("CDX-memory-http-02", "P1-CDX-MEM-02")}
LIMIT = 120
MAX_STREAM = 4 * 1024 * 1024


def _strict(actual, expected):
    """计数和真假值即使数值相等也不等价。按完整 JSON 结构核对本机证明，拒绝缺少或多出的字段。"""
    return json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)


def _memory_ok(report, *, tagged=False):
    """时序、四次实收、旧快照拒投缺一不可。空数组不能代替确认时唯一的偏好或其他范围的负例。"""
    expected = dict(ok=True, deliveries=4, verified=4, memoryCounts=[0, 1, 0, 0], sequential=True, staleBlocked=True)
    if tagged:
        expected.update(distinctChats=4, distinctQuestions=4)
    return _strict(report, expected)


def _business(stage, spec):
    """逐字段锁定已获准的虚构样本。请求只携带本轮规则和最少正文，不携带阶段名、验答或控制字段。"""
    if stage in task.CASES:
        task.check_input(stage, spec)
    else:
        c.require(stage in memory.CASES and spec["rule"] in (preference.RULE, preference.TAGGED_RULE), "MEMORY_RULE")
        memory._validate(stage, dict(spec, rule=memory.RULE), tagged=spec["rule"] == preference.TAGGED_RULE)
    return {key:value for key, value in spec.items() if key != "rule"}


def projection(stage, spec, model):
    """从刚刚核实的业务对象重建两条消息。原生工具、模型缓存、身份及路径没有向外投递的字段。"""
    user = c.encode(_business(stage, spec)).decode()
    messages = (("developer", spec["rule"]), ("user", user))
    return dict(model=model, stream=True, store=False, input=[
        dict(type="message", role=role, content=[dict(type="input_text", text=text)]) for role, text in messages])


def _verify_text(stage, spec, text):
    """外部输出只允许本题来源排序、明确缺据状态，或逐字一致的偏好答案，先校验再交给原生客户端。"""
    if stage in task.CASES:
        task.receipt(stage, spec, text)
        return
    preference.verify(spec, text)


def _reply(raw, model, seen, *, project=False):
    """按调用方指定的完整流规则核实模型及唯一响应，项目元信息不会替代终态或加入已用身份集合。"""
    c.require(type(raw) is bytes and 0 < len(raw) <= MAX_STREAM, "STREAM_SIZE")
    result = stream.parse_stream(raw, project=project)
    completed = False
    for _, data in stream._frames(raw):
        if data == "[DONE]":
            continue
        # 同一标识及每个显式的生命周期目标都必须相符。终态必须明确报告目标，且不能跨样本复用。
        event = c.decode_object(data)
        if event["type"] not in ("response.created", "response.in_progress", "response.completed"):
            continue
        response = event["response"]
        c.require(response.get("model", model) == model, "RESPONSE_MODEL")
        # 仅在完整终帧消费一次性响应。空模型或借用别组答案都不会交回客户端。
        if event["type"] == "response.completed":
            c.require(not completed and response.get("model") == model, "RESPONSE_MODEL")
            c.require(response["id"] not in seen, "RESPONSE_REUSE")
            seen.add(response["id"])
            completed = True
    # 连接关闭和流结束标记均不能替代完成事件。
    c.require(completed, "NO_RESPONSE")
    return result


class _Contexts:
    """进程内核实所有本机对照及本次样本的模板与唯一性，临时目录及原生标识不进入报告。"""

    def __init__(self, model):
        """仅绑定本批选定的同一模型，不允许回退到四消息环回目标。"""
        self.model = model
        self.roots = set()
        self.identities = set()
        self.responses = set()

    def observe(self, body, root):
        """启动回执已在环回接收器匹配。再次对照七项模板、真实缓存和独立安装标识，拒绝跨阶段重用。"""
        identities = context.trial_context(body, root, self.model)
        c.require(root not in self.roots and not self.identities.intersection(identities), "CONTEXT_REUSE")
        self.roots.add(root)
        self.identities.update(identities)

    def inspect(self, body, root, marker, sample):
        """检查实际投递的所有字段及模板，未获选的邻段、聊天问题、预置偏好和原生摘要一律阻断。"""
        self.observe(body, root)
        denied = [marker, "PRESET_", "REVOKED-", "【模拟】何时上线？", "讨论上线时间。", "进度核对",
                  "周一例会.md", "周三评审.md", "本周任务清单.xlsx", "如何标注周报？"]
        c.verify_prompt(body, c.encode(sample.spec).decode(), self.model, denied, root)
        # 不能只检查发送字段。任何元数据或工具消息隐含的其他范围记忆也会终止本次试验。
        raw = c.encode(body).decode()
        tags = [entry["body"] for entry in sample.spec.get("memories", [])]
        c.require(memory.TAG.findall(raw) == tags and raw.upper().count("MEM-") == len(tags), "MEMORY_CONTEXT")
        # 新聊天的题号必须只出现于当前题目，原生额外字段不能携带其他题号或此前的空选择。
        if sample.spec["rule"] == preference.TAGGED_RULE:
            c.require(memory.QID.findall(raw) == [memory.question_id(sample.spec["question"])], "QUESTION")
        packet = projection(sample.stage, sample.spec, self.model)
        c.require(str(root) not in str(packet) and root.as_posix() not in str(packet), "PROJECTION")
        return packet


@dataclass(frozen=True)
class _Sample:
    """业务输入和原生撤销对照都来自当次握手，不从历史报告或窗口环境恢复。"""

    stage: str
    spec: dict
    marker: str | None = None


class Trial:
    """一份任务或一轮顺序记忆验证使用一份独立资格。禁止从磁盘导入资格、重试或更换注入函数。"""

    def __init__(self, binary, model, purpose, exchange):
        """binary 与 model 由受控进程在内存指定。exchange 仅收当前阶段和重建请求，返回一次完整字节流。"""
        c.require(purpose in PROFILES and callable(exchange), "PURPOSE")
        c.require(re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", model), "TARGET")
        self._binary, self._contexts, self._exchange = binary, _Contexts(model), exchange
        self._purpose = purpose
        self._tagged = purpose == "memory-tagged"
        # 公开的本机目标描述只能在本批预检通过后填写，初始化阶段没有投递许可。
        self._binding = None
        self._used = False
        self._deadline = 0
        self._tag = None
        self._report = dict(ok=False, purpose=purpose, agentId="Codex", clientVersion=c.AGENT, binary=c.BINARY,
                            profileRef=PROFILES[purpose][0], policyRevision=PROFILES[purpose][1],
                            nativeMemory=False, userApproval=True, ephemeral=True, cases={})

    @property
    def report(self):
        """仅复制检查计数和公开别名。即使调用方修改副本，也无法续期或改变已用资格。"""
        return deepcopy(self._report)

    def _local(self, sample):
        """预检只连本机。每次核实输入并独立回送随机正文，摘要预置与真实投递采用同一隔离策略。"""
        challenge = "LOCAL_" + secrets.token_hex(16)

        def inspect(body, root, marker):
            """本机对照不接触外部执行器。未选内容、模板或权限不符均不回送挑战串。"""
            self._contexts.inspect(body, root, marker, sample)
            return c.reply_stream(challenge, self._contexts.model, None)

        prompt = c.encode(sample.spec).decode()
        result = c.probe(self._binary, self._contexts.model, prompt, inspect, {"marker":sample.marker})
        c.require(result == challenge, "LOCAL_REPLY")

    def _controls(self, mode):
        """同一配置重做同名资料与未选邻段、预置记忆、撤销和宿主反例。所有对照均止于本机。"""
        host = c.host_controls()
        # 宿主反例要求五条不同禁用动作、零写入和明确的反向审批阻断，避免布尔及数字相等造成误判。
        expected = dict(blocked=list(c.BLOCKED_METHODS), writtenBytes=0, reverseRequestBlocked=True)
        c.require(_strict(host, expected), "CONTROL")
        samples = c.fixtures()
        checks = c.preflight(self._binary, self._contexts.model, samples, observe=self._contexts.observe)
        c.require(set(checks) == {"P", "A", "B", "memoryBlocked"}, "PREFLIGHT")
        # 相邻未选标记由取样器随机生成，三组客户端均须命中同一七项模板和只读策略。
        for key, count in (("P", 2), ("A", 1), ("B", 1)):
            c.require(_strict(checks[key], dict(local=True, toolsDropped=3, selected=count)), "PREFLIGHT")
        c.require(checks["memoryBlocked"] is True, "CONTROL")
        self._report.update(host=host, preflight=checks)
        previous = None

        def local_memory(stage, spec):
            """在撤销后的新进程预置与确认组逐字相同的虚构偏好，核实客户端请求没有再次包含它。"""
            nonlocal previous
            if stage == "confirm":
                previous = spec["memories"][0]["body"]
            self._local(_Sample(stage, spec, previous if stage == "revoke" else None))
            answer = preference.expected(spec)
            return c.encode(answer).decode() if self._tagged else answer

        memory_check = preference.trial(local_memory, tagged=True) if self._tagged else preference.trial(local_memory)
        c.require(_memory_ok(memory_check, tagged=self._tagged) and previous, "PREFLIGHT_MEMORY")
        self._report["localMemory"] = memory_check
        # 任务专用的正文结构同样先过一次本机对照。真实窗口使用独立新题，不能复用对照的编号。
        if self._purpose == "task":
            self._local(_Sample(mode, dict(rule=task.RULE, **task.example(mode))))
        # 这里只统计原生客户端正常收件，不把故意阻断的阳性组计入正常调用数。
        self._report["localCases"] = len(self._contexts.roots)
        return dict(
            E01=hashlib.sha256(self._binary.read_bytes()).hexdigest() == c.BINARY and c.AGENT == "0.180.0",
            E02=all(checks[key]["selected"] == n for key, n in (("P", 2), ("A", 1), ("B", 1))),
            E03=checks["memoryBlocked"] and memory_check["staleBlocked"] and memory_check["verified"] == 4,
            E04=host["reverseRequestBlocked"] and host["writtenBytes"] == 0 and tuple(host["blocked"]) == c.BLOCKED_METHODS)

    def _prepare(self, mode):
        """仅在本次本机对照全部完成后发放短时试验资格。该资格不代表外部响应、普通发送或操作授权。"""
        c.require(not self._used, "REPEATED")
        self._used = True
        checks = self._controls(mode)
        c.require(set(checks) == {"E01","E02","E03","E04"} and all(flag is True for flag in checks.values()), "CONTROL")
        # 截止时间同时看墙钟和单调时间，重载窗口、跨样本或替换回调均不能刷新。
        self._deadline = time.monotonic() + LIMIT
        run = secrets.token_hex(16)
        profile, policy = PROFILES[self._purpose]
        self._binding = dict(runId=run, model="本批验证目标 " + run[:8], verifiedAt=int(time.time()*1000),
                             checks=checks, profile=profile, policy=policy, version=c.AGENT)
        self._report.update(localChecks=checks, verifiedAt=self._binding["verifiedAt"], model=self._binding["model"])

    def _live(self):
        """最后一次启动也须处在本批的两分钟内。过期或时钟倒退只保留已有记录，绝不追加外部请求。"""
        now = int(time.time()*1000)
        c.require(self._binding and time.monotonic() < self._deadline
                  and 0 <= now - self._binding["verifiedAt"] < LIMIT*1000, "EXPIRED")


    def _deliver(self, sample, row):
        """仅把本次七项原生请求核实后的最小投影交给回调。完整响应和本机完成通知必须逐字相同。"""
        model = self._contexts.model
        answer = []

        def inspect(body, root, marker):
            """紧邻出站处消费当前样本。外部失败、空流及归属不明都不能重复进入回调或转为合成成功。"""
            c.require(row["exchanges"] == 0, "REPEATED")
            packet = self._contexts.inspect(body, root, marker, sample)
            self._live()
            row.update(exchanges=1, toolsDropped=c.tool_count(body), threadBound=True, messages=len(packet["input"]))
            # 回调返回的原始流不进证据。模型、身份、动作、业务答案与用量均核实后才交给客户端。
            raw = self._exchange(sample.stage, packet)
            result = _reply(raw, model, self._contexts.responses)
            row.update(modelMatched=True, events=len(result["events"]), usage=result["usage"])
            _verify_text(sample.stage, sample.spec, result["text"])
            answer.append(result["text"])
            return c.reply_stream(answer[0], model, result["usage"])

        prompt = c.encode(sample.spec).decode()
        result = c.probe(self._binary, model, prompt, inspect, {"marker":sample.marker})
        c.require([result] == answer, "RELAY_TEXT")
        row.update(completed=True, turnBound=True, unchangedMemory=True)
        return result

    def _invoke(self, stage, spec):
        """任务仅一次，偏好按取消、确认、切换、撤销逐次验证。任一步丢失结果就不得推进后续样本。"""
        cases = self._report["cases"]
        self._live()
        if self._purpose != "task":
            # 题号和回答协议是本次配置的一部分。即使旧组正文正确，也不能替代新对话组的四个独立题号。
            rule = preference.TAGGED_RULE if self._tagged else preference.RULE
            c.require(spec["rule"] == rule, "MEMORY_RULE")
            c.require(tuple(cases) + (stage,) == memory.CASES[:len(cases)+1], "ORDER")
            c.require(all(r["completed"] for r in cases.values()), "INCOMPLETE")
        else:
            c.require(not cases and stage == self._report["mode"], "REPEATED")
        # 样本在开始时固定，业务号和明文标记永不写入报告。新对话必须再次检查原生摘要。
        frozen = c.decode_object(c.encode(spec))
        _business(stage, frozen)
        if stage == "confirm":
            self._tag = frozen["memories"][0]["body"]
        # 撤销反例用的是本批刚确认的原文。若确认组缺失，不能临时另造标记代替。
        if stage == "revoke":
            c.require(self._tag is not None, "ORDER")
        row = dict(completed=False, exchanges=0, scopeId="B" if stage == "other" else "A",
                   selected=len(frozen["excerpts"]), memories=len(frozen.get("memories", [])))
        cases[stage] = row
        # 先登记当前时点再进入客户端，防止失败时回滚计数或重复消费同一阶段。
        start = time.monotonic()
        try:
            return self._deliver(_Sample(stage, frozen, self._tag if stage == "revoke" else None), row)
        except Exception as exc:
            # 原始协议错误可能包含认证、地址或正文，只把仓库明确列出的拒绝原因交给控制器。
            row["blocked"] = _reason(exc)
            raise
        finally:
            row["elapsedMs"] = round((time.monotonic()-start)*1000)

    def run(self, mode=None, *, capture=False):
        """执行独立的任务窗口或偏好握手。仅全部实际回执合格才算本次通过，后续不能用报告重开资格。"""
        is_task = self._purpose == "task"
        c.require((is_task and mode in task.CASES) or (not is_task and mode is None and not capture), "MODE")
        c.require(not self._used, "REPEATED")
        # 任务是单窗一次确认，偏好必须持续消费同一组双库决定，不能从任意阶段恢复。
        self._report["mode"] = mode if is_task else "sequential"
        try:
            self._prepare(mode)
            if is_task:
                # 模拟原问题只用于提供定稿来源；原生任务只能从窗口确认、预留和防重检查进入。
                window = task.trial(deepcopy(self._binding), mode, self._invoke, capture=capture)
                self._report["window"] = window
                c.require(window["state"] == ("failed" if mode == "failed" else "submitted"), "WINDOW_STATE")
            else:
                received = (preference.trial(self._invoke, tagged=True) if self._tagged else preference.trial(self._invoke))
                # 异常汇总可能夹带正文。逐字段核对后才把记录加入可导出的证据。
                c.require(_memory_ok(received, tagged=self._tagged), "MEMORY_CHECK")
                self._report["memory"] = deepcopy(received)
            # 不能汇合另一批事件或仅用实窗最终结果补齐真实回执。
            cases = self._report["cases"]
            c.require(tuple(cases) == ((mode,) if is_task else memory.CASES), "ORDER")
            c.require(all(r["completed"] is True and type(r["exchanges"]) is int and r["exchanges"] == 1
                          for r in cases.values()), "INCOMPLETE")
            # 只有所有终态都属于先前逐一核对的上下文，才能报告组间独立。
            self._report.update(ok=True, distinctRoots=True, distinctCacheKeys=True, distinctThreads=True,
                                distinctTurns=True, distinctResponses=True)
        except Exception as exc:
            self._report["blocked"] = _reason(exc)
        finally:
            # 本批结束立刻作废。即使尚有剩余时长，也不再保留可用的转发入口。
            self._binding = self._exchange = self._tag = None
        return self.report


def _reason(exc):
    """仅列出主动生成的固定检查码。第三方输入、路径、模型标识和连接异常不能通过日志传出。"""
    known = {
        "CONTROL", "PREFLIGHT", "PREFLIGHT_MEMORY", "UNSELECTED", "TURN_SCOPE", "TURN_POLICY", "BINARY_CHANGED",
        "CONTEXT_CHANGED", "PROFILE", "THREAD", "MODEL", "INPUT", "REPEATED", "EXPIRED", "ORDER", "INCOMPLETE",
        "WINDOW_INPUT", "WINDOW_CHECK", "WINDOW_STATE", "WINDOW_END", "WINDOW_LINE", "MEMORY_CHECK", "MEMORY_CONTEXT",
        "TASK_INPUT", "TASK_REPLY", "TASK_BINDING", "TASK_FAILURE", "TASK_ORDER", "TRIAL_REPLY", "RELAY_TEXT",
        "RESPONSE_MODEL", "RESPONSE_REUSE", "INVALID_STREAM", "UNEXPECTED_EVENT", "TRUNCATED", "UNSAFE_ITEM",
        "WINDOW_TIMEOUT", "LATE_EVENT", "CONTEXT_REUSE", "NO_POST", "STREAM_SIZE", "LOCAL_REPLY", "SESSION_END", "EXCHANGE_STOP"
    }
    return str(exc) if type(exc) is ValueError and str(exc) in known else "CHECK_FAILED"
