"""用内存管道、虚构 HTTP 请求和临时空库验证 W17 生命周期。不会创建客户端或网络连接。"""
import io
import queue
import sqlite3
from contextlib import closing, ExitStack
from copy import deepcopy
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from . import codex_probe as c
from . import project_lifecycle as life
from . import test_project_native as native
from .test_codex_trial import MODEL, native as request


# 以下是该版本的原生协议警告原文。仅用于核实允许的摘要，不会执行警告提及的列表请求。
_NOTICE = ("Full-history hydration is deprecated for paginated threads; omit `includeTurns` or set it to `false`, "
           "then page with `thread/turns/list` and `thread/items/list`.")


class _Pipe:
    """合成一条逐行标准输出，让实际严格解码器处理响应、通知和关闭标记。"""

    def __init__(self):
        """各进程使用不同的消息队列，终止时不能把此前消息留给下一次重开。"""
        self.rows = queue.Queue()

    def __iter__(self):
        """仅按本次虚构客户端的顺序交付已编码事件，遇到关闭标记即结束。"""
        return iter(self.rows.get, None)

    def send(self, **row):
        """每次只模拟一行标准输出，不触及真实管道或用户文件。"""
        self.rows.put(c.encode(row) + b"\n")

    def close(self):
        """模拟写端退出，重复关闭也不会产生新的业务消息。"""
        self.rows.put(None)


class _Fixture:
    """两次虚构进程共用一份本次登记的临时线程，支持逐项破坏工作区、回合、策略或记忆。"""

    def __init__(self, scenario, fault=""):
        """生成七项合成报文，只有本例动态标识可以作为新建线程和回合的返回值。"""
        self.scenario, self.fault = scenario, fault
        self.body = request("占位")
        meta = self.body["client_metadata"]
        self.owner = dict(threadId=meta["thread_id"], turnId=meta["turn_id"])
        self.records, self.requests = [], 0
        # 只拼接虚构占位名，启动器已替换为内存管道，不查询任何已安装客户端。
        self.binary = Path.cwd() / "虚构客户端.exe"

    def run(self, enabled=True):
        """仅替换网络、进程启动和静态模板摘要。保留原报文解码、请求归属、项目终态及记忆检查。"""
        def template(items, _root):
            """七项工具定义为虚构占位，仍检查实际角色、原指令、只读策略及唯一用户问题。"""
            return [items[1], items[2], items[5], items[6]]

        with ExitStack() as stack:
            stack.enter_context(patch.object(c.subprocess, "Popen", side_effect=AssertionError("禁止启动外部程序")))
            stack.enter_context(patch.object(c.NativeClient, "launch", side_effect=self.launch))
            stack.enter_context(patch.object(c, "context_items", side_effect=template))
            # 连本机环回端也只在内存模拟，离线测试不绑定真实端口。
            stack.enter_context(patch.object(life, "HTTPServer", side_effect=self.server))
            return life.probe(self.binary, MODEL, enabled=enabled, scenario=self.scenario)

    def launch(self, binary, root):
        """每次只创建内存管道和本例新库。模拟的第二次连接必须使用同一个目录，不重新建立记忆状态。"""
        if binary != self.binary:
            raise AssertionError("错用程序")
        if not self.records:
            self.root = root
            # 只造本轮需要核实的三项空白基线，重开复用同一库，不写任何会话内容。
            with closing(sqlite3.connect(root / "state/memories_1.sqlite")) as db:
                for name in ("stage1_outputs", "jobs", "consolidation_progress"):
                    db.execute("CREATE TABLE " + name + "(n INTEGER)")
                db.execute("INSERT INTO consolidation_progress VALUES(1)")
                db.commit()
        # 每组只有一次初始连接和一次按编号重读，第三次启动即代表探针越界。
        if root != self.root or len(self.records) >= 2:
            raise AssertionError("自动重发或换目录")
        self.records.append([])
        self.pipe = _Pipe()
        self.process = SimpleNamespace(stdin=Mock(), stdout=self.pipe, killed=False)
        self.process.stdin.write.side_effect = self.receive
        self.process.stdin.close.side_effect = self.pipe.close
        self.process.kill = lambda: setattr(self.process, "killed", True)
        self.process.wait = lambda timeout: 9 if self.process.killed else 0
        return self.process

    def server(self, address, handler):
        """只允许传入环回随机端口和本次收件器。用内存上下文模拟一次请求，不创建套接字。"""
        if address != ("127.0.0.1", 0) or handler is not life._Receiver:
            raise AssertionError("错误的收件端")
        self.endpoint = SimpleNamespace(server_port=18000, handle_request=self.post, close=lambda: None)
        return closing(self.endpoint)

    def post(self):
        """以真实接收器解析本轮定长虚构请求，只有收到正常本地流才产生模型输出事件。"""
        self.requests += 1
        if self.fault == "wrong_post":
            self.body["client_metadata"]["thread_id"] = "外来编号"
        data = c.encode(self.body)
        # 跳过网络构造，只将本例内存字节交给实际请求解析器。
        receiver = life._Receiver.__new__(life._Receiver)
        receiver.server, receiver.path = self.endpoint, self.endpoint.route + "/responses"
        receiver.rfile, receiver.wfile = io.BytesIO(data), io.BytesIO()
        receiver.headers, receiver.connection = Message(), Mock()
        receiver.headers["Content-Length"] = str(len(data))
        # 仅构造合成认证头的反例，验证接收端在取业务内容前拒绝认证。
        if self.fault == "credential":
            receiver.headers["Authorization"] = "虚构拒绝标记"
        # 不使用网络或真实客户端。未结束的请求不得收到本地生成的完成流。
        receiver.send_response = receiver.send_header = receiver.end_headers = Mock()
        receiver.do_POST()
        self.reply = receiver.wfile.getvalue()
        # 没有正常本地流就不注入任何助手输出，避免把故障误作完成。
        if self.reply:
            for method, params in self.events[6:]:
                self.pipe.send(method=method, params=params)

    def thread(self, active=False):
        """按本次线程构造活动、已关闭和重开后尚未加载三类状态，仅在重开时插入归属反例。"""
        second = len(self.records) == 2
        row = dict(id=self.owner["threadId"], ephemeral=False, cwd=str(self.root / "work"),
                   modelProvider="localcheck", turns=[], status=dict(type="active" if active else "idle"))
        if active or not hasattr(self, "events"):
            return row
        # 每次读取都使用原回执的独立副本，防止重开时的破坏反例改变初始终态。
        turn = deepcopy(self.end["turn"])
        turn["items"].insert(0, self.events[5][1]["item"])
        if self.scenario != "completed":
            turn.update(status="interrupted", items=turn["items"][:1])
        row["turns"] = [turn]
        # 首次终态查询应正常，错投只发生在返回同编号的第二个进程。
        if second:
            row["status"]["type"] = "notLoaded"
            self.damage(row, turn)
        return row

    def damage(self, thread, turn):
        """仅破坏这次重开副本的一项，不能修改首个客户端已经交付的原始回执。"""
        if self.fault == "cwd":
            thread["cwd"] = "其他工作区"
        if self.fault == "thread":
            thread["id"] = "错线程"
        # 同线程内也须排除错回合、额外回合及工具内容。
        if self.fault == "turn":
            turn["id"] = "错回合"
        if self.fault == "extra":
            thread["turns"].append(turn)
        # 即使身份完全匹配，问题被换或出现命令也不能通过。
        if self.fault == "prompt":
            turn["items"][0]["content"][0]["text"] = "另一题"
        if self.fault == "tool":
            turn["items"].append(dict(type="commandExecution"))
        if self.fault == "stale":
            turn["status"] = "inProgress"
        # 禁记忆的控制文件必须保持本次初始化时的内容。
        if self.fault == "memory":
            (self.root / "codex/memories/MEMORY.md").write_text("虚构变化", encoding="utf-8")

    def receive(self, wire):
        """只模拟本次协议允许的几个响应，额外命令、枚举、重新发送或进入其他线程一律使测试失败。"""
        row = c.decode_object(wire)
        self.records[-1].append(row)
        method = row["method"]
        if method == "initialized":
            return
        # 两次初始化都应返回同一临时安装，不允许测试偷换程序版本。
        if method == "initialize":
            result = dict(userAgent="bandi_local_check/" + life.CLIENT.version, codexHome=str(self.root / "codex"))
        elif method == "thread/start":
            # 采用已核对的策略字段。错误策略必须在发送用户题前被发现。
            result = dict(model=MODEL, modelProvider="localcheck", approvalPolicy="on-request",
                          approvalsReviewer="user", sandbox=dict(type="readOnly", networkAccess=False),
                          thread=self.thread(), cwd=str(self.root / "work"), instructionSources=[])
            if self.fault == "approval":
                result["approvalPolicy"] = "never"
        # 只有本次显式开启的回合才有用户输入；重开后重复请求会由调用次数断言识别。
        elif method == "turn/start":
            return self.start(row)
        elif method == "turn/interrupt":
            # 终态抢先到达时仍需等待请求回复。错投的终态不能当作原回合的停止证明。
            stopped = dict(self.end["turn"], status="interrupted", items=[])
            if self.fault == "wrong_stop":
                stopped["id"] = "错误回合"
            self.pipe.send(method="turn/completed", params=dict(self.end, turn=stopped))
            result = {}
        # 先查运行状态再查原回执。只有请求本轮回合正文时模拟特定版本提示。
        elif method == "thread/read":
            result = dict(thread=self.thread(active=not row["params"]["includeTurns"]))
            if row["params"]["includeTurns"]:
                self.notices()
                # 首个成功终态后到读取响应前仍可收到另一终态。不能只核对收到的第一帧。
                if self.fault == "repeated":
                    self.pipe.send(method="turn/completed", params=self.end)
        else:
            raise AssertionError("未批准的宿主调用")
        self.pipe.send(id=row["id"], result=result)

    def notices(self):
        """持久线程可有静态弃用提示和本回合的已读标记，不能借同名通知注入任意负载或改变原权限。"""
        self.pipe.send(method="deprecationNotice", emittedAtMs=1200, params=dict(
            details=None, summary="其他告警" if self.fault == "notice" else _NOTICE))
        if self.scenario != "completed" or len(self.records) != 1:
            return
        # 每个负例只污染一层，旧临时线程模板不会因本处额外通知而变宽。
        first = dict(type="turn", turnId=self.owner["turnId"] if self.fault != "unread" else "其他回合")
        state = dict(firstUnread=first, revision="非版本号" if self.fault == "revision" else str(uuid4()))
        payload = dict(threadId=self.owner["threadId"], readState=state)
        # 同一线程的已读通知也不能携带未授权字段。
        if self.fault == "attached":
            payload["additional"] = True
        self.pipe.send(method="thread/readState/changed", params=payload, emittedAtMs=1201)

    def start(self, row):
        """复用原项目测试的纯内存通知，替换为本例独立号和随机虚构题，审批请求不得触发任何响应。"""
        text = row["params"]["input"][0]["text"]
        self.body["input"][-1]["content"][0]["text"] = text
        with patch.multiple(native, OWNER=self.owner, PROMPT=text, ANSWER=life._ANSWER):
            self.end, self.events = native.notifications()
        # 反向审批伪装成同号启动回复时，不能交给宿主自动批准。
        if self.fault == "reverse":
            self.pipe.send(id=3, method="item/commandExecution/requestApproval")
            return
        self.pipe.send(id=3, result=dict(turn=dict(id=self.owner["turnId"], status="inProgress")))
        # 暂不发送助手增量，只有收到本地端的确切响应才可继续。
        for method, params in self.events[:6]:
            self.pipe.send(method=method, params=params)


class LifecycleTest(TestCase):
    """仅用新建本地夹具验证授权、归属、协议与恢复边界。合成回执不能作为真实引擎能力证据。"""

    def test_deny_before_start(self):
        """没有显式布尔授权、受控目标或合法路径时，在创建目录、进程或网络收件端前拒绝。"""
        with patch.object(life, "TemporaryDirectory") as directory, patch.object(life, "HTTPServer") as server:
            for enabled in (False, 1, "yes", None):
                with self.assertRaisesRegex(ValueError, "DISABLED"):
                    life.probe(Path.cwd(), MODEL, enabled=enabled)
            # 授权位有效也不能让相对路径或配置注入绕过固定程序检查。
            for binary, model in ((Path("相对路径"), MODEL), (Path.cwd(), "错误\n配置")):
                with self.assertRaises(ValueError):
                    life.probe(binary, model, enabled=True)
            directory.assert_not_called()
            server.assert_not_called()

    def test_only_owner(self):
        """错误目录、线程和回合在构造写入前均被拒绝。旧 P1 入口不会因新增核实路径而扩大权限。"""
        target = life._Target(Path("本轮虚构目录"), "自建", "原回合")
        life._negatives(target)
        for method in ("thread/list", "thread/resume", "command/exec", "fs/writeFile", "turn/start"):
            with self.assertRaisesRegex(ValueError, "HOST_DENIED"):
                life._command(target, target, method)
        # 旧入口必须仍在写入任何字节前拒绝新增控制方法。
        proc = SimpleNamespace(stdin=io.BytesIO())
        for method in ("thread/read", "turn/interrupt"):
            with self.assertRaisesRegex(ValueError, "HOST_DENIED"):
                c.send(proc, life._command(target, target, method))
        self.assertFalse(proc.stdin.getvalue())

    def test_reject_lookalike_notice(self):
        """只有本版无请求号的完整通知能分流。缺时点、布尔值、额外内容与伪装为已读变化的请求都不放行。"""
        row = dict(method="deprecationNotice", params=dict(summary=_NOTICE, details=None))
        for extra in ({}, dict(emittedAtMs=True), dict(emittedAtMs=-1), dict(emittedAtMs=1, action="附加")):
            inbox = life._Inbox()
            wrong = dict(row, **extra)
            inbox.put(wrong)
            # 无效外壳必须保留在待核实队列里，不能被通知白名单静默吸收。
            self.assertEqual(inbox.get_nowait(), wrong)
            self.assertFalse(inbox.notices)
        # 反向调用必须当场拒绝，绝不能以普通通知的名义绕过原审批策略。
        inbox = life._Inbox()
        inbox.put(dict(row, emittedAtMs=10, id=1))
        with self.assertRaisesRegex(ValueError, "UNEXPECTED_REQUEST"):
            inbox.get_nowait()

    def test_timeout_is_not_a_new_try(self):
        """模拟首轮收不到应答。只关闭首个进程和临时根，不开新线程、不调用模型或切换客户端。"""
        run = _Fixture("completed")
        with patch.object(life._Inbox, "get", side_effect=queue.Empty):
            with self.assertRaisesRegex(ValueError, "CLIENT_TIMEOUT"):
                run.run()
        # 超时仅留下本例首次启动尝试，不作恢复投递。
        self.assertEqual(len(run.records), 1)
        self.assertEqual(run.requests, 0)
        self.assertFalse(run.root.exists())

    def test_three_local_cases(self):
        """正常、定向中断和失联分开运行，原线程只查一次；失联后即使读到中断也不转为有停止回执。"""
        for scenario in ("completed", "interrupted", "lost"):
            with self.subTest(scenario=scenario):
                run = _Fixture(scenario)
                result = run.run()
                # 所有场景都只收一份当前题，不能把成功查询计作另一次投递。
                self.assertEqual(run.requests, 1)
                self.assertEqual(result["result"], "unknown" if scenario == "lost" else scenario)
                # 因客户端未加载旧会话，报告只证明原记录可读，不能宣称已重启执行或取得任何计费信息。
                self.assertEqual(result["reopened"]["threadStatus"], "notLoaded")
                self.assertTrue(result["fullReadDeprecated"])
                self.assertEqual(bool(run.reply), scenario == "completed")
                # 报告只交付状态，线程号和临时路径不出本例。
                self.assertNotIn(run.owner["threadId"], str(result))
                self.assertNotIn(str(run.root), str(result))
                self.assertFalse(run.root.exists())
                # 两份请求序列要分别核对，重开时只能查询该线程，不允许恢复发送或遍历。
                first, second = run.records
                self.assertEqual(sum(r["method"] == "turn/start" for r in first), 1)
                self.assertEqual([r["method"] for r in second], ["initialize", "initialized", "thread/read"])
                self.assertEqual(second[-1]["params"], dict(threadId=run.owner["threadId"], includeTurns=True))
                # 只有主动停止组可以发送原线程、原回合的定向中断。
                interrupts = [r["params"] for r in first if r["method"] == "turn/interrupt"]
                self.assertEqual(interrupts, [run.owner] if scenario == "interrupted" else [])

    def test_reject_before_success(self):
        """策略、反向请求、错误投递与迟到副本都必须阻断。故障时最多发送一次本题，不回显输入或本机路径。"""
        cases = {"approval": "APPROVAL", "reverse": "UNEXPECTED_REQUEST", "credential": "AUTH",
                 "wrong_post": "TURN_SCOPE", "cwd": "READ_SCOPE", "thread": "READ_SCOPE", "turn": "READ_TURN",
                 "extra": "READ_COUNT", "prompt": "READ_INPUT", "tool": "READ_ITEMS", "stale": "READ_OUTCOME",
                 "memory": "MEMORY_CHANGED", "wrong_stop": "PROJECT_SCOPE", "notice": "NOTICE",
                 "unread": "READ_STATE", "revision": "READ_STATE", "attached": "READ_STATE",
                 "repeated": "INCOMPLETE"}
        for fault, code in cases.items():
            with self.subTest(fault=fault):
                run = _Fixture("interrupted" if fault == "wrong_stop" else "completed", fault)
                with self.assertRaisesRegex(ValueError, "^" + code + "$"):
                    run.run()
                self.assertFalse(run.root.exists())
                self.assertLessEqual(run.requests, 1)
