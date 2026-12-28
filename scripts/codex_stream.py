"""离线核对只读问答 SSE。完整回执和已中断的正文片段分开处理。"""
import hashlib
import json
import re
from dataclasses import dataclass, field


class _Rejected(Exception):
    """仅携带固定的诊断码，避免把解析器异常中的原始数据传给上层。"""


def _require(condition, code="INVALID_STREAM"):
    """条件不成立时中止整次核对，不返回已收到的部分正文。"""
    if not condition:
        raise _Rejected(code)


def _object(pairs):
    """拒绝重复键，防止同一个字段在不同解析器中被解释成不同的动作。"""
    result = {}
    for key, value in pairs:
        _require(key not in result, "DUPLICATE_FIELD")
        result[key] = value
    return result


def _invalid_number(_value):
    """非标准 JSON 的无穷大或非数值不可作为用量或序号。"""
    raise _Rejected("INVALID_JSON")


def _frames(data):
    """按空行拆分完整 SSE 帧，保留同一帧多行 data 的换行和事件名。"""
    _require(isinstance(data, bytes))
    source = data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    name, parts = None, []
    for line in source.split("\n")[:-1]:
        if not line:
            # 无 data 的注释心跳不算业务事件，声明过事件名却无数据的帧不能静默消失。
            _require(name is None or parts, "EMPTY_EVENT")
            if parts:
                yield name, "\n".join(parts)
            name, parts = None, []
            continue
        if line.startswith(":"):
            continue
        key, _, value = line.partition(":")
        # 仅移除规范允许的一个分隔空格，不改动正文。
        value = value.removeprefix(" ")
        if key == "event":
            _require(name is None and value, "INVALID_EVENT")
            name = value
        elif key == "data":
            parts.append(value)
        elif key not in {"id", "retry"}:
            raise _Rejected("INVALID_FRAME")
    _require(source.endswith("\n") and not parts and name is None, "TRUNCATED")


def _number(value):
    """序号和用量必须是非负整数，不能接收布尔值或四舍五入后的估算。"""
    _require(type(value) is int and value >= 0, "INVALID_INTEGER")
    return value


def _usage(raw):
    """只投影核对过的数量字段，拒绝不一致的总量，缺失细分不补零。"""
    _require(isinstance(raw, dict), "MISSING_USAGE")
    usage = {key: _number(raw.get(key)) for key in ("input_tokens", "output_tokens", "total_tokens")}
    _require(usage["input_tokens"] + usage["output_tokens"] == usage["total_tokens"], "INVALID_USAGE")
    # 缓存及推理属于已报告用量的子集，不能作为额外消费累计。
    for side, key in (("input_tokens", "cached_tokens"), ("output_tokens", "reasoning_tokens")):
        details = raw.get(side + "_details")
        if details is not None and key in details:
            count = _number(details[key])
            _require(count <= usage[side], "INVALID_USAGE")
            usage[side + "_details"] = {key: count}
    return usage


def _no_actions(value, path=(), *, moderation=False):
    """递归拒绝动作。路径仅用于识别元数据中的空审核占位，不信任相同字段的其他位置。"""
    if isinstance(value, list):
        for part in value:
            _no_actions(part, path+('[]',), moderation=moderation)
    elif isinstance(value, dict):
        for key, detail in value.items():
            # 即使动作只出现在终态、元数据或推理条目中也不读取或执行。
            if key in {"action", "actions", "required_action", "tool_calls", "tools", "function_call",
                       "command", "commands", "tool_call", "arguments", "call_id"}:
                # 真实中转在审核信息里放入空 tool_call 字典。仅该路径可为空，非空及正文中的同名字段仍拒绝。
                placeholder = (moderation and path == ("metadata", "openai_chatgpt_moderation_metadata")
                               and key == "tool_call" and detail == {})
                _require(detail is None or detail == [] or placeholder, "UNEXPECTED_ACTION")
            if key == "type" and isinstance(detail, str):
                _require(detail not in {"tool", "action", "command", "function"}, "UNEXPECTED_ACTION")
                _require(not detail.endswith(("_call", "_call_output", "_action")), "UNEXPECTED_ACTION")
            _no_actions(detail, path+(key,), moderation=moderation)


def _content(part, expected):
    """核对助手文本片段的类型和原文，注释不能代替已在本地核对的资料编号。"""
    _require(part.keys() <= {"type", "text", "annotations", "logprobs"}, "INVALID_CONTENT")
    _require(part["type"] == "output_text" and part["text"] == expected, "TEXT_MISMATCH")
    _require(not part.get("annotations") and not part.get("logprobs"), "INVALID_CONTENT")


# 第三方中转在消息开始、结束及终态携带这两份字典，仅检查形状与动作，绝不传给客户端。
_MESSAGE_METADATA = {"metadata", "internal_chat_message_metadata_passthrough"}


def _metadata(item):
    """对已递归排除动作的条目复用相同字典约束，只做检查，不向调用者返回元信息。"""
    for key in _MESSAGE_METADATA.intersection(item):
        _require(isinstance(item[key], dict), "INVALID_METADATA")


def _item(item, completed, text, *, project=False):
    """按原阶段和已拼正文核实输出身份。仅项目联调可识别附带已知中转字典的推理项。"""
    identity = item.get("id")
    _require(isinstance(identity, str) and identity.strip(), "INVALID_ITEM_ID")
    status = "completed" if completed else "in_progress"
    if item["type"] == "reasoning":
        fields = {"id", "type", "status", "summary", "content", "encrypted_content"}
        # W17 问答第 3 帧在推理项附带了原消息的两份字典。只在项目完整流接受，P1 与中断片段不变。
        if project:
            fields.update(_MESSAGE_METADATA)
            _metadata(item)
        _require(item.keys() <= fields, "INVALID_REASONING")
        _require(item.get("status") in {None, status}, "INVALID_REASONING")
        # 推理摘要和推理正文均不能伪装成第二条助手答复。
        for key, kind in (("summary", "summary_text"), ("content", "reasoning_text")):
            for part in item.get(key) or []:
                _require(part["type"] == kind and isinstance(part["text"], str), "INVALID_REASONING")
    else:
        # 第一次真实复测三组都在第 3 帧失败。区分字段、角色和类型，仍拒绝未识别动作。
        _require(item.get("type") == "message", "INVALID_ITEM_TYPE")
        _require(item.get("role") == "assistant", "INVALID_ITEM_ROLE")
        # 真实问答的第 3 帧因附加元数据被拒。仅允许已见的字典，嵌套动作已由 _no_actions 拦截。
        _require(item.keys() <= {"id", "role", "type", "status", "content", "phase"} | _MESSAGE_METADATA,
                 "INVALID_ITEM_FIELDS")
        _metadata(item)
        _require(item["status"] == status and item.get("phase") in {None, "final_answer"}, "INVALID_STATUS")
        # 消息开始时只有空容器，结束时必须恰好包含同一份正文。
        if completed:
            _require(len(item["content"]) == 1, "INVALID_CONTENT")
            _content(item["content"][0], text)
        else:
            _require(item["content"] == [], "INVALID_CONTENT")
    return identity, item["type"]


_REASONING = {
    "response.reasoning_summary_part.added", "response.reasoning_summary_part.done",
    "response.reasoning_summary_text.delta", "response.reasoning_summary_text.done",
    "response.reasoning_text.delta", "response.reasoning_text.done",
}
_TEXT = {"response.content_part.added", "response.content_part.done",
         "response.output_text.delta", "response.output_text.done"}
_LIFECYCLE = {"response.created", "response.in_progress", "response.completed"}
_ITEMS = {"response.output_item.added", "response.output_item.done"}


@dataclass
class _Stream:
    """单次响应状态，事件名用于核查流程，正文只在所有层级一致后交付。"""
    response_id: str = ""
    active: tuple | None = None
    items: list = field(default_factory=list)
    events: list = field(default_factory=list)
    deltas: list = field(default_factory=list)
    phase: str = "empty"
    text: str = ""
    usage: dict | None = None
    sequence: int | None = None
    project: bool = False

    def lifecycle(self, kind, response):
        """同一响应的终态须与每条已结束输出的原始位置、标识、正文和用量一致。"""
        rid = response["id"]
        if kind == "response.created":
            _require(not self.response_id and isinstance(rid, str) and rid.strip(), "INVALID_START")
            self.response_id = rid
        _require(self.response_id and rid == self.response_id, "RESPONSE_MISMATCH")
        _require(response.get("error") is None and response.get("incomplete_details") is None, "FAILED")
        if kind != "response.completed":
            _require(response["status"] == "in_progress" and not response.get("output"), "INVALID_START")
            return
        # 不能信任仅在最后一帧出现的文本或动作，所有输出都必须有对应的流式记录。
        _require(response["status"] == "completed" and self.phase == "closed" and not self.active, "TRUNCATED")
        output = [_item(item, True, self.text, project=self.project) for item in response["output"]]
        _require(output == self.items, "OUTPUT_MISMATCH")
        self.usage = _usage(response.get("usage"))

    def item(self, kind, event):
        """按输出位置串行验证每项开始和结束，仅允许一个最终助手消息。"""
        _require(_number(event["output_index"]) == len(self.items), "ITEM_MISMATCH")
        finished = kind == "response.output_item.done"
        identity = _item(event["item"], finished, self.text, project=self.project)
        if finished:
            _require(identity == self.active, "ITEM_MISMATCH")
            if identity[1] == "message":
                _require(self.phase == "part_done", "TRUNCATED")
                self.phase = "closed"
            self.items.append(identity)
            self.active = None
        else:
            # 不接受重复标识、交错消息或第二个助手输出。
            _require(not self.active and not any(identity[0] == x[0] for x in self.items), "ITEM_MISMATCH")
            if identity[1] == "message":
                _require(self.phase == "empty", "EXTRA_MESSAGE")
                self.phase = "message"
            self.active = identity

    def fragment(self, kind, event):
        """所有增量绑定当前项和片段，逐层对比拼接结果，不接受终态补写的额外文字。"""
        _require(self.active and event["item_id"] == self.active[0], "ITEM_MISMATCH")
        _require(_number(event["output_index"]) == len(self.items), "ITEM_MISMATCH")
        if kind in _REASONING:
            _require(self.active[1] == "reasoning", "INVALID_REASONING")
            return
        _require(self.active[1] == "message" and _number(event["content_index"]) == 0, "INVALID_CONTENT")
        if kind == "response.content_part.added":
            _require(self.phase == "message", "INVALID_ORDER")
            _content(event["part"], "")
            self.phase = "part"
        elif kind == "response.output_text.delta":
            _require(self.phase == "part" and isinstance(event["delta"], str), "INVALID_ORDER")
            self.deltas.append(event["delta"])
        elif kind == "response.output_text.done":
            # 对比原字符串，保留换行和空格差异，不归一化可能影响出处的正文。
            self.text = "".join(self.deltas)
            _require(self.phase == "part" and self.text.strip() and self.text == event["text"], "TEXT_MISMATCH")
            self.text.encode("utf-8")
            self.phase = "text_done"
        else:
            _require(self.phase == "text_done", "INVALID_ORDER")
            _content(event["part"], self.text)
            self.phase = "part_done"

    def consume(self, name, event):
        """仅分派白名单事件。未知类别、序号缺口和重复终态都不能作为成功回答。"""
        kind = event["type"]
        _require(name is None or name == kind, "EVENT_MISMATCH")
        _no_actions(event, moderation=kind == 'response.metadata')
        if "sequence_number" in event:
            sequence = _number(event["sequence_number"])
            _require(self.sequence is None or sequence == self.sequence + 1, "SEQUENCE_GAP")
            self.sequence = sequence
        # 第九轮已观察到的元数据只保留事件名，不转发内容、身份或元数据字段。
        if kind != "response.metadata":
            _require(self.usage is None, "AFTER_COMPLETION")
            if kind in _LIFECYCLE:
                self.lifecycle(kind, event["response"])
            elif kind in _ITEMS and self.response_id:
                self.item(kind, event)
            elif kind in _TEXT | _REASONING and self.response_id:
                self.fragment(kind, event)
            else:
                raise _Rejected("UNEXPECTED_EVENT")
        self.events.append(kind)


def _event_type(name):
    """允许名单内的名称可用于定位阶段，其余仅返回短摘要，不将未知类型当作可打印的安全标识。"""
    if not isinstance(name, str):
        return "unknown"
    if name in _LIFECYCLE | _ITEMS | _REASONING | _TEXT | {"response.metadata"}:
        return name
    return "unknown-" + hashlib.sha256(name.encode("utf-8", errors="replace")).hexdigest()[:12]


def item_shape(event):
    """仅保留协议已知字段、类型和有限枚举。异常响应不能借字段名、标识或正文泄漏信息。"""
    if not isinstance(event, dict) or not isinstance(event.get("item"), dict):
        return {}
    names = {"type", "id", "status", "content", "role", "phase", "summary", "encrypted_content",
             "recipient", "channel", "end_turn", "text", "name", "arguments", "call_id", "annotations",
             "created_at", "completed_at", "index", "output_index", "refusal", "audio"} | _MESSAGE_METADATA
    enums = {"type":{"message", "reasoning", "function_call"}, "role":{"assistant", "user", "developer"},
             "status":{"completed", "in_progress"}, "phase":{"final_answer", "commentary"}}
    result = {}
    for key,value in list(event["item"].items())[:32]:
        # 未知字段只留不可反向打印的短摘要，不把字段值、条目标识或原始事件带入报告。
        field_name = key if key in names else "field-" + hashlib.sha256(key.encode("utf8","replace")).hexdigest()[:12]
        descriptor = type(value).__name__
        if isinstance(value, str) and value in enums.get(key, set()):
            descriptor = value
        result[field_name] = descriptor
    return result


def parse_stream(data: bytes, *, project=False) -> dict:
    """核对完整 SSE 字节流，项目模式只调整已知推理元信息的识别，失败绝不交付部分答案。"""
    stream = _Stream(project=project is True)
    ended = False
    current = None
    event = None
    try:
        for name, payload in _frames(data):
            current = name
            event = None
            _require(not ended, "AFTER_COMPLETION")
            if payload == "[DONE]":
                _require(stream.usage is not None and name is None, "TRUNCATED")
                ended = True
                continue
            # 拒绝多义 JSON。原始事件只在本地验证，不用它组装任何工具调用。
            event = json.loads(payload, object_pairs_hook=_object, parse_constant=_invalid_number)
            if isinstance(event, dict):
                current = event.get("type", name)
            stream.consume(name, event)
            event = None
            current = None
        _require(stream.usage is not None, "TRUNCATED")
        return {"text": stream.text, "usage": stream.usage, "events": stream.events}
    except _Rejected as exc:
        code = exc.args[0]
    except (ValueError, TypeError, KeyError, AttributeError, IndexError, RecursionError, OverflowError):
        # 在异常处理块之外抛出，避免异常链携带原文、非法 JSON 或未知事件名。
        code = "INVALID_STREAM"
    # 只提供固定错误码、帧序号和安全类型，供兼容性复核使用。
    failure = ValueError(code)
    failure.event_type = _event_type(current)
    failure.event_number = len(stream.events) + 1
    failure.item_shape = item_shape(event)
    raise failure


# 无终态时无法从输出清单反查其他项。只接受一个助手消息、已知消息字段和非动作元数据。
_PARTIAL_FIELDS = {
    "response.created": {"response"},
    "response.in_progress": {"response"},
    "response.metadata": {"metadata"},
    "response.output_item.added": {"output_index", "item"},
    "response.output_item.done": {"output_index", "item"},
    "response.content_part.added": {"output_index", "item_id", "content_index", "part"},
    "response.content_part.done": {"output_index", "item_id", "content_index", "part"},
    "response.output_text.delta": {"output_index", "item_id", "content_index", "delta", "logprobs", "obfuscation"},
    "response.output_text.done": {"output_index", "item_id", "content_index", "text", "logprobs"},
}


def _partial_event(stream, name, event):
    """在完整流原有校验外要求连续编号和单一消息，结束帧只能验证已有增量，不能补写。"""
    kind = event["type"]
    allowed = _PARTIAL_FIELDS[kind] | {"type", "sequence_number", "response_id"}
    # 实测中转为开始、进行中和增量帧附加安全缓冲标志。仅明确关闭时可用片段，缓冲中的内容不得提前展示。
    if "safety_buffering" in event:
        _require(kind in {"response.created", "response.in_progress", "response.output_text.delta"})
        _require(event["safety_buffering"] is False)
        allowed.add("safety_buffering")
    _require(event.keys() <= allowed and not event.get("logprobs"))
    if kind == "response.metadata":
        # 无编号的附加元数据不参与正文排序，仍须核对内容形状及嵌套动作。
        _require(isinstance(event["metadata"], dict))
    else:
        _require("sequence_number" in event)
    if kind in _ITEMS:
        # 中断后不能确定多项输出的最终归属，连单独的推理项也不作为部分回答的依据。
        _require(event["item"]["type"] == "message")
    if kind in _LIFECYCLE:
        # 创建或进行中不应预先夹带输出，空对象、缺失字段也不能替代空数组。
        _require(event["response"]["output"] == [])
    if kind == "response.in_progress":
        _require(stream.phase == "empty" and kind not in stream.events)
    stream.consume(name, event)
    # 有些中转额外带回响应标识，出现时必须与本次创建帧一致。
    if "response_id" in event:
        _require(stream.response_id and event["response_id"] == stream.response_id)


_SPACE = re.compile(r"[ \t\r\n]*")
_CITATION = re.compile(r"[1-9][0-9]*")
_TEXT_START = re.compile(r'[ \t\r\n]*\{[ \t\r\n]*"text"[ \t\r\n]*:[ \t\r\n]*"')
_TEXT_UNIT = re.compile(r'[^"\\\x00-\x1f\ud800-\udfff]+|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})')


def _citation_tail(source, position):
    """正文闭合后只容许引用数组的合法前缀，拒绝第二个正文、额外命令或另一个对象。"""
    for token in (',', '"citations"', ':', '['):
        position = _SPACE.match(source, position).end()
        if not source.startswith(token, position):
            # 内层引用字段恰好被截断可以保留正文，但已收到的字符必须逐个匹配。
            _require(token.startswith(source[position:]))
            return
        position += len(token)
    # 只核对正整数编号和已闭合编号的唯一性，片段既不携带出处，也不推断已核实引用。
    seen = set()
    while True:
        position = _SPACE.match(source, position).end()
        if position == len(source):
            return
        # 截在数字中间时，后一项的前缀可以和前一项相同，例如 1 和 12。
        number = _CITATION.match(source, position)
        _require(number)
        if number.end() == len(source):
            return
        # 数字之后出现空白或分隔符才表示该编号已完整收到。
        _require(number.group() not in seen)
        seen.add(number.group())
        position = _SPACE.match(source, number.end()).end()
        # 允许截在编号或数组之后，闭合整个对象后则不能附带其他内容。
        if position == len(source):
            return
        if source[position] == "]":
            _require(source[position+1:].strip(" \t\r\n") in {"", "}"})
            return
        _require(source[position] == ",")
        position += 1


def _answer_prefix(source):
    """按虚构题要求的 text 在前、citations 在后的 JSON 结构，仅解码完整的正文字符。"""
    start = _TEXT_START.match(source)
    _require(start)
    position = start.end()
    # 先扫描不可拆分的转义单元。转义引号属于原文，只有未转义引号会结束正文。
    while unit := _TEXT_UNIT.match(source, position):
        position = unit.end()
    closed = source.startswith('"', position)
    if closed:
        _citation_tail(source, position+1)
    else:
        # 只丢弃尚未传完的合法转义，不能把非法转义或裸控制字符之前的文本误当成可信片段。
        _require(re.fullmatch(r'(?:\\(?:u[0-9a-fA-F]{0,3})?)?', source[position:]))
    text = json.loads(source[start.end()-1:position] + '"')
    if not closed and text and 0xD800 <= ord(text[-1]) <= 0xDBFF:
        # 高代理项必须等到低代理项到齐。若下一单元已不可能构成配对，整段失效。
        _require(re.fullmatch(r'(?:\\(?:u(?:[dD](?:[c-fC-F][0-9a-fA-F]?)?)?)?)?', source[position:]))
        text = text[:-1]
    text.encode("utf-8")
    return text if text.strip() else ""


def partial_text(data: bytes) -> str:
    """仅供上层已确认中断时使用。外层必须全是完整 SSE 帧，无可信片段或收到终态都返回空串。"""
    stream = _Stream()
    try:
        # _frames 允许无正文的心跳行。中断路径连尾部 id、注释等也必须等到空行才能确认边界。
        _require(isinstance(data, bytes))
        ending = data[-4:].replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        _require(ending.endswith(b"\n\n"))
        for name, payload in _frames(data):
            # 不跳过损坏帧或半个 UTF-8 字符。未知事件、完成帧及终止标记一律不能走片段回退。
            event = json.loads(payload, object_pairs_hook=_object, parse_constant=_invalid_number)
            _partial_event(stream, name, event)
        return _answer_prefix("".join(stream.deltas))
    except (_Rejected, ValueError, TypeError, KeyError, AttributeError, IndexError, RecursionError, OverflowError):
        # 不泄漏解析异常或原始字节。题号、禁止标记及尝试归属仍须由调用方独立核验。
        return ""
