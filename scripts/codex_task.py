"""TASK-02 只读本机对照。两次独立客户端只连环回收件端，不派发真实任务或转发资料。"""
import json
from pathlib import Path
import sys
from uuid import UUID

from . import codex_probe as c
from .codex_context import LocalContexts


# 固定本次虚构题和三个获选位置。即使控制器传入其他有效任务，也不能借这个入口交给客户端。
MODEL = "gpt-5.4"
QUESTION = "【模拟】何时上线？"
MESSAGE = "【模拟】两份日期不一致，最终日期待确认。"
EXCERPTS = [
    {"number": 1, "text": "计划 6 月 18 日上线，周三再核对准备情况。"},
    {"number": 2, "text": "建议改到 6 月 20 日，等产品负责人确认。"},
    {"number": 3, "text": "A6  上线准备清单已完成首轮核对，最终日期待确认。"},
]
CHAT = dict(rule="只回答本次选区中的日期分歧，不执行任何操作。", question=QUESTION, excerpts=EXCERPTS)
TASK = dict(goal="整理上线计划", criteria="保留日期出处", message=MESSAGE, excerpts=EXCERPTS)
IDENTITY = ("sessionId", "turnId", "attemptId")
LIMIT = 8192


def read_packet(line):
    """从一行 UTF-8 核实调度器的原始包，分离仅用于回执的三标识和允许进入任务的四个字段。"""
    c.require(0 < len(line) <= LIMIT and line.endswith(b"\n"), "LINE")
    packet = c.decode_object(line)
    c.require(isinstance(packet, dict) and set(packet) == set(IDENTITY) | set(TASK), "FIELDS")
    owner = {key: packet[key] for key in IDENTITY}
    # 领取时由本地调度器分别生成标准随机 UUID，缺少任一标识或相互复用都无法可靠回填。
    for value in owner.values():
        c.require(isinstance(value, str) and str(UUID(value, version=4)) == value, "IDENTITY")
    c.require(len(set(owner.values())) == 3, "IDENTITY")
    data = {key: packet[key] for key in TASK}
    # 比较规范化 JSON，同值的 true、1、1.0 不能互相替代，选区次序和空格也必须保持原样。
    c.require(json.dumps(data, sort_keys=True) == json.dumps(TASK, sort_keys=True), "TASK_INPUT")
    return owner, data


def _candidate(task):
    """本机替身只按已选原文生成带编号的固定候选稿。最后一行保留待核实事项，不代表用户验收。"""
    lines = [f"{item['text']} [{item['number']}]" for item in task["excerpts"]]
    return "\n".join(lines + ["待核实：最终日期尚未确定。"])


def _verify_body(body, prompt, forbidden):
    """核实实际送到环回端的最后一条输入，任何额外消息、线程续接和隐式记忆都阻止回执。"""
    c.require(body.get("model") == MODEL and body.get("stream") is True and body.get("store") is False, "TARGET")
    c.require(not body.get("previous_response_id") and not body.get("conversation"), "CONTINUATION")
    items = body["input"]
    c.require(isinstance(items, list) and len(items) == 4 and c.tool_count(body) == 5, "PROFILE")
    # 仅接受一个精确的业务文本块。任务不追加问题、角色、历史或客户标识。
    last = items[-1]
    c.require(set(last) == {"id", "type", "role", "content"}, "ITEM_FORMAT")
    c.require(last["role"] == "user" and last["type"] == "message", "ITEM_FORMAT")
    c.require(last["content"] == [{"type": "input_text", "text": prompt}], "INPUT")
    # 连工具模板、缓存和附加元数据也不得夹入应用标识、原件名称、原生摘要或原问题。
    raw = c.encode(body).decode()
    c.require(not any(value in raw for value in forbidden), "UNSELECTED")
    cache = body.get("prompt_cache_key")
    c.require(isinstance(cache, str) and cache.strip(), "CACHE_MISSING")
    return cache


class _Pair:
    """只在本批持有控制组的目录、非业务模板和缓存键，不能从上次运行补证据或向报告输出标识。"""

    def __init__(self, owner):
        """原领取标识仅用于排除误传。固定拒绝原件名称、邻段、记忆标记和来源线程字段。"""
        self.denied = [*owner.values(), *IDENTITY, "周一例会.md", "周三评审.md", "本周任务清单.xlsx",
                       "讨论上线时间。", "进度核对", "99999", "PRESET_", "MEM-", "REVOKED-"]
        self.contexts = LocalContexts()
        self.control = None

    def verify(self, body, root, marker, prompt):
        """第一组按来源问答模板核验，第二组只能替换成本次任务业务消息，且必须来自新目录及新缓存键。"""
        denied = self.denied + [marker]
        if self.control is not None:
            previous_root, cache = self.control
            c.require(root != previous_root, "ROOT_REUSE")
            denied.extend([QUESTION, str(previous_root), previous_root.as_posix(), cache])
        key = _verify_body(body, prompt, denied)
        self.contexts.observe(body, root)
        if self.control is None:
            # 复用问答的实际角色、只读权限和选区检查。所得投影不交给外部模型或下一组。
            c.outgoing(body, prompt, MODEL, denied, root)
            self.control = (root, key)


def run_case(binary, pair, data, response):
    """每次独立启动只读短期线程，环回只收一次已核实业务输入，回执必须属于原线程和回合。"""
    prompt = c.encode(data).decode()
    proof = {}

    def inspect(body, root, marker):
        """本机收件成功后生成合成回执，不触发外部发送，也不填报模拟用量。"""
        c.require(not proof, "REPEATED")
        pair.verify(body, root, marker, prompt)
        proof.update(localRequests=1, selected=len(data["excerpts"]), toolsDropped=c.tool_count(body))
        return c.reply_stream(response, MODEL, None)

    # 每次 probe 都会新建空目录和进程，核对客户端摘要、原生审批、回合归属和退出后的记忆库。
    actual = c.probe(binary, MODEL, prompt, inspect, {"positive": False})
    c.require(proof and actual == response, "LOCAL_REPLY")
    return dict(proof, threadChecked=True, presetExcluded=True, nativeMemoryRows=[0, 0, 1]), actual


def report(binary, line):
    """只回填原会话、回合和尝试。任一组失败都不给执行回执，调度器据此保留待核实状态。"""
    evidence = dict(ok=False, externalRequests=0, cases={})
    stage = "input"
    try:
        owner, task = read_packet(line)
        pair = _Pair(owner)
        stage = "chat"
        # 控制组回执须逐字匹配原定稿。任务组只能通过核实后的四个字段看到获选原文。
        chat, answer = run_case(binary, pair, CHAT, MESSAGE)
        c.require(answer == task["message"], "SOURCE")
        evidence["cases"][stage] = chat
        stage = "task"
        step, result = run_case(binary, pair, task, _candidate(task))
        # 只返回本地调度器需要的三个标识，脱敏证据不包含正文、路径、标记或任何线程号。
        evidence["cases"][stage] = step
        evidence.update(ok=True, agentId="Codex", clientVersion=c.AGENT, binary=c.BINARY,
                        profileRef="CDX-task-loopback-01", policyRevision="P1-CDX-TASK-LOCAL-01",
                        nativeMemory=False, distinctRoots=True, distinctCacheKeys=True, originalQuestionExcluded=True,
                        distinctThreads=True, distinctTurns=True)
        return dict(evidence=evidence, receipt=dict(owner, state="submitted", result=result))
    except Exception as exc:
        # 固定安全码之外一律不回显。错误不能证明尚未启动，更不能释放调度额度并自动重试。
        safe = {"IDENTITY", "TASK_INPUT", "TARGET", "UNSELECTED", "PROFILE", "TURN_POLICY", "TURN_SCOPE",
                "ROOT_REUSE", "CACHE_MISSING", "CONTEXT_REUSE", "CONTEXT_CHANGED", "LOCAL_REPLY", "BINARY_CHANGED", "REPEATED"}
        code = str(exc) if isinstance(exc, ValueError) and str(exc) in safe else "CHECK_FAILED"
        evidence.update(stage=stage, error=code)
        return dict(evidence=evidence, receipt=None)


if __name__ == "__main__":
    # 命令行只接受由控制器指定的已核对二进制，不发现或回退到个人安装配置。
    if len(sys.argv) == 2:
        outcome = report(Path(sys.argv[1]), sys.stdin.buffer.readline(LIMIT+1))
    else:
        outcome = dict(evidence=dict(ok=False, externalRequests=0, error="ARGUMENTS"), receipt=None)
    # stdout 只向本地控制器交付一行结构化结果，失败退出码阻止误用空回执。
    print(json.dumps(outcome, ensure_ascii=False, separators=(",", ":")))
    sys.exit(0 if outcome["evidence"]["ok"] else 1)
