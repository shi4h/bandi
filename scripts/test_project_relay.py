"""用内存套接字检查 W17 的一次性第三方传输。测试不解析真实地址，不启客户端，不读任何配置。"""
import http.client
import io
import pickle
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from unittest.mock import Mock, patch

from . import codex_probe as c
from . import project_relay as relay
from .test_codex_trial import MODEL, response, wire


CONFIG = relay.RelayConfig("https://target.invalid:8443/v1/", MODEL, "fictional-only-key")


def packet(index=0):
    """按 P1 两条消息协议生成编号不同的虚构投影，便于区分相同题换号和不同题并发。"""
    messages = (("developer", "只回答虚构样本"), ("user", c.encode({"题号": index}).decode()))
    return dict(model=MODEL, stream=True, store=False, input=[
        dict(type="message", role=role, content=[dict(type="input_text", text=text)]) for role, text in messages])


def reply(body, status=200, headers=b""):
    """拼出内存 HTTP 回包。可额外插入矛盾头或重定向，检验标准库解包后的传输约束。"""
    line = f"HTTP/1.1 {status} synthetic\r\n".encode()
    return line + b"Content-Type: text/event-stream; charset=utf-8\r\n" + headers + b"\r\n" + body


def reasoning_rows(text="仅交付此句"):
    """按助手正文 text（str）生成推理项带中转字典的回执，返回事件列表及三处独立推理项组成的元组。"""
    rows = response(text)
    for row in rows:
        if "output_index" in row:
            row["output_index"] = 1
    # 推理不是助手交付。三处元信息即使不同也只能检查、丢弃，不能进入客户端回执。
    items = [dict(type="reasoning", id="r", summary=[], content=[], encrypted_content="不转发",
                  metadata={"note": "不交付"}, internal_chat_message_metadata_passthrough={"private": i})
             for i in range(3)]
    rows[-1]["response"]["output"].insert(0, items[-1])
    rows[2:2] = [dict(type=f"response.output_item.{kind}", item=item, output_index=0)
                 for kind, item in zip(("added", "done"), items)]
    return rows, items


class RelayTests(unittest.TestCase):
    """每例都隔断解析和套接字连接，真实的 HTTP 编码器和 P1 流校验器只处理内存数据。"""

    def setUp(self):
        """先封死网络，再给每道题分配一根虚构连接。请求头与正文只保留在测试内存中。"""
        self.enterContext(patch("socket.getaddrinfo", side_effect=AssertionError("禁止解析地址")))
        self.enterContext(patch("socket.create_connection", side_effect=AssertionError("禁止联网")))
        self.factory = relay._connection
        self.open = self.enterContext(patch.object(relay, "_connection", side_effect=self.connection))
        self.outbox, self.inbox = [], []

    def connection(self, *args):
        """用 BytesIO 代替套接字的收发端，保留标准库实际 POST 序列化、头解析和分块读取。"""
        stream = Mock()
        out = io.BytesIO()
        self.outbox.append(out)
        stream.sendall.side_effect = out.write
        # 故意按次出队。底层即便偷偷跟随重定向或重试，也会留下额外的发送记录。
        stream.makefile.return_value = io.BytesIO(self.inbox.pop(0))
        client = http.client.HTTPConnection("target.invalid", 8443)
        client.connect = Mock(side_effect=lambda: setattr(client, "sock", stream))
        return client

    def test_project_reasoning_metadata(self):
        """W17 两次核对同一份回执均能丢弃非动作字典，不能改变 P1 原校验口径或输出推理内容。"""
        raw = wire(reasoning_rows()[0])
        self.inbox.append(reply(raw))
        gateway = relay.Relay(CONFIG, {"a": packet()}, enabled=True)
        accepted = gateway.send("a", packet())
        result = relay.trial._reply(accepted, MODEL, set(), project=True)
        self.assertEqual(result["text"], "仅交付此句")
        self.assertNotRegex(str(result), "不转发|不交付|private")
        with self.assertRaisesRegex(ValueError, "INVALID_REASONING"):
            relay.trial._reply(raw, MODEL, set())

    def test_project_reasoning_forgeries(self):
        """任一层的伪造动作、非字典及未登记字段都要阻止回执，终态也不能绕过增量帧检查。"""
        for position in range(3):
            for extra in ({"metadata": []}, {"internal_chat_message_metadata_passthrough": "不透明"},
                          {"metadata": {"nested": [{"type": "function_call"}]}},
                          {"internal_chat_message_metadata_passthrough": {"command": "越权"}}, {"other": {}}):
                rows, items = reasoning_rows()
                items[position].update(extra)
                with self.assertRaises(ValueError):
                    relay.trial._reply(wire(rows), MODEL, set(), project=True)

    def test_host_and_protocol(self):
        """只检查连接参数，不实际初始化证书或套接字，确保只有明确许可才选择明文连接。"""
        secure = self.enterContext(patch.object(http.client, "HTTPSConnection"))
        plain = self.enterContext(patch.object(http.client, "HTTPConnection"))
        tls = self.enterContext(patch.object(relay.ssl, "SSLContext"))
        self.factory(relay._target(CONFIG))
        # TLS 主机与端口必须来自登记基址，禁止退回默认服务或出错改用明文。
        tls.assert_called_once_with(relay.ssl.PROTOCOL_TLS_CLIENT)
        tls.return_value.load_default_certs.assert_called_once_with()
        secure.assert_called_once_with("target.invalid", 8443, timeout=75, context=tls.return_value)
        plain.assert_not_called()
        # 不带版本的基址也只允许一个 /responses，不能把越权路径藏入请求行。
        endpoint = relay._target(replace(CONFIG, base_url="http://[2001:db8::7]", allow_http=True))
        self.assertEqual(endpoint.path, "/responses")
        self.factory(endpoint)
        plain.assert_called_once_with("2001:db8::7", None, timeout=75)
        # 免于日志显示的配置也不应通过进程池序列化进入受控客户端。
        with self.assertRaises(TypeError):
            pickle.dumps(CONFIG)

    def test_closed_and_invalid_destinations(self):
        """默认关闭和异常目的地必须在拿到传输对象前失败，明文授权不能放宽地址路径。"""
        failed = relay.Relay(CONFIG, {"a": packet()})
        with self.assertRaises(ValueError):
            failed.send("a", packet())
        self.assertEqual(failed.report["attempts"], 0)
        # 用户信息、端口、隐藏路径和附加参数都会让接收方与批准的基址不再等价。
        for url in ("http://target.invalid", "ftp://target.invalid", "https://u@target.invalid",
                    "https://target.invalid:0", "https://target.invalid:70000", "https://target.invalid:/v1",
                    "https://target.invalid?", "https://target.invalid#ignored", "https://target.invalid\\x",
                    "https://target.invalid/%2f", "https://target.invalid/v1/../x", "https://target.invalid//v1",
                    "https://target.invalid/v1:/relay", "https://target.invalid/v1/[]",
                    "https://target.invalid/v1/responses", "https://target.invalid\r\nnext", "https://[bad"):
            # 即使整批已启用，任一非规范地址也必须在登记时被拒。
            with self.subTest(url=url), self.assertRaises(ValueError):
                relay.Relay(replace(CONFIG, base_url=url), {"a": packet()}, enabled=True)
        # 字符串形式的开关和非法头值不能靠隐式转换通过。
        for settings in (dict(allow_http=1), dict(model="x\r\n"), dict(token="x\n"), dict(token=""),
                         dict(limit=True), dict(limit=6), dict(limit=0)):
            with self.assertRaises(ValueError):
                relay.Relay(replace(CONFIG, **settings), {"a": packet()}, enabled=True)
        # 单独检查数值真不能被解释成宿主批准。
        with self.assertRaises(ValueError):
            relay.Relay(CONFIG, {"a": packet()}, enabled=1)
        self.open.assert_not_called()

    def test_projection_and_registration(self):
        """登记只接受最小投影，阻止意外带上工具、路径、额外角色、密钥及数字冒充布尔值。"""
        original = packet()
        for body in (dict(original, tools=[]), dict(original, model="other"), dict(original, stream=1),
                     dict(original, store=0), dict(original, input=original["input"][::-1])):
            with self.assertRaises(ValueError):
                relay.Relay(CONFIG, {"a": body}, enabled=True)
        # 不只检查顶层。原生角色内的附加内容也越过了预核的两条纯文本范围。
        for extra in ({"path": "synthetic"}, {"content": []}, {"type": "function_call"},
                      {"content": [dict(type="input_text", text="中" * 22000)]},
                      {"content": [dict(type="input_text", text=CONFIG.token)]}):
            body = packet()
            body["input"][0].update(extra)
            # UTF-8 超长按字节判定，中文不能按较小的字符数计算额度。
            with self.assertRaises(ValueError):
                relay.Relay(CONFIG, {"a": body}, enabled=True)
        # 同一正文不能靠另一个样本号多发一次，整批最多五题。
        for batch in ({}, {"../x": packet()}, {"a": packet(), "b": packet()}, {str(i): packet(i) for i in range(6)}):
            with self.assertRaises(ValueError):
                relay.Relay(CONFIG, batch, enabled=True)
        # 宿主只批准一题时，批次上限不能被默认的五题上限替代。
        with self.assertRaises(ValueError):
            relay.Relay(replace(CONFIG, limit=1), {"a": packet(), "b": packet(1)}, enabled=True)
        self.open.assert_not_called()

    def test_loopback_codex_metadata(self):
        """本机中转按客户端类型保留审核帧。核对固定标识、原始请求和带序号的完整回执。"""
        rows = response("虚构回答")
        rows.insert(6, dict(type="response.metadata", metadata={"openai_chatgpt_moderation_metadata": {"tool_call": {}}}))
        for index, event in enumerate(rows):
            event["sequence_number"] = index
        raw = wire(rows)
        for host in ("127.0.0.1", "[::1]", "localhost"):
            with self.subTest(host=host):
                config = replace(CONFIG, base_url=f"http://{host}:3425/v1", allow_http=True)
                self.inbox.append(reply(raw))
                gateway = relay.Relay(config, {"one": packet()}, enabled=True)
                self.assertEqual(gateway.send("one", packet()), raw)
                head, body = self.outbox[-1].getvalue().split(b"\r\n\r\n", 1)
                self.assertIn(b"User-Agent: Codex-Bandi", head.splitlines())
                self.assertEqual(body, c.encode(packet()))

    def test_approved_bytes_and_report(self):
        """登记后篡改原字典不能替换已批准数据。核实真实线格式与对外统计互相隔离。"""
        batch = {"a": packet()}
        gateway = relay.Relay(CONFIG, batch, enabled=True)
        # 登记后的输入对象仍属于调用者，不应因共享嵌套列表而被偷偷换掉。
        batch["a"]["input"][1]["content"][0]["text"] = "未批准"
        for name, body in (("a", batch["a"]), ("a", dict(packet(), tools=[])), ("b", packet())):
            with self.assertRaises(ValueError):
                gateway.send(name, body)
        self.open.assert_not_called()
        # 成功时只发一份 POST，模型只来自登记配置，字节数按 UTF-8 实际正文核对。
        raw = wire(response("虚构回答"))
        self.inbox.append(reply(raw))
        self.assertEqual(gateway.send("a", packet()), raw)
        head, payload = self.outbox[0].getvalue().split(b"\r\n\r\n", 1)
        # 请求路径精确到接口，密钥只能出现在指定的 Authorization 头。
        self.assertTrue(head.startswith(b"POST /v1/responses HTTP/1.1\r\n"))
        self.assertNotIn(b"User-Agent:", head)
        self.assertIn(b"\r\nAuthorization: Bearer " + CONFIG.token.encode(), head)
        self.assertEqual(payload, c.encode(packet()))
        # 外部修改返回值不能重启发送或改变证据；报告仅输出标量，无身份、地址和正文。
        report = gateway.report
        elapsed = report["http"][0]["elapsedMs"]
        self.assertIs(type(elapsed), int)
        self.assertGreaterEqual(elapsed, 0)
        # 逐字段等值查验可拦截后来意外新增的明文输出。
        self.assertEqual(report, dict(attempts=1, completed=1, http=[dict(
            index=0, status=200, attempts=1, requestBytes=len(payload), responseBytes=len(raw),
            elapsedMs=elapsed, verified=True)]))
        # 报告是快照，改写其中一行也不能重新获得发送机会。
        report["http"][0]["verified"] = False
        with self.assertRaises(ValueError):
            gateway.send("a", packet())
        self.assertTrue(gateway.report["http"][0]["verified"])
        self.assertNotIn(CONFIG.token, repr(CONFIG))
        self.open.assert_called_once()

    def test_five_distinct_chunked_answers(self):
        """明文另行开启后可接收五道独立分块流，批准次序保留在报告中，传输不依赖固定答题次序。"""
        config = replace(CONFIG, base_url="http://target.invalid/v1", allow_http=True)
        gateway = relay.Relay(config, {str(i): packet(i) for i in range(5)}, enabled=True)
        for i in reversed(range(5)):
            raw = wire(response("虚构回答", f"resp_{i}"))
            # 分块标记与 HTTP 头不属于模型响应字节，报告只计净载荷。
            chunks = f"{len(raw):x}\r\n".encode() + raw + b"\r\n0\r\n\r\n"
            self.inbox.append(reply(chunks, headers=b"Transfer-Encoding: chunked\r\n"))
            self.assertEqual(gateway.send(str(i), packet(i)), raw)
        # 登记序号不能因发送顺序逆转而丢失或重复。
        self.assertEqual(gateway.report["completed"], 5)
        self.assertEqual(sorted(row["index"] for row in gateway.report["http"]), list(range(5)))
        self.assertEqual(self.open.call_count, 5)

    def test_failed_exchanges_remain_spent(self):
        """失败也消耗本题。跳转、异常长度、错误流和返回敏感值都不能得到第二次发送机会。"""
        raw = wire(response("虚构回答"))
        for data in (reply(raw, 307, b"Location: https://other.invalid\r\n"), reply(raw, 500),
                     reply(raw, headers=b"Content-Length: 99999999\r\n"), reply(raw, headers=b"Content-Encoding: gzip\r\n"),
                     reply(raw, headers=b"Content-Type: text/event-stream\r\n"),
                     reply(raw, headers=b"Transfer-Encoding: chunked\r\nContent-Length: 12\r\n"),
                     reply(raw, headers=b"Content-Length: 4000000\r\n"), reply(raw + b"x" * (4 * 1024 * 1024)),
                     reply(raw.replace(MODEL.encode(), b"other")), reply(wire(response("返回" + CONFIG.token))),
                     reply(wire(response("返回" + CONFIG.token)).replace(b"fictional", b"\\u0066ictional")),
                     reply(raw[:-100]), reply(raw.replace(b'"assistant"', b'"tool"'))):
            # 独立批次间不复用授权或响应；每个异常都单独统计。
            gateway = relay.Relay(CONFIG, {"a": packet()}, enabled=True)
            self.inbox.append(data)
            # 即便包装过的异常也不允许把原文通过异常链泄出。
            before = self.open.call_count
            for _ in range(2):
                with self.assertRaises(ValueError) as caught:
                    gateway.send("a", packet())
                self.assertIsNone(caught.exception.__context__)
                self.assertNotIn(CONFIG.token, str(caught.exception))
            # 收到 200 也可能因错误流失败；保留状态供定位但绝不能算通过。
            self.assertEqual(self.open.call_count, before + 1)
            self.assertEqual(gateway.report["completed"], 0)
            self.assertEqual(gateway.report["http"][0]["status"], int(data[9:12]))

    def test_total_time_budget(self):
        """模拟建连耗尽预算及完整回包到达太迟，两者都不能被认作成功或再次提交。"""
        for times, written in (([0, 76, 76], False), ([0, 1, 76, 76], True)):
            gateway = relay.Relay(CONFIG, {"a": packet()}, enabled=True)
            self.inbox.append(reply(wire(response("虚构回答"))))
            # 只替换模块的时钟，不影响线程和测试框架运行时间。
            with patch.object(relay, "time") as clock, self.assertRaisesRegex(ValueError, "^RELAY_TIMEOUT$"):
                clock.monotonic.side_effect = times
                gateway.send("a", packet())
            row = gateway.report["http"][0]
            # 区分已写出但迟到与尚未写出的超时，二者均不能交付。
            self.assertEqual(row["elapsedMs"], 76000)
            self.assertEqual(bool(self.outbox[-1].getvalue()), written)
            self.assertFalse(row["verified"])

    def test_response_identity_and_timeout(self):
        """不同题不能共用响应身份。底层超时只保留安全码及已发生的尝试。"""
        gateway = relay.Relay(CONFIG, {str(i): packet(i) for i in range(3)}, enabled=True)
        self.inbox.extend([reply(wire(response("虚构回答")))] * 2)
        gateway.send("0", packet())
        with self.assertRaises(ValueError):
            gateway.send("1", packet(1))
        # 构造含敏感内容的底层错误，保证被抛弃且不能透过 __context__ 回溯。
        self.open.side_effect = TimeoutError(CONFIG.token)
        with self.assertRaises(ValueError) as caught:
            gateway.send("2", packet(2))
        self.assertNotIn(CONFIG.token, repr(caught.exception))
        self.assertIsNone(caught.exception.__context__)
        # 超时前没有 HTTP 响应，状态不能借用上一次的 200。
        self.assertEqual(gateway.report["attempts"], 3)
        self.assertEqual(gateway.report["completed"], 1)
        self.assertIsNone(gateway.report["http"][-1]["status"])

    def test_private_observer(self):
        """仅在 HTTP 头通过时交付本次流字节。观察到的块不能代替完整 SSE 校验或改变单次限额。"""
        raw = wire(response("虚构回答"))
        for status in (200, 307):
            self.inbox.append(reply(raw, status))
            chunks = []
            watch = relay.Watch(lambda: False, chunks.append)
            gateway = relay.Relay(CONFIG, {"a": packet()}, enabled=True)
            if status == 200:
                self.assertEqual(gateway.send("a", packet(), watch=watch), raw)
                self.assertEqual(b"".join(chunks), raw)
            else:
                with self.assertRaises(ValueError):
                    gateway.send("a", packet(), watch=watch)
                self.assertEqual(chunks, [])
            self.assertEqual(gateway.report["attempts"], 1)

    def test_disconnect_after_connect(self):
        """建连时原守卫的管道已关闭，不能写出正文或授权头，也不能重开第二次连接。"""
        self.inbox.append(reply(wire(response("虚构回答"))))
        gateway = relay.Relay(CONFIG, {"a": packet()}, enabled=True)
        with self.assertRaises(ValueError):
            gateway.send("a", packet(), watch=relay.Watch(lambda: True))
        self.assertEqual(self.outbox[0].getvalue(), b"")
        self.assertEqual(self.open.call_count, 1)
        self.assertEqual(gateway.report["completed"], 0)

    def test_silent_peer_interrupted(self):
        """对端始终不答复时由桌面断管触发本地 shutdown。没有远端终态，不登记成功或重试。"""
        closed, interrupted = threading.Event(), threading.Event()
        client = Mock()
        client.sock.shutdown.side_effect = lambda _how: interrupted.set()

        def wait():
            """模拟 POST 写完但迟迟没有后续响应字节，等待监视器关闭当前连接。"""
            closed.set()
            interrupted.wait(2)
            raise OSError()

        client.getresponse.side_effect = wait
        self.open.side_effect = None
        self.open.return_value = client
        gateway = relay.Relay(CONFIG, {"a": packet()}, enabled=True)
        with self.assertRaises(ValueError):
            gateway.send("a", packet(), watch=relay.Watch(closed.is_set))
        self.assertTrue(interrupted.is_set())
        client.request.assert_called_once()
        client.close.assert_called_once()
        self.assertEqual(gateway.report["completed"], 0)

    def test_concurrent_replay(self):
        """让首次调用停在连接前，同时重放相同题号，确认发送资格已消费且网络等待没有占据批次锁。"""
        gateway = relay.Relay(CONFIG, {"a": packet()}, enabled=True)
        started, release = threading.Event(), threading.Event()

        def block(*args):
            """暂时阻塞虚构连接，允许第二个线程在首个回答到达前触发重放。"""
            started.set()
            self.assertTrue(release.wait(3))
            return self.connection(*args)

        self.open.side_effect = block
        raw = wire(response("虚构回答"))
        self.inbox.append(reply(raw))
        # 两个工作线程分别代表首发与重放，避免重放在单线程队列里被动串行。
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(gateway.send, "a", packet())
            self.assertTrue(started.wait(3))
            # 第二次发送应立即失败，不能等待首题结果再放行。
            try:
                with self.assertRaises(ValueError):
                    pool.submit(gateway.send, "a", packet()).result(timeout=2)
            finally:
                # 即使重放断言失败，也让首个线程退出，避免把失败误报成测试超时。
                release.set()
            self.assertEqual(first.result(), raw)
        self.open.assert_called_once()
