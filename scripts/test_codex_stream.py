"""合成响应验证。所有字符串均为虚构数据，不调用任何模型或外部服务。"""
import copy
import json
import unittest

if __package__:
    from .codex_stream import parse_stream, partial_text
else:
    from codex_stream import parse_stream, partial_text


def events():
    """生成独立的双增量事件序列，每层正文副本保持独立，便于单独模拟一处失配。"""
    part = {"type": "output_text", "text": "虚构\n回答", "annotations": []}
    message = {"id": "msg_a", "status": "completed", "role": "assistant",
               "type": "message", "content": [part]}
    head = {"id": "resp_a", "status": "in_progress", "output": []}
    ref = {"output_index": 0, "content_index": 0, "item_id": "msg_a"}
    # 缓存和推理属于总量中的明细，未知原始字段不应回传。
    usage = {"input_tokens": 12, "output_tokens": 8, "total_tokens": 20,
             "input_tokens_details": {"cached_tokens": 2}, "output_tokens_details": {"reasoning_tokens": 1},
             "extra": "不应交付"}
    return [
        {"type": "response.created", "response": head},
        {"type": "response.in_progress", "response": copy.deepcopy(head)},
        {"type": "response.output_item.added", "output_index": 0,
         "item": dict(message, content=[], status="in_progress")},
        {"type": "response.content_part.added", **ref, "part": dict(part, text="")},
        {"type": "response.output_text.delta", **ref, "delta": "虚构"},
        {"type": "response.output_text.delta", **ref, "delta": "\n回答"},
        {"type": "response.output_text.done", **ref, "text": part["text"]},
        {"type": "response.content_part.done", **ref, "part": dict(part)},
        {"type": "response.output_item.done", "output_index": 0, "item": copy.deepcopy(message)},
        {"type": "response.completed", "response": dict(head, status="completed",
                                                        usage=usage, output=[message])},
    ]


def wire(rows, named=True):
    """构造完整 SSE 帧，可选是否带事件名，确保 data 内独立提供可核对的类型。"""
    lines = []
    for row in rows:
        if named:
            lines.append("event: " + row["type"])
        lines.extend(["data: " + json.dumps(row, ensure_ascii=False), ""])
    return ("\n".join(lines) + "\n").encode()


class StreamTests(unittest.TestCase):
    """覆盖完整结果、第九轮反例和兼容服务异常，不打印任何原始负载。"""

    def reject(self, data):
        """核对报错只给安全码与已清理的帧位置，原始异常链不得夹带正文。"""
        with self.assertRaises(ValueError) as caught:
            parse_stream(data)
        error = caught.exception
        self.assertRegex(str(error), r"^[A-Z_]+$")
        self.assertIsNone(error.__context__)
        self.assertGreater(error.event_number, 0)
        return error

    def test_complete(self):
        """验证标准序列、CRLF、心跳、无 event 名兼容、可选终止标记及元数据丢弃。"""
        rows = events()
        rows.insert(2, {"type": "response.metadata", "metadata": {"note": "不应交付"}})
        for index, row in enumerate(rows):
            row["sequence_number"] = index
        for data in (wire(rows), b": keepalive\n\n" + wire(rows, False).replace(b"\n", b"\r\n") + b"data: [DONE]\n\n"):
            result = parse_stream(data)
            self.assertEqual(result["text"], "虚构\n回答")
            self.assertNotIn("不应交付", str(result))
            self.assertEqual(result["events"], [row["type"] for row in rows])
            self.assertEqual(result["usage"]["total_tokens"], 20)
            self.assertEqual(result["usage"]["input_tokens_details"]["cached_tokens"], 2)

    def test_reasoning(self):
        """非工具推理摘要与文本不回传，类型不符或推理条目携带动作必须拒绝。"""
        rows = events()
        for row in rows:
            if "output_index" in row:
                row["output_index"] = 1
        item = {"id": "r1", "type": "reasoning", "summary": [{"type": "summary_text", "text": "内部摘要"}]}
        rows[-1]["response"]["output"].insert(0, item)
        rows[2:2] = [
            {"type": "response.output_item.added", "output_index": 0, "item": dict(item, summary=[])},
            {"type": "response.reasoning_summary_text.delta", "item_id": "r1", "output_index": 0,
             "summary_index": 0, "delta": "内部摘要"},
            {"type": "response.output_item.done", "output_index": 0, "item": copy.deepcopy(item)},
        ]
        self.assertNotIn("内部摘要", str(parse_stream(wire(rows))))
        item["summary"][0]["type"] = "function_call"
        self.reject(wire(rows))

    def test_actions(self):
        """分别在增量和终态插入第九轮所列动作，均不得交付。"""
        for kind in ("function_call", "custom_tool_call", "web_search_call", "local_shell_call",
                     "mcp_call", "computer_call", "apply_patch_call"):
            rows = events()
            rows[2]["item"]["type"] = kind
            self.reject(wire(rows))
            rows = events()
            rows[-1]["response"]["output"].append({"id": "x", "type": kind})
            self.reject(wire(rows))
        rows = events()
        rows[-1]["response"]["required_action"] = {"type": "tool"}
        self.reject(wire(rows))

    def test_relay_metadata(self):
        """真实中转添加两份消息元数据和一处审核占位，只能整块丢弃，不能生成附加动作。"""
        rows = events()
        for item in (rows[2]["item"], rows[8]["item"], rows[9]["response"]["output"][0]):
            item.update(metadata={"note": "不交付"}, internal_chat_message_metadata_passthrough={"private": "不外传"})
        moderation = {"tool_call": {}}
        rows.insert(5, {"type": "response.metadata", "metadata": {"openai_chatgpt_moderation_metadata": moderation}})
        result = parse_stream(wire(rows))
        self.assertEqual(result["text"], "虚构\n回答")
        self.assertNotIn("不交付", str(result))
        self.assertNotIn("不外传", str(result))
        # 同名空对象出现在其他位置、任何非空调用或非字典元数据都拒绝。
        for value in [{"name":"write"}, {"arguments":"payload"}, {"type":"function_call"}]:
            moderation["tool_call"]=value
            self.reject(wire(rows))
        moderation["tool_call"]={}
        for detail in [{"tool_call":{}},{"hidden":[{"type":"function_call"}]},"opaque"]:
            rows[2]["item"]["metadata"]=detail
            self.reject(wire(rows))
        rows[2]["item"]["metadata"]={}
        rows[5]["metadata"]={"tool_call":{}}
        self.reject(wire(rows))

    def test_finality(self):
        """拒绝截断、重复终态、第二条消息、额外正文和未知事件。"""
        rows = events()
        for cut in range(len(rows)):
            self.reject(wire(rows[:cut]))
        self.reject(wire(rows)[:-1])
        self.reject(wire(rows + rows[-1:]))
        self.reject(wire(rows + rows[4:5]))
        self.reject(wire(rows) + b"data: [DONE]\n\ndata: [DONE]\n\n")
        rows[-1]["response"]["output"].append(copy.deepcopy(rows[8]["item"]))
        self.reject(wire(rows))
        rows = events()
        rows[8]["item"]["content"].append(dict(rows[7]["part"]))
        self.reject(wire(rows))

    def test_identity_and_text(self):
        """核对每层文字、角色、状态、响应标识和输出位置，单点变化立即停止。"""
        for index, field, value in [(4, "delta", "篡改"), (4, "item_id", "另一个消息"),
                                    (5, "output_index", 1), (6, "text", "篡改"), (7, "content_index", True)]:
            rows = events()
            rows[index][field] = value
            self.reject(wire(rows))
        rows = events()
        response = rows[-1]["response"]
        for target, field in [(rows[7]["part"], "text"), (rows[8]["item"]["content"][0], "text"),
                              (response, "status"), (response, "id"), (response["output"][0], "role"),
                              (response["output"][0]["content"][0], "text")]:
            before = target[field]
            target[field] = "变更"
            self.reject(wire(rows))
            target[field] = before

    def test_compatibility_failures(self):
        """兼容服务的陌生类型用短摘要定位，不把原事件名或非法 JSON 写入诊断。"""
        rows = events()
        rows.insert(4, {"type": "response.虚构敏感字段", "text": "虚构正文"})
        failure = self.reject(wire(rows))
        self.assertEqual(str(failure), "UNEXPECTED_EVENT")
        self.assertEqual(failure.event_number, 5)
        self.assertRegex(failure.event_type, r"^unknown-[a-f0-9]{12}$")
        for bad in (b'data: {"type":1,"type":2}\n\n', b"data: [DONE]\n\n", b"data: {\n\n",
                    b"data: NaN\n\n", b"data: []\n\n", b"data: \xff\n\n"):
            self.reject(bad)
        self.reject(wire(events()).replace(b"event: response.created", b"event: forged"))

    def test_private_item_diagnostics(self):
        """诊断只说明第几个输出项和失败原因。额外字段名和任意原文均不可带出。"""
        for change,code in [({"id":""},"INVALID_ITEM_ID"),({"type":"意外类型"},"INVALID_ITEM_TYPE"),
                            ({"role":"意外身份"},"INVALID_ITEM_ROLE"),({"意外键":"意外值"},"INVALID_ITEM_FIELDS")]:
            rows=events()
            rows[2]["item"].update(change)
            failure=self.reject(wire(rows))
            self.assertEqual(str(failure),code)
            self.assertEqual(failure.event_number,3)
            self.assertNotIn("意外",str(vars(failure)))
            self.assertNotIn("msg_a",str(vars(failure)))

    def test_usage_and_sequence(self):
        """总量、明细、字段类型与顺序号均需可信，不能用部分用量填补未知数值。"""
        rows = events()
        for index, row in enumerate(rows):
            row["sequence_number"] = index
        rows[5]["sequence_number"] += 1
        self.reject(wire(rows))
        for usage in (None, {}, {"total_tokens": 1}, {"input_tokens": 1, "output_tokens": True, "total_tokens": 2},
                      {"input_tokens": 1, "output_tokens": 0, "total_tokens": 9}):
            rows = events()
            rows[-1]["response"]["usage"] = usage
            self.reject(wire(rows))


def fragments(*chunks):
    """将虚构回答按指定位置分成连续编号的助手增量，不补造终态。"""
    rows = events()[:5]
    delta = rows.pop()
    rows.extend(dict(delta, delta=chunk) for chunk in chunks)
    for index, row in enumerate(rows):
        row["sequence_number"] = index
    return rows


class PartialTests(unittest.TestCase):
    """只有明确中断才可投影现有增量，不能向上交付未验证的终态、元数据或引用。"""

    def test_split_answer(self):
        """穷举每个内层截断点。反斜杠、转义引号、换行、中文与代理对只能按完整字符出现。"""
        text = '题号甲 "虚构" \\ 标记\n🌈'
        raw = json.dumps({"text": text, "citations": [1, 2]})
        previous = ""
        for position in range(len(raw)+1):
            rows = fragments(*raw[:position])
            result = partial_text(wire(rows))
            # 新增合法增量只能延长可信前缀，不能倒退或混入 JSON 字段。
            self.assertTrue(result.startswith(previous))
            self.assertTrue(text.startswith(result))
            previous = result
        self.assertEqual(previous, text)
        for end in ("\\", r"\u", r"\u5", r"\u56", r"\u56d", r"\ud83c", r"\ud83c\udf0"):
            self.assertEqual(partial_text(wire(fragments('{"text":"虚构', end))), "虚构")

    def test_framing(self):
        """按帧截断可以保留已收文字。末尾非完整 UTF-8、JSON、事件或多义字段均整批拒绝。"""
        rows = fragments('{"te', 'xt":"虚构', '回答')
        raw = wire(rows, False).replace(b"\n", b"\r\n")
        self.assertEqual(partial_text(b": keepalive\r\n\r\n"+raw), "虚构回答")
        self.assertEqual(partial_text(wire(rows[:-1])), "虚构")
        # 特意切在最后一个汉字的字节中间，不能回退成上一帧的正文。
        complete = wire(rows)
        midpoint = complete.rfind("答".encode())+1
        for bad in (complete[:midpoint], complete[:-1], complete+b"data: {", complete+b"data: {\n\n",
                    complete+b"id: 5\n", complete+b": heartbeat\r\n",
                    complete+b"data: [DONE]\n\n", complete+b'event: response.output_text.delta\n\n',
                    complete.replace(b'"delta":', b'"delta":"bad","delta":', 1),
                    complete.replace(b"event: response.output_text.delta", b"event: forged", 1)):
            self.assertEqual(partial_text(bad), "")

    def test_safety_buffering(self):
        """复现真实中转的布尔缓冲位。只接受明确为假，启用、错误类型及位置均不能在终态前交付。"""
        rows = fragments('{"text":"虚构', '日期')
        for index in [0, 1, 4, 5]:
            rows[index]["safety_buffering"] = False
        self.assertEqual(partial_text(wire(rows)), "虚构日期")
        # 即使最后一帧已解除缓冲，前文仍可能未经核实，禁止按最后值整体放行。
        for value in [True, 0, None, 'false', {}]:
            for index in [0, 1, 4, 5]:
                changed = copy.deepcopy(rows)
                changed[index]["safety_buffering"] = value
                self.assertEqual(partial_text(wire(changed)), "")
        rows[2]["safety_buffering"] = False
        self.assertEqual(partial_text(wire(rows)), "")

    def test_boundaries(self):
        """业务帧须有连续序号和相同归属，不将相同字面值误判为重复序号。"""
        rows = fragments('{"text":"虚构', '甲', '甲')
        self.assertEqual(partial_text(wire(rows)), "虚构甲甲")
        for key, value in (("sequence_number", 5), ("sequence_number", 7), ("sequence_number", True),
                           ("response_id", "错响应"), ("item_id", "错消息"), ("output_index", 1),
                           ("content_index", 1), ("type", "response.unknown"), ("type", "response.failed")):
            self.assertEqual(partial_text(wire(rows[:-1]+[{**rows[-1], key: value}])), "")
        # 缺少任何业务序号都不能证明增量有序，即使受损的是正文之前的帧。
        for index in range(len(rows)):
            changed = copy.deepcopy(rows)
            del changed[index]["sequence_number"]
            self.assertEqual(partial_text(wire(changed)), "")
        # 不能因为开始帧中错误类型的输出容器恰好为空而接受整个回答。
        rows[0]["response"]["output"] = {}
        self.assertEqual(partial_text(wire(rows)), "")

    def test_actions_and_metadata(self):
        """限制内外层附加字段及动作，审核空占位和普通元数据不计入已收正文。"""
        rows = fragments('{"text":"仅此', '一条')
        metadata = {"note": "不可见", "openai_chatgpt_moderation_metadata": {"tool_call": {}}}
        rows.insert(5, {"type": "response.metadata", "metadata": metadata})
        self.assertEqual(partial_text(wire(rows)), "仅此一条")
        metadata["nested"] = [{"type": "function_call"}]
        self.assertEqual(partial_text(wire(rows)), "")
        # 输出项、增量和消息附加信息中的动作都不能被丢弃后继续取片段。
        rows.pop(5)
        for extra in ({"action": "执行"}, {"item": {"type": "message"}}, {"tools": ["写入"]}):
            self.assertEqual(partial_text(wire(rows[:-1]+[{**rows[-1], **extra}])), "")
        for extra in (dict(rows[2], output_index=1), dict(rows[3]), dict(rows[1]),
                      {"type": "response.function_call_arguments.delta", "delta": "写入"}):
            self.assertEqual(partial_text(wire(rows+[dict(extra, sequence_number=6)])), "")
        rows[2]["item"]["metadata"] = {"x": {"commands": ["写入"]}}
        self.assertEqual(partial_text(wire(rows)), "")

    def test_invalid_answer(self):
        """内层须是单个指定形状的对象，拒绝重复键、伪造正文、非法转义及注入其他输出。"""
        for raw in ('{"citations":[1],"text":"虚构"', '{"other":{"text":"虚构"', '{"text":12',
                    '{"text":"虚构","text":"重复"', '{"text":"甲","command":"执行"}',
                    '{"text":"甲","citations":[1]}{"text":"乙"}', '{"text":"甲","citations":[-1]',
                    '{"text":"甲","citations":[1,1]}', '{"text":"甲","citations":[1],"action":{}',
                    '{"text":"甲\n乙', r'{"text":"甲\q',
                    r'{"text":"甲\u4gz', r'{"text":"甲\udfff', r'{"text":"甲\ud800乙',
                    r'{"text":"甲\ud800\u5', r'{"text":"甲\ud800"'):
            self.assertEqual(partial_text(wire(fragments(raw))), "")

    def test_no_terminal_fallback(self):
        """原完整校验保持成功，结束事件不补正文。完整、冲突、重复终态均无片段回退。"""
        raw = '{"text":"虚构","citations":[1]}'
        rows = fragments(raw[:10], raw[10:])+events()[6:]
        rows[6]["text"] = raw
        rows[7]["part"]["text"] = raw
        rows[8]["item"]["content"][0]["text"] = raw
        rows[9]["response"]["output"][0]["content"][0]["text"] = raw
        # 仅缺少最终完成事件时，已核验的所有增量仍能当作片段，不交付引用。
        for index, row in enumerate(rows[6:], 6):
            row["sequence_number"] = index
        self.assertEqual(parse_stream(wire(rows))["text"], raw)
        self.assertEqual(partial_text(wire(rows[:-1])), "虚构")
        for data in (wire(rows), wire(rows+rows[-1:]), wire(rows)+b"data: [DONE]\n\n"):
            self.assertEqual(partial_text(data), "")
        # 未经增量支持的快照不能成为正文，也不能遮掉有冲突的后续事件。
        rows[6]["text"] = raw+"额外"
        self.assertEqual(partial_text(wire(rows[:7])), "")
        self.assertEqual(partial_text(wire(rows)), "")


if __name__ == "__main__":
    unittest.main()
