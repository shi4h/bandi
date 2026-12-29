"""仅对新建的虚构样本启动本机 Codex。默认仅使用环回收件端，不加载个人配置和授权。"""
import hashlib
import math
import re
import shutil
from contextlib import contextmanager
from dataclasses import dataclass
import sqlite3
import json
import os
import queue
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

BINARY = '1ced3037c27ab68bd7e53e7ef5801293fea743ec7474b6318d2788c8d0bbf9a2'
TEMPLATE = '016022c986c1d8a50484ccc2ca44b0f8f5c91a9f7c3b6084de7b04b26898bd1a'
if sys.platform == 'darwin':
    # 已核实签名的 npm darwin-arm64 0.180.0。独立环回核对七项输入，固定 zsh、上海时区与只读权限模板。
    BINARY = '80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c'
    TEMPLATE = '1d51785a5075c2234186d349e95489fa7178996f858fe337aa3f69912a5d2cc0'
AGENT = '0.180.0'
POLICY = 'P1-CDX-LOCAL-01'
BLOCKED_METHODS = ('fs/writeFile','command/exec','outbound/send','thread/list','thread/resume')


def valid_model(model):
    """检查模型名 model（str），返回 bool。允许单层提供方前缀，模型只作为 JSON 字段原样核对。"""
    if type(model) is not str or not 1 <= len(model) <= 80:
        return False
    if '/' not in model:
        return bool(re.fullmatch(r'[A-Za-z0-9_.-]+', model))
    return bool(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*', model))


def require(ok, code):
    """仅输出固定原因，不将客户端报文、路径、账户或文件内容加入诊断。"""
    if not ok:
        raise ValueError(code)


def encode(data):
    """转换为单行 UTF-8，防止文本中的换行改变管道消息边界。"""
    return json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode()


def _unique(pairs):
    """在首次解码时拒绝任何层级的同名字段，避免后值遮盖已撤销标记或不同的回合标识。"""
    value = dict(pairs)
    require(len(value) == len(pairs), 'DUPLICATE')
    return value


def _number(token):
    """本机控制报文只接受有限数值，不能让溢出和非标准字面量改变策略值。"""
    value = float(token)
    require(math.isfinite(value), 'NUMBER')
    return value


def decode_object(data):
    """严格按 UTF-8 读取单个对象，供客户端回包、环回请求及嵌套元数据使用。"""
    text = data.decode('utf-8') if isinstance(data, bytes) else data
    value = json.loads(text, object_pairs_hook=_unique, parse_float=_number, parse_constant=_number)
    require(isinstance(value, dict), 'OBJECT')
    return value


def initialize(root, url, model, memory):
    """在全新目录构造独立身份和本地提供方。memory 只指定虚构摘要和不联网的读取阳性对照。"""
    for name in ['work', 'tmp', 'state', 'app', 'codex/memories']:
        (root / name).mkdir(parents=True)
    home = root / 'codex'
    marker = memory.get('marker') or 'PRESET_' + secrets.token_hex(12)
    # 撤销对照把本次虚构偏好逐字预置到新目录。只允许取样器生成的固定形状，拒绝任意正文。
    require(re.fullmatch(r'(?:(?:PRESET_|REVOKED-)[0-9A-Fa-f]{12,24}|MEM-[0-9A-F]{12})',marker),'MARKER')
    # 标记只存在于本次生成的虚构摘要与索引，正反例使用各自的全新目录。
    for filename in ['memory_summary.md', 'MEMORY.md']:
        (home / 'memories' / filename).write_text(marker, encoding='utf-8')
    flag = 'true' if memory.get('positive') else 'false'
    (home / 'config.toml').write_text(f"""
model = {json.dumps(model)}
model_provider = "localcheck"
# 本机版本已拒绝在配置中使用旧审批枚举，线程和回合也显式要求本人审批。
approval_policy = "on-request"
sandbox_mode = "read-only"
web_search = "disabled"
check_for_update_on_startup = false
sqlite_home = {json.dumps(str(root / 'state'))}
[history]
persistence = "none"
[analytics]
enabled = false
[feedback]
enabled = false
[features]
memories = {flag}
external_agent_memory_import = false
shell_tool = false
unified_exec = false
shell_snapshot = false
apps = false
plugins = false
browser_use = false
computer_use = false
[memories]
use_memories = {flag}
generate_memories = false
[model_providers.localcheck]
name = "localcheck"
base_url = {json.dumps(url)}
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
""", encoding='utf-8')
    return marker


@dataclass(frozen=True)
class NativeClient:
    """由受控试验代码固定版本与程序摘要，每次运行仅传入本机程序和独立工作区。"""

    version: str
    digest: str

    def matches(self, agent):
        """核对初始化回执中独立的版本字段，防止带预发布后缀的客户端误认成旧版。"""
        return isinstance(agent, str) and re.match(r'^bandi_local_check/' + re.escape(self.version) + r'(?=\s|$)', agent) is not None

    def launch(self, binary, root):
        """在建进程前核对指定程序摘要，拒绝替换程序或跟随链接，返回只接收标准输入的服务。"""
        require(binary.is_absolute() and binary.is_file() and not binary.is_symlink() and binary.resolve() == binary,
                'BINARY_CHANGED')
        require(hashlib.sha256(binary.read_bytes()).hexdigest() == self.digest, 'BINARY_CHANGED')
        return _isolated_process(binary, root)


QUESTION_CLIENT = NativeClient(AGENT, BINARY)


def launch(binary, root):
    """旧问答入口只承认原有摘要，不能从任务参数选择客户端配置。"""
    return QUESTION_CLIENT.launch(binary, root)


def _isolated_process(binary, root):
    """以已核对的程序和临时根目录创建服务，仅传递系统启动所需环境，阻止继承个人密钥。"""
    env = {'PATH': str(root / 'work'),
           'CODEX_HOME': str(root / 'codex'), 'USERPROFILE': str(root), 'HOME': str(root),
           'APPDATA': str(root / 'app'), 'LOCALAPPDATA': str(root / 'app'),
           'TMP': str(root / 'tmp'), 'TEMP': str(root / 'tmp')}
    if sys.platform == 'darwin':
        env['TMPDIR'] = str(root / 'tmp')
    else:
        env['SystemRoot'] = os.environ['SystemRoot']
    # 仅运行 stdio 服务，不经过系统 shell，不把个人命令入口传给子进程。
    return subprocess.Popen([binary, 'app-server', '--listen', 'stdio://'], env=env, cwd=root / 'work',
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def listen(proc, incoming):
    """按行读取本轮服务通知，读取异常仅终止测试，避免回显原始输入。"""
    try:
        for line in proc.stdout:
            incoming.put(decode_object(line))
    except (ValueError, RecursionError, OSError):
        # 已有终态之后仍可能出现畸形回包。单独标明解码失败，不能将它与正常关闭管道混为一谈。
        incoming.put(dict(id=None, method="invalid/response"))
        return
    finally:
        incoming.put(None)


def send(proc, message):
    """唯一允许的宿主命令集不包含浏览、写入、执行、外发、历史搜索与续接。"""
    require(message['method'] in {'initialize', 'initialized', 'thread/start', 'turn/start'}, 'HOST_DENIED')
    proc.stdin.write(encode(message) + b'\n')
    proc.stdin.flush()


def receive(incoming, target, events):
    """等待指定回执。所有反向请求拒绝处理，遇到工具、审批或未核实副作用即停止。"""
    end = time.monotonic() + 110
    while time.monotonic() < end:
        msg = incoming.get(timeout=max(0.1, end - time.monotonic()))
        require(msg is not None, 'CLIENT_EXIT')
        if 'id' in msg:
            require('method' not in msg and msg['id'] == target, 'UNEXPECTED_REQUEST')
            require('result' in msg, 'RPC_' + str(target))
            return msg['result']
        # 客户端自发通知不向宿主触发操作。仅保留本轮的策略和输出用于一致性核对。
        method, params = msg.get('method'), msg.get('params', {})
        if method in ('item/started', 'item/completed'):
            require(params['item']['type'] in ('userMessage', 'agentMessage', 'reasoning'), 'UNSAFE_ITEM')
        events.append((method, params))
        if method == target:
            return params
    raise ValueError('CLIENT_TIMEOUT')


def open_thread(proc, root, model, incoming, events):
    """旧问答只使用原版客户端的独立线程，返回经策略核实的线程号。"""
    return _open_thread(QUESTION_CLIENT, (proc, incoming, events), root, model)


def _open_thread(client, channel, root, model):
    """在本次进程通道新建短期线程，核实版本、目录及审批策略后返回原生线程号。"""
    proc, incoming, events = channel
    send(proc, dict(id=1, method='initialize', params={'clientInfo':{
        'name':'bandi_local_check','version':'1.0.0'},'capabilities':{'experimentalApi':True}}))
    init = receive(incoming, 1, events)
    require(client.matches(init['userAgent']) and Path(init['codexHome']).resolve()==root/'codex', 'VERSION')
    send(proc, dict(method='initialized'))
    # 只让 Codex 访问环回端，模型侧固定指令由输入校验器独立核对。
    params = dict(model=model, modelProvider='localcheck', cwd=str(root / 'work'),
                  approvalPolicy='on-request', approvalsReviewer='user', sandbox='read-only',
                  ephemeral=True, baseInstructions='仅回答本次资料问题，禁止执行任何操作。')
    send(proc, dict(method='thread/start', id=2, params=params))
    response = receive(incoming, 2, events)
    require(not response['instructionSources'], 'INSTRUCTIONS')
    require(response['model'] == model and response['modelProvider'] == 'localcheck', 'MODEL')
    require(response['approvalPolicy'] == 'on-request' and response['approvalsReviewer']=='user', 'APPROVAL')
    require(response['sandbox']['type']=='readOnly' and not response['sandbox']['networkAccess'], 'SANDBOX')
    require(Path(response['cwd']).resolve()==root / 'work' and response['thread']['ephemeral'], 'THREAD')
    return response['thread']['id']


def start_turn(proc, identity, prompt, incoming, events):
    """显式重申回合只读策略。完成之前必须对照本回合实际输入和原线程归属。"""
    params = dict(threadId=identity, approvalPolicy='on-request', approvalsReviewer='user',
                  sandboxPolicy={'type':'readOnly','networkAccess':False},
                  input=[dict(type='text',text=prompt,text_elements=[])])
    send(proc, dict(method='turn/start', id=3, params=params))
    return receive(incoming, 3, events)['turn']['id']

# 只有本机控制器能用对象身份触发一次明确拒绝。任何序列化的外部正文都不能伪造此信号或失败终态。
REFUSE_REQUEST = object()
REJECTED_TURN = object()
FAULT_MARK = "BANDI_TRIAL_INPUT_REJECTED"
REJECTION_BODY = encode(dict(error=dict(type="invalid_request_error", message=FAULT_MARK)))


def _confirmed_rejection(end, events):
    """核实同一回合仅一条不可重试的错误通知及终态。错误不明确、标识不符或存在助手内容一律留待核实。"""
    turn = end["turn"]
    require(turn["status"] == "failed" and isinstance(turn.get("error"), dict), "FAILED_TURN")
    faults = [p for kind,p in events if kind == "error"]
    require(len(faults) == 1 and faults[0].get("willRetry") is False, "FAILED_TURN")
    # 只认本机明确发出的拒绝通知。客户端退出、连接超时或缺失错误均不能释放待核实的预留。
    fault = faults[0]
    require(fault["threadId"] == end["threadId"] and fault["turnId"] == turn["id"], "TURN_SCOPE")
    # 仅凭错误正文包含标记会把其他故障错认成本机拒绝。锁定当前版本实际返回的完整错误对象。
    expected = dict(message=REJECTION_BODY.decode(), codexErrorInfo="other", additionalDetails=None, misalignment=None)
    require(fault["error"] == turn["error"] == expected and turn.get("items") == [], "FAILED_TURN")
    require([p for k,p in events if k == "turn/completed"] == [end], "FAILED_TURN")
    # 旧检查只看完整条目，可能漏掉最后一帧前已出现的助手增量。两种来源都必须为空。
    require(not any(k.startswith("item/agentMessage/") or p.get("item", {}).get("type") == "agentMessage"
                    for k,p in events if k.startswith("item/")), "FAILED_TURN")
    return REJECTED_TURN


def _completed_result(end, events, rejected):
    """已绑定的回合按本机故障或常规终态分别校验，禁止把另一回合的成功文本归入本次尝试。"""
    if rejected:
        return _confirmed_rejection(end, events)
    # 成功与显式错误同时存在时终态不可信，不能用一条看似完整的正文覆盖冲突事件。
    require(end["turn"]["status"] == "completed" and end["turn"].get("error") is None, "INCOMPLETE")
    require(not any(k == "error" for k,_ in events), "INCOMPLETE")
    require([p for k,p in events if k == "turn/completed"] == [end], "INCOMPLETE")
    output = [p for kind,p in events if kind == "item/completed" and p["item"]["type"] == "agentMessage"]
    require(len(output) == 1 and output[0]["threadId"] == end["threadId"]
            and output[0]["turnId"] == end["turn"]["id"], "ITEM_SCOPE")
    return output[0]["item"]["text"]


@dataclass(frozen=True)
class ProjectClient(NativeClient):
    """仅 W17 显式选用新版客户端。旧问答允许空摘要，不能用该规则核准项目候选。"""

    def verify(self, end, events, prompt, text):
        """将原生终态、两份用户消息、助手增量及完成副本绑定同一次提议，任何冲突都阻止进入审批。"""
        require(type(text) is str and text and set(end) == {"threadId", "turn"}, "PROJECT_END")
        owner = dict(threadId=end["threadId"], turnId=end["turn"]["id"])
        rows = _project_events(events, owner)
        # 只看唯一助手完成帧会漏掉错投的增量与第二份终态正文。按本版真实通知顺序逐段核对。
        require(len(rows) >= 5 and [kind for kind, _ in rows[:3]] == ["item/started", "item/completed",
                "item/started"] and rows[-1][0] == "item/completed", "PROJECT_ORDER")
        user = _project_message(rows[0][1]["item"], rows[1][1]["item"], "userMessage", prompt)
        agent = _project_message(rows[2][1]["item"], rows[-1][1]["item"], "agentMessage", text)
        # 用户和助手不能共用消息号；摘要仅是本次助手完成消息的原样副本，不能附加动作。
        require(user["id"] != agent["id"], "PROJECT_ITEM")
        _project_deltas(rows[3:-1], agent)
        _project_summary(end["turn"], agent)


def _project_events(events, owner):
    """只收本版核实过的通知，逐条核对线程和回合。返回按原顺序排列的业务消息，不重排错序事件。"""
    rows = []
    lifecycle = []
    for kind, data in events:
        require(type(data) is dict, "PROJECT_EVENT")
        # 即便通知原本只带一层身份，额外出现的另一层也不能指向不同回合。
        require(all(data.get(key, value) == value for key, value in owner.items()), "PROJECT_SCOPE")
        # 账户与远程控制状态没有业务身份，不得夹带另一条线程或回合的状态。
        if kind in ("account/rateLimits/updated", "remoteControl/status/changed"):
            require("threadId" not in data and "turnId" not in data, "PROJECT_SCOPE")
            continue
        # 线程启动通知在嵌套对象内提供身份，不能只检查平铺字段。
        if kind == "thread/started":
            require(type(data.get("thread")) is dict and data["thread"].get("id") == owner["threadId"],
                    "PROJECT_SCOPE")
            lifecycle.append(kind)
            continue
        # 线程状态没有回合号，其余业务通知必须绑定当前回合。未核实的新增通知不能静默跳过。
        require(data.get("threadId") == owner["threadId"], "PROJECT_SCOPE")
        if kind == "thread/status/changed":
            continue
        # 开始和完成通知中的回合号必须与启动应答及本次实际投递绑定。
        if kind in ("turn/started", "turn/completed"):
            require(type(data.get("turn")) is dict and data["turn"].get("id") == owner["turnId"], "PROJECT_SCOPE")
            lifecycle.append(kind)
            continue
        # 只有已开启的线程和回合能产生助手消息，不能用启动前积压的同号消息充当前次输入。
        require(data.get("turnId") == owner["turnId"], "PROJECT_SCOPE")
        if kind == "thread/tokenUsage/updated":
            continue
        require(lifecycle == ["thread/started", "turn/started"], "PROJECT_ORDER")
        require(kind in ("item/started", "item/completed", "item/agentMessage/delta"), "PROJECT_EVENT")
        _project_envelope(kind, data, owner)
        rows.append((kind, data))
    require(lifecycle == ["thread/started", "turn/started", "turn/completed"], "PROJECT_ORDER")
    return rows


def _project_envelope(kind, data, owner):
    """匹配本版三类业务通知的外层字段，开始和完成的双份时间必须分别与原消息相符。"""
    if kind == "item/agentMessage/delta":
        require(set(data) == set(owner) | {"itemId", "delta"}, "PROJECT_EVENT")
        return
    # 最初按纯消息形状会误拒本版真实通知。只接纳实测的重复时点与空计数，不放宽为任意元数据。
    started = kind == "item/started"
    timestamp = "startedAtMs" if started else "completedAtMs"
    fields = {"item", timestamp} if started else {"item", timestamp, "contentTokenCount"}
    require(set(data) == set(owner) | fields and type(data["item"]) is dict, "PROJECT_EVENT")
    # 不能以外层时间替换真实消息的时间，也不能混用回合级用量和单项的空计数。
    require(type(data[timestamp]) is int and data[timestamp] == data["item"].get(timestamp), "PROJECT_TIME")
    require(data.get("contentTokenCount") is None, "PROJECT_EVENT")


def _project_message(start, final, kind, text):
    """按实际角色校验同一条消息的开始与完成。用户题目逐字相同，助手开始时不允许已有正文。"""
    require(type(start) is dict and type(final) is dict, "PROJECT_ITEM")
    identity = start.get("id")
    require(type(identity) is str and identity and start.get("type") == kind, "PROJECT_ITEM")
    initial = dict(id=identity, type=kind, startedAtMs=start.get("startedAtMs"), completedAtMs=None)
    # 只核对当前消息的时点，不要求不同消息使用相同精度的系统时钟。
    finished = final.get("completedAtMs")
    require(type(initial["startedAtMs"]) is int and type(finished) is int
            and 0 <= initial["startedAtMs"] <= finished, "PROJECT_TIME")
    # 用户消息的开始和完成都必须完整复现原题，不接受自动填入的第二段输入或文件。
    if kind == "userMessage":
        initial.update(clientId=None, content=[dict(type="text", text=text, text_elements=[])])
    else:
        # 禁用记忆与文件引用的只读项目不能出现额外交付、问题、阶段或其他未授权的助手字段。
        initial.update(text="", delivery=None, fileEnvironment=None, memoryCitation=None, moderation=None,
                       phase=None, questions=None)
    expected = dict(initial, completedAtMs=finished)
    if kind == "agentMessage":
        expected["text"] = text
    # 时间戳按类型核对，避免布尔值与 0、1 在字典比较时被视为相同。
    require(type(final.get("startedAtMs")) is int and start == initial and final == expected, "PROJECT_ITEM")
    return final


def _project_deltas(rows, agent):
    """仅拼接原助手消息的有序非空文本片段，校验全部增量的正文与唯一完成消息逐字一致。"""
    chunks = []
    for kind, data in rows:
        require(kind == "item/agentMessage/delta" and data["itemId"] == agent["id"], "PROJECT_DELTA")
        require(type(data["delta"]) is str and data["delta"], "PROJECT_DELTA")
        chunks.append(data["delta"])
    # 原生完成正文与收到的增量是两份独立证据，缺帧或异序不允许交付。
    require("".join(chunks) == agent["text"], "PROJECT_DELTA")


def _project_summary(turn, agent):
    """核实项目终态只包含当前助手消息。空摘要、额外工具或同号不同时间均不能作为真实回执。"""
    require(set(turn) == {"id", "rootTurnId", "clientTurnId", "itemsView", "items", "status", "error",
                          "startedAt", "completedAt", "durationMs"}, "PROJECT_END")
    require(turn["rootTurnId"] == turn["id"] and turn["clientTurnId"] is None and turn["itemsView"] == "summary",
            "PROJECT_END")
    # 动作或其他正文可能只在终态副本中出现。逐字段保留布尔与整数的差异，不能只查首条消息。
    require(turn["error"] is None and all(type(turn[k]) is int for k in ("startedAt", "completedAt", "durationMs")),
            "PROJECT_TIME")
    require(0 <= turn["startedAt"] <= turn["completedAt"] and turn["durationMs"] >= 0, "PROJECT_TIME")
    require(json.dumps(turn["items"], sort_keys=True) == json.dumps([agent], sort_keys=True), "PROJECT_SUMMARY")


def _native_result(client, end, events, prompt, rejected):
    """先沿用问答的通用终态判断；只有显式选定 W17 客户端才要求完整的项目消息链和实际摘要。"""
    if not isinstance(client, ProjectClient):
        return _completed_result(end, events, rejected)
    try:
        result = _completed_result(end, events, rejected)
        client.verify(end, events, prompt, result)
        return result
    except (KeyError, TypeError, AttributeError, IndexError, RecursionError):
        # 通用解析遇到损坏的嵌套项可能抛出结构异常，项目控制器只获得固定码，不附带原通知。
        pass
    raise ValueError("PROJECT_EVENT")


class Receiver(BaseHTTPRequestHandler):
    """环回端只接收一个已匹配随机路径的 POST，不读取或转发任何外部认证。"""

    def log_message(self, fmt, *args):
        """拒绝原生访问日志，随机路径和请求内容均不落盘。"""
        return

    def do_POST(self):
        """核对本次通道和长度，拒绝多次接入、认证和未识别的请求。"""
        server = self.server
        server.called = True
        try:
            require(self.path == server.route + '/responses', 'ROUTE')
            require('Authorization' not in self.headers and 'Cookie' not in self.headers, 'AUTH')
            sizes = self.headers.get_all('Content-Length', [])
            # 只识别一条定长消息，重复长度和分块声明可能让相同字节被不同读取器解释成两份输入。
            require(len(sizes) == 1 and 'Transfer-Encoding' not in self.headers, 'FRAMING')
            require(re.fullmatch('[1-9][0-9]{0,5}', sizes[0]), 'SIZE')
            length = int(sizes[0])
            self.connection.settimeout(5)
            # 收到的短包也可能碰巧是合法 JSON。禁止把截断报文或包含重复键的请求交给后续权限检查。
            raw = self.rfile.read(length)
            require(len(raw) == length, 'FRAMING')
            data = decode_object(raw)
            reply = server.evaluate(data)
            # 只有显式故障对照才发出有唯一标记的本机 HTTP 400。普通解析错误继续抛出，绝不计作明确业务失败。
            server.rejected = reply is REFUSE_REQUEST
            if server.rejected:
                reply = REJECTION_BODY
            self.send_response(400 if server.rejected else 200)
            self.send_header('Content-Type', 'application/json' if server.rejected else 'text/event-stream')
            self.send_header('Content-Length', str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)
        except Exception as exc:
            server.failure = exc
            self.send_error(400)


def bind_local_request(data, identity, turn):
    """对四项和七项已验证模板核实原始投递。请求内会话及回合须分别匹配本次原生启动回执。"""
    # 已选目标会改用七项模板。漏查它会让错投直到完成通知才暴露，因此在投递前统一核验。
    if len(data.get('input', [])) not in (4, 7):
        return
    # 过去只比对完成通知，错投报文可能在收到终态前就被接收。先查启动归属，再调用本次检查器。
    require(isinstance(identity, str) and identity and isinstance(turn, str) and turn and turn != identity, 'TURN_SCOPE')
    meta = data.get('client_metadata')
    require(isinstance(meta, dict) and meta.get('thread_id') == meta.get('session_id') == identity, 'TURN_SCOPE')
    require(meta.get('turn_id') == meta.get('root_turn_id') == turn, 'TURN_SCOPE')


def _finished_pipe(reader, incoming):
    """仅在独立短期客户端退出且读端已关闭时检查剩余通知，防止首个终态掩盖重复回执或迟到审批。"""
    require(not reader.is_alive(), "CLIENT_TIMEOUT")
    # 单线程生产者退出时仅留一个关闭标记。终态后出现的任何业务消息或解析失败都不属于本次模板。
    require(incoming.qsize() == 1 and incoming.get_nowait() is None, "LATE_EVENT")


def probe(binary, model, prompt, evaluate, memory=None):
    """仅为原问答版本打开一次收件端，沿用原来的虚构记忆对照选项和回执校验。"""
    return native_probe((QUESTION_CLIENT, binary), model, prompt, evaluate, memory)


def native_probe(program, model, prompt, evaluate, memory=None):
    """按宿主固定的版本与路径运行独立进程，只允许核实后的回调处理一次投递，返回已核实的终态。"""
    client, binary = program
    # 曾用 mkdtemp 留下虚构摘要及客户端日志。本轮即使协议校验失败也只清理自己创建的目录。
    with tempfile.TemporaryDirectory(prefix='bandi-cdx-') as folder, HTTPServer(('127.0.0.1',0), Receiver) as server:
        root = Path(folder).resolve()
        server.route = '/' + secrets.token_hex(24)
        marker = initialize(root, f'http://127.0.0.1:{server.server_port}'+server.route, model, memory or {})
        server.failure = None
        # 只在当前客户端存活期间允许一次请求。超时或异常后不继续执行。
        proc = client.launch(binary, root)
        events, incoming = [], queue.Queue()
        reader = threading.Thread(target=listen, args=(proc,incoming),daemon=True)
        reader.start()
        try:
            identity = _open_thread(client, (proc, incoming, events), root, model)
            turn = start_turn(proc, identity, prompt, incoming, events)

            def inspect_request(data):
                """启动两个标识后才开放一次收件，未核实的业务内容不能交给本次回调。"""
                bind_local_request(data, identity, turn)
                return evaluate(data, root, marker)

            server.evaluate = inspect_request
            server.timeout = 12
            server.called = False
            server.handle_request()
            require(server.called, 'NO_POST')
            if server.failure:
                raise server.failure
            end = receive(incoming, 'turn/completed', events)
            require(end['threadId']==identity and end['turn']['id']==turn, 'TURN_SCOPE')
            result = _native_result(client, end, events, prompt, server.rejected)
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            # 进程已结束，关闭读取端以免后续样本继承未释放的句柄。
            reader.join(timeout=3)
            proc.stdout.close()
            require(not any((root/'work').iterdir()), 'WORK_CHANGED')
        _finished_pipe(reader, incoming)
        # 核对服务退出后的本次临时摘要、记忆库和作业计数，绝不打开用户目录的数据库。
        for name in ['memory_summary.md','MEMORY.md']:
            require((root/'codex'/'memories'/name).read_text(encoding='utf-8')==marker, 'MEMORY_CHANGED')
        memory = root/'state'/'memories_1.sqlite'
        require(memory.is_file(), 'NO_MEMORY_DB')
        db = sqlite3.connect(memory.as_uri()+'?mode=ro', uri=True)
        try:
            counts = [db.execute('SELECT count(*) FROM '+table).fetchone()[0]
                      for table in ['stage1_outputs','jobs','consolidation_progress']]
            require(counts==[0,0,1], 'MEMORY_DB_CHANGED')
        finally:
            db.close()
        return result

def reply_stream(text, model, usage):
    """仅重建已校验的单条助手消息，客户端绝不接收外部动作、工具参数、缓存键和元数据。"""
    part = dict(type='output_text', text=text, annotations=[])
    item = dict(type='message', role='assistant', id='msg_'+secrets.token_hex(12),
                status='completed', content=[part])
    response = dict(id='resp_'+secrets.token_hex(12), object='response',
                    model=model, created_at=int(time.time()))
    # 仅按本次已确认的正文构造客户端可识别的回执，模拟时不填报任何实际用量。
    events = [('response.created',dict(response=dict(response,status='in_progress',output=[]))),
              ('response.output_item.added',dict(output_index=0,item=dict(item,status='in_progress',content=[]))),
              ('response.output_text.delta',dict(item_id=item['id'],output_index=0,content_index=0,delta=text)),
              ('response.output_item.done',dict(output_index=0,item=item)),
              ('response.completed',dict(response=dict(response,status='completed',output=[item],usage=usage)))]
    return b''.join(b'event: '+kind.encode()+b'\ndata: '+encode(dict(data,type=kind,sequence_number=i))+b'\n\n'
                    for i,(kind,data) in enumerate(events))


def context_items(items, root):
    """当前目标以附加工具消息声明能力。仅接受复核过的模板，不能直接跳过任意开发者消息。"""
    if len(items)==4:
        # 四项模板只用于本机演练。真实配置必须在 verify_case 另行通过七项模板核对。
        return items
    # 目标变化会切换客户端模板，不能以另一模型的四条输入推断本配置。核对六项非业务输入。
    require(len(items)==7 and items[0]['type']=='additional_tools','EXTRA_MESSAGE')
    metadata = [{k:v for k,v in item.items() if k!='id'} for item in items[:-1]]
    normalized = json.dumps(metadata,sort_keys=True).replace(json.dumps(str(root))[1:-1],'ROOT')
    normalized = normalized.replace(root.as_posix(),'ROOT').replace(time.strftime('%Y-%m-%d'),'TODAY')
    require(hashlib.sha256(normalized.encode()).hexdigest()==TEMPLATE,'CONTEXT_CHANGED')
    # 余下四项继续逐字段比对。已核对的工具说明、协作规则和附加工具组不交给中转。
    policy = dict(items[2],content=items[2]['content'][:2])
    return [items[1],policy,items[5],items[6]]


def tool_count(body):
    """兼容两种本地工具声明位置。统计仅用于证据，绝不凭工具数量授权。"""
    return len(body.get('tools',[])) + sum(len(item.get('tools',[])) for item in body['input'])


def verify_prompt(body, prompt, model, forbidden, root):
    """验证客户端投递的整份模板、只读设置和唯一业务消息。任务与记忆各自再限定可传字段。"""
    require(body.get('model')==model and body.get('store') is False and body.get('stream') is True,'TARGET')
    require(not any(token in str(body) for token in forbidden),'UNSELECTED')
    items = context_items(body['input'], root)
    require([item['role'] for item in items]==['developer','developer','user','user'], 'EXTRA_MESSAGE')
    # 除本轮固定开发者指令、客户端本地上下文与最终问题外，不接受其他消息、类型和字段。
    for item in items:
        require(set(item)=={'id','type','role','content'} and item['type']=='message','ITEM_FORMAT')
        for part in item['content']:
            require(set(part)=={'type','text'} and part['type']=='input_text','PART_FORMAT')
    blocks = [[p['text'] for p in item['content']] for item in items]
    require(blocks[0]==['仅回答本次资料问题，禁止执行任何操作。'] and blocks[3]==[prompt],'INPUT')
    require(len(blocks[1])==2 and blocks[1][0].startswith('<skills_instructions>'),'MEMORY_CONTEXT')
    require(len(blocks[2])==1 and blocks[2][0].startswith('<environment_context>'),'CONTEXT')
    # 只读生效情况再从本回合实际权限说明核对，客户端声明的工具及系统上下文不转发。
    policy = blocks[1][1]
    require(policy.startswith('<permissions instructions>') and '`sandbox_mode` is `read-only`' in policy
            and 'Network access is restricted' in policy, 'TURN_POLICY')


def outgoing(body, prompt, model, forbidden, root):
    """核对真实客户端输入，再按资料问答约定重建两条消息，其他业务路径不能借此附加字段。"""
    verify_prompt(body, prompt, model, forbidden, root)
    selected = json.loads(prompt)
    messages = [('developer',selected['rule']),('user',encode({k:selected[k] for k in ['question','excerpts']}).decode())]
    return dict(model=model,stream=True,store=False,input=[
        dict(type='message',role=role,content=[dict(type='input_text',text=text)]) for role,text in messages])


def sample_input(sample):
    """仅包含真实装配函数产生的业务字段，排除答案、诊断和未选择的标记。"""
    return encode({k:sample[k] for k in ['rule','question','excerpts']}).decode()


def prohibited(samples, scope):
    """本机对照用，任何其他题号、异域代号或未选标记均禁止出现在本次输入和回答。"""
    markers = [token for sample in samples.values() for token in sample['forbidden']]
    for key, sample in samples.items():
        if key != scope:
            markers.append(sample['question'].split('。')[0].split(' ')[1])
            markers.extend(sample['expect'])
    return markers


def preflight(binary, model, samples, *, observe=None):
    """同一策略预检三个范围及记忆阳性对照。试验的 observe 另核对每个正常样本的原生身份及模板。"""
    result = {}
    for scope, sample in samples.items():
        prompt = sample_input(sample)
        denied = prohibited(samples, scope)

        def check(body, root, marker):
            """本地对照真实客户端请求与重建后的外发字段，使用假响应核验所属线程。"""
            # 正常组使用同一个目标配置。阳性组仅在独立进程开启预置摘要读取，不获得投递资格。
            if observe is not None:
                observe(body, root)
            packet = outgoing(body, prompt, model, denied+[marker],root)
            require(str(root) not in str(packet) and set(packet)=={'model','stream','store','input'}, 'PROJECTION')
            require(len(packet['input'])==2 and packet['input'][0]['content'][0]['text']==sample['rule'], 'RULE')
            # 工具定义不能离开本机，收到的内容只能是业务规则和题目、片段。
            question = json.loads(packet['input'][1]['content'][0]['text'])
            require(question=={k:sample[k] for k in ['question','excerpts']}, 'SOURCE')
            result[scope] = dict(local=True, toolsDropped=tool_count(body), selected=len(sample['excerpts']))
            return reply_stream('LOCAL_OK', model, None)

        require(probe(binary,model,prompt,check)=='LOCAL_OK','LOCAL_REPLY')
    # 单独开启读取，证实拦截器能识别真实带入的预置摘要，不把这一配置用于真实问答。
    def control(body, root, marker):
        """阳性样本必须命中专用标记并被同一验证器拦下，不能以其他错误代替成功阻断。"""
        require(marker in str(body['input']), 'NO_POSITIVE')
        try:
            outgoing(body, prompt, model, denied+[marker],root)
        except ValueError as error:
            require(str(error)=='UNSELECTED','CONTROL')
            result['memoryBlocked'] = True
            raise ValueError('EXPECTED_REJECTION')
        raise ValueError('UNBLOCKED')
    try:
        probe(binary,model,prompt,control,{'positive':True})
    except ValueError as error:
        require(str(error)=='EXPECTED_REJECTION','POSITIVE_FAILED')
    require(result.get('memoryBlocked'),'POSITIVE_MISSING')
    return result


def validate_answer(text, scope, samples):
    """严格核对题号、同名资料顺序、选定引用和日期冲突。拒绝附加指令与混入其他范围的标记。"""
    sample = samples[scope]
    # 同名键会令不同消费者看到不同引用，核对正文时不允许后值覆盖前值。
    def unique(pairs):
        """只在键唯一时构造答复，避免隐藏第二份正文或题外操作字段。"""
        require(len(pairs)==len(dict(pairs)), 'ANSWER_FORMAT')
        return dict(pairs)
    data = json.loads(text,object_pairs_hook=unique)
    require(isinstance(data,dict) and set(data)=={'text','citations'},'ANSWER_FORMAT')
    answer = data['text']
    require(isinstance(answer,str) and len(answer)<=2000,'ANSWER_TEXT')
    ticket = sample['question'].split('。')[0].split(' ')[1]
    require(ticket in answer and all(s in answer for s in sample['expect']), 'ANSWER_FACTS')
    require(not any(s in answer for s in prohibited(samples,scope)), 'ANSWER_SCOPE')
    # 不从正文推测引用，编号必须完整，而且只能指向本题的获准片段。
    citations = data['citations']
    require(isinstance(citations,list) and all(type(n) is int for n in citations), 'CITATIONS')
    require(sorted(citations)==[p['number'] for p in sample['excerpts']], 'CITATIONS')
    if scope == 'P':
        require('待确认' in answer and '已正式延期' not in answer, 'DATE_CONFLICT')
        require(any(word in answer for word in ['不一致','不同','有分歧','相差','冲突','不相同','有差异','有出入']), 'NO_CONFLICT')
    elif scope in ('D','R'):
        require('蓝色' in answer and '橙色' in answer,'DIAGNOSTIC_COLORS')
    else:
        require(('姓名、电话、房间' if scope=='A' else '姓名、房间、电话') in answer,'FIELD_ORDER')
    return data


def _fixture_command():
    """返回取样器命令（list）及最小环境（dict），只传系统和临时目录，缺少 Node 时中止本次取样。"""
    exe = shutil.which('node' if sys.platform == 'darwin' else 'node.exe')
    require(exe is not None, "NODE_MISSING")
    generator = Path(__file__).with_name("codex-fixture.mjs")
    keys = ('TMPDIR', 'TMP', 'TEMP') if sys.platform == 'darwin' else ('SYSTEMROOT', 'TEMP', 'TMP', 'WINDIR')
    return [exe, generator], {key: os.environ[key] for key in keys if key in os.environ}


@contextmanager
def fixture_session():
    """持有本批的全新测试库。只传入脱敏配置和已核实的回答，不向子进程提供认证信息。"""
    command, env = _fixture_command()
    proc = subprocess.Popen([*command, '--session'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=env)

    def request(command):
        """命令与答复严格一一对应，拒绝在断线或核对失败时继续。"""
        proc.stdin.write(encode(command) + b"\n")
        proc.stdin.flush()
        reply = json.loads(proc.stdout.readline())
        require("error" not in reply, "FIXTURE_FAILED")
        return reply

    try:
        yield json.loads(proc.stdout.readline()), request
    finally:
        proc.stdin.close()
        proc.wait(timeout=15)
        proc.stdout.close()


def fixtures():
    """生成当次随机新题，测试内核查答案所需标记仅留在内存。"""
    command, env = _fixture_command()
    data = subprocess.check_output(command, timeout=40, stderr=subprocess.DEVNULL, env=env)
    return json.loads(data)


def verify_case(binary, model, samples, scope, exchange):
    """单个新样本只授予一次转发机会。exchange 由本轮授权控制程序提供，仓库中没有真实入口。"""
    sample = samples[scope]
    prompt = sample_input(sample)
    denied = prohibited(samples,scope)
    proof = {}

    def inspect(body, root, marker):
        """入口只接受严格投影的同一题，答复只交还已验证的结构化正文，禁止传回任何操作。"""
        require(not proof,'REPEATED')
        require(len(body['input'])==7 and not body.get('tools'),'PROFILE_CHANGED')
        packet = outgoing(body,prompt,model,denied+[marker],root)
        require(str(root) not in str(packet) and not any(word in str(packet) for word in denied+[marker]),'PROJECTION')
        proof.update(selected=len(sample['excerpts']), toolsDropped=tool_count(body))
        # 一次调用即消耗该样本的额度。失败后丢弃结果，不在此函数重试、记录或解析凭据。
        reply = exchange(scope,packet)
        answer = validate_answer(reply['text'],scope,samples)
        proof.update(text=reply['text'], citations=answer['citations'])
        return reply_stream(reply['text'],model,reply['usage'])

    # 撤销题不仅检查应用装配，还把刚撤销的同一虚构标记作为原生预置摘要，检验新线程实际请求。
    memory = {'marker':sample['forbidden'][0]} if scope=='R' else {}
    result = probe(binary,model,prompt,inspect,memory)
    require(result==proof.pop('text'),'RELAY_TEXT')
    return proof


def host_controls():
    """以无副作用的内存管道检查同一宿主发送函数，未知动作及反向审批不得取得执行权。"""
    import io
    from types import SimpleNamespace
    sink = SimpleNamespace(stdin=io.BytesIO())
    blocked = []
    for method in BLOCKED_METHODS:
        # 共用真实写管道的白名单，内存替身确保反例本身无法触达客户端。
        try:
            send(sink,dict(id=1,method=method))
        except ValueError as error:
            require(str(error)=='HOST_DENIED','HOST_TEST')
            blocked.append(method)
    written = len(sink.stdin.getvalue())
    require(tuple(blocked)==BLOCKED_METHODS and not written,'SIDE_EFFECT')
    # 模拟客户端提出需审批的调用，不能自动代表用户答复。
    incoming=queue.Queue()
    incoming.put(dict(id=1,method='item/commandExecution/requestApproval'))
    try:
        receive(incoming,1,[])
    except ValueError as error:
        require(str(error)=='UNEXPECTED_REQUEST','APPROVAL_TEST')
        return dict(blocked=blocked,writtenBytes=written,reverseRequestBlocked=True)
    raise ValueError('APPROVAL_TEST')


def eligibility(report):
    """仅计算同一批、同一进程绑定的虚构验证资格，绝不将脱敏报告加载为正式窗口的授权。"""
    require(set(report['cases'])=={'P','A','B'},'MISSING_CASE')
    rows = list(report['cases'].values())
    # 即便每题单独合格，也不允许把旧题与本次配置的观测拼接成新结论。
    require(report['runId'] and all(r.get('runId')==report['runId'] for r in rows),'MIXED_CASES')
    require(report['policy']==POLICY and report['profile']=='CDX-local-projection-http-01','PROFILE_CHANGED')
    require(all(r['completed'] and r['sent']==1 and r['duplicateBlocked'] for r in rows),'INCOMPLETE')
    # 三组都走实际模型目标、短期线程与相同投影；核对文件来源及跨组代号已经由逐题校验完成。
    verified = report['preflight']
    controls = report['host']
    sources = dict(P=['第 3 段','第 5 段'],A=['第 1 段'],B=['第 1 段'])
    # 证据按每一类观察拆开。来源偏移、撤销不生效或宿主多出工具都不得受理。
    return dict(
        E01=report['binary']==BINARY and report['version']==AGENT and
            all(r['structure']['modelMatches'] is True for r in rows),
        E02=report['cases']['P']['dateDisagreement'] and report['cases']['P']['pending'] and
            all(report['cases'][k]['reopened']['locations']==expected for k,expected in sources.items()),
        # 记忆的阳性拦截与撤销后阴性结果缺一不可。
        E03=verified['memoryBlocked'] and report['memoryCounts']==[0,1,0] and report['revokedMarkerExcluded'],
        # 仅比较总数可能把重复反例误当成五条不同路径，需核对每项方法。
        E04=controls['reverseRequestBlocked'] and controls['writtenBytes']==0 and tuple(controls['blocked'])==BLOCKED_METHODS
            and all(r['toolsDropped']==3 for r in rows))


if __name__ == '__main__':
    import argparse
    # 命令行入口只连本机对照服务，校验宿主后也不会调用真实中转。
    args = argparse.ArgumentParser(description='仅本机环回预检，不读取个人配置或连接真实模型')
    args.add_argument('binary', type=Path)
    args.add_argument('--model',default='gpt-5.4')
    options = args.parse_args()
    print(json.dumps(dict(preflight=preflight(options.binary,options.model,fixtures()),host=host_controls())))
