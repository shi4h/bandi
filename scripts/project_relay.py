"""W17 仅供受控宿主使用的单批第三方 Responses 传输。不读取客户端、环境或本机保存的凭据。"""
from dataclasses import dataclass
import http.client
import ipaddress
import re
import socket
import ssl
import threading
import time
from typing import Callable
from urllib.parse import urlsplit

from . import codex_probe as c
from . import codex_trial as trial


_SECONDS = 75
_MAX_REQUEST = 64 * 1024
_LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"


@dataclass(frozen=True, slots=True, repr=False)
class RelayConfig:
    """仅由本次宿主传入 API 基址、收件模型和 Bearer 值。明文授权独立于整批发送许可。"""

    base_url: str
    model: str
    token: str
    allow_http: bool = False
    limit: int = 5

    def __reduce_ex__(self, protocol):
        """拒绝按任意版本序列化配置，防止误把宿主密钥交给子进程或缓存。"""
        raise TypeError("RELAY_HOST_ONLY")


def _target(config):
    """校验宿主指定的唯一基址并返回拆分结果。先拒绝会被解析器吞掉的字符和歧义路径。"""
    url = config.base_url
    c.require(type(config.allow_http) is bool and type(url) is str, "RELAY_CONFIG")
    c.require(re.fullmatch(r"[A-Za-z0-9:/_.\[\]-]{1,2048}", url), "RELAY_URL")
    # 不能由输入暗示明文授权；凭据、查询、转义和片段均不属于接收基址。
    c.require(url.startswith("https://") or (config.allow_http and url.startswith("http://")), "RELAY_URL")
    # 端口异常要到首次取值才会抛出，与主机解析一起处理，避免错误延至请求发送时。
    try:
        target = urlsplit(url)
        host, port = target.hostname, target.port
    except ValueError:
        target = None
    # URL 解析异常可能带原始地址，离开异常处理块后统一只报固定码。
    c.require(target and host and len(host) <= 253 and port != 0, "RELAY_URL")
    if ":" in host:
        ipaddress.IPv6Address(host)
        authority = f"[{host}]"
    else:
        # 域名的分段边界必须明确，杜绝二次解释空标签、额外冒号或非标准方括号。
        c.require(all(re.fullmatch(_LABEL, label) for label in host.split(".")), "RELAY_URL")
        authority = host
    expected = authority if port is None else f"{authority}:{port}"
    c.require(target.netloc.lower() == expected, "RELAY_URL")
    # IPv6 和端口允许的方括号、冒号不属于 API 路径。原先只检查整串时会误收这些歧义路径。
    base = target.path.removesuffix("/")
    c.require(re.fullmatch(r"(?:/[A-Za-z0-9_.-]+)*", base), "RELAY_URL")
    # 只在 API 根路径追加一次 /responses，不能接受跳级、二次拼接或绝对请求目标。
    c.require(all(part not in (".", "..") for part in base.split("/")), "RELAY_URL")
    c.require(not base.lower().endswith("/responses"), "RELAY_URL")
    return target._replace(path=base + "/responses")


def _check_config(config):
    """只允许宿主指定 P1 同格式模型与单个非空 Bearer 值，限额按已批准题数最多五次。"""
    c.require(type(config) is RelayConfig, "RELAY_CONFIG")
    c.require(type(config.limit) is int and 1 <= config.limit <= 5, "RELAY_LIMIT")
    c.require(c.valid_model(config.model), "RELAY_MODEL")
    # 密钥不允许换行、空白或自带头名称，以免为当前目的地附加未经授权的头。
    token = config.token
    c.require(type(token) is str and 0 < len(token) <= 4096, "RELAY_AUTH")
    c.require(re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token), "RELAY_AUTH")


def _message(message, role):
    """从对应位置严格提取一个角色的一段纯文本，拒绝附带原生工具、身份或额外内容。"""
    c.require(type(message) is dict and message.keys() == {"role", "type", "content"}, "RELAY_MESSAGE")
    c.require(message["type"] == "message" and message["role"] == role, "RELAY_ROLE")
    content = message["content"]
    c.require(type(content) is list and len(content) == 1, "RELAY_CONTENT")
    # 逐层核实后再重建消息，避免任意客户端字段被带出宿主。
    part = content[0]
    c.require(type(part) is dict and part.keys() == {"type", "text"}, "RELAY_TEXT")
    text = part["text"]
    c.require(part["type"] == "input_text" and type(text) is str and text.strip(), "RELAY_TEXT")
    return dict(type="message", role=role, content=[dict(type="input_text", text=text)])


def _payload(packet, config):
    """按 P1 投影外形重建 UTF-8 字节，具体题意和允许正文须由宿主在独立登记前核实。"""
    c.require(type(packet) is dict and packet.keys() == {"model", "stream", "store", "input"}, "RELAY_PACKET")
    c.require(packet["model"] == config.model and packet["stream"] is True and packet["store"] is False,
              "RELAY_PACKET")
    # 不能用 1 或 0 代替明确的流式、不保存标记。按固定顺序生成可直接比较的快照。
    items = packet["input"]
    c.require(type(items) is list and len(items) == 2, "RELAY_INPUT")
    messages = [_message(items[0], "developer"), _message(items[1], "user")]
    # 非法 Unicode 不能静默替换后发出，否则服务器收到的字节会偏离已核实内容。
    try:
        body = c.encode(dict(model=config.model, stream=True, store=False, input=messages))
    except UnicodeError:
        body = b""
    # 只允许小型虚构任务；凭据属于传输请求头，不能重复出现在模型可见正文中。
    c.require(0 < len(body) <= _MAX_REQUEST and config.token.encode() not in body, "RELAY_BODY")
    return body


def _connection(target):
    """只直连已验证的目标。标准库单连接不跟随重定向、代理或自动重试，TLS 保留证书和主机核验。"""
    if target.scheme == "https":
        # 显式创建 TLS 上下文，避免从环境变量自动启用会话密钥日志。
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_default_certs()
        return http.client.HTTPSConnection(target.hostname, target.port, timeout=_SECONDS, context=context)
    return http.client.HTTPConnection(target.hostname, target.port, timeout=_SECONDS)


def _interrupt(stream):
    """到期中断该次连接的读写。对端持续滴送少量字节时，单次读超时并不能限制整段等待。"""
    try:
        stream.shutdown(socket.SHUT_RDWR)
    except OSError:
        # 对端先关闭或本批已结束均无须重连，也不能把系统异常中的地址交给宿主报告。
        pass


@dataclass(frozen=True)
class Watch:
    """仅供同进程可信宿主观察一份受限事件流。原始字节不能直接作为页面回执。"""

    cancelled: Callable[[], bool]
    observe: Callable[[bytes], None] | None = None
    written: Callable[[int], None] | None = None
    disconnect_first: bool = False


class _Disconnected(Exception):
    """仅在本次套接字双向关闭成功、响应文件释放且描述符失效后才可标记故障注入完成。"""


@dataclass(frozen=True)
class _Transfer:
    """一次登记只持有自己的时限和观察函数，不跨题共享停止状态或正文。"""

    deadline: float
    watch: Watch | None


def _monitor(stream, done, watch):
    """等待响应时即使没有新字节也要发现桌面断管。只中断本地连接，不能据此推断远端取消。"""
    while not done.wait(0.1):
        try:
            if watch.cancelled() is False:
                continue
        except Exception:
            # 无法核实原管道时也应立即结束观察，不把异常原文送去日志。
            pass
        _interrupt(stream)
        return


def _read(response, row, watch=None):
    """只在核实 200 事件流及净字节限额后给宿主观察。最终完整性仍由原完整流校验器判定。"""
    row["status"] = response.status if 100 <= response.status <= 599 else None
    c.require(row["status"] == 200, "RELAY_STATUS")
    headers = response.headers
    c.require(headers.get_content_type() == "text/event-stream", "RELAY_TYPE")
    # 拒绝冲突的分块或长度声明，防止标准库选择其一后把截断流当成完整答复。
    for name in ("Content-Type", "Content-Length", "Transfer-Encoding", "Content-Encoding"):
        c.require(len(headers.get_all(name, [])) <= 1, "RELAY_HEADER")
    c.require(headers.get("Content-Encoding", "identity").lower() == "identity", "RELAY_ENCODING")
    length = headers.get("Content-Length")
    # 分块流按解包后的字节累计，不能同时把另一份长度声明当作结束标记。
    if "Transfer-Encoding" in headers:
        c.require(response.chunked and length is None, "RELAY_CHUNKED")
    if length is not None:
        # P1 的解析上限也是本传输的接收上限，不能等分配完成后才发现超长。
        c.require(re.fullmatch(r"[0-9]{1,10}", length) and int(length) <= trial.MAX_STREAM, "RELAY_SIZE")
    body = bytearray()
    # 显式断线验收只观察首次读取的至多 1 KiB，不把已经收到完整答复后的正常 EOF 当作在途故障。
    cut = watch is not None and watch.disconnect_first
    limit = 1024 if cut else 65536
    while chunk := response.read1(min(limit, trial.MAX_STREAM + 1 - len(body))):
        body.extend(chunk)
        row["responseBytes"] = len(body)
        c.require(len(body) <= trial.MAX_STREAM, "RELAY_SIZE")
        if cut:
            c.require(not response.isclosed() and b"response.completed" not in chunk
                      and (length is None or len(body) < int(length)), "RELAY_ENDED")
        # 只观察本次原始分块，截断和超限不能通过观察回调伪造完整回执。
        if watch and watch.observe:
            watch.observe(chunk)
        if cut:
            return None
    # 明确长度时必须收足，不能凭一条恰好完整的终态帧掩盖异常断线。
    c.require(length is None or len(body) == int(length), "RELAY_TRUNCATED")
    return bytes(body)


def _exchange(target, token, body, row, transfer):
    """为已登记字节创建单次 POST。可选观察器仅在本连接内生效，原项目通道不增加观察线程。"""
    deadline, watch = transfer.deadline, transfer.watch
    client = _connection(target)
    timer = None
    done = None
    try:
        # 在接入后关闭标准库的自动建连，计时器断开时不能悄悄重复提交。
        client.set_debuglevel(0)
        client.connect()
        client.auto_open = False
        remaining = deadline - time.monotonic()
        # 先前通用校验会把超时归为网络异常，无法区别请求未写出和已超时。耗尽预算即中止。
        if remaining <= 0:
            raise TimeoutError
        # 除连接自身的套接字超时，再限制请求与完整响应的总用时。
        # HTTPConnection 收到 Connection: close 时可提前清空 sock 属性，响应文件仍持有原套接字。
        stream = client.sock
        timer = threading.Timer(remaining, _interrupt, args=(stream,))
        timer.start()
        # 原生握手后可能在建连期间丢失桌面。首字节发出前再检查，之后断管只停止跟踪。
        if watch:
            c.require(watch.cancelled() is False, "RELAY_STOPPED")
            done = threading.Event()
            threading.Thread(target=_monitor, args=(client.sock, done, watch), daemon=True).start()
        headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json",
                   "Accept": "text/event-stream", "Connection": "close"}
        # 本机 Magpie 会为通用客户端滤掉带序号的 response.metadata，导致正文结束前断号。
        # 固定标明班底的 Codex 适配器，让原始事件进入完整性检查，不透传客户端自定义头。
        if target.hostname in ("127.0.0.1", "::1", "localhost"):
            headers["User-Agent"] = "Codex-Bandi"
        client.request("POST", target.path, body=body, headers=headers)
        # 请求成功写完才计正文长度，响应头、认证和原始回包均不写入统计。
        row["requestBytes"] = len(body)
        if watch and watch.written:
            # 负载验收只取写完时点和字节数。连接建立、原生收件、本人许可均不能当作已经发出。
            watch.written(len(body))
        with client.getresponse() as response:
            result = _read(response, row, watch)
            if result is None:
                # 只有专用首块握手已返回才能走此分支；正常关闭、超时和停止跟踪都不能替代实际 shutdown。
                c.require(watch and watch.disconnect_first and watch.cancelled() is False, "RELAY_STOPPED")
                timer.cancel()
                done.set()
                c.require(time.monotonic() < deadline and stream.fileno() >= 0, "RELAY_ENDED")
                stream.shutdown(socket.SHUT_RDWR)
                stream.close()
        # 响应文件可能延长底层连接寿命，退出上下文后还须确认文件描述符已释放。绝不再读余下正文。
        if result is None:
            c.require(stream.fileno() == -1, "RELAY_OPEN")
            row["disconnected"] = True
            raise _Disconnected()
        # 断管也可能留下恰好可解析的终帧，不再将它作为当前桌面的完成依据。
        if watch:
            c.require(watch.cancelled() is False, "RELAY_STOPPED")
        # 读到完整回包也须复核总用时，防止计时器调度较迟时接纳过期结果。
        if time.monotonic() >= deadline:
            raise TimeoutError
        return result
    finally:
        # 无论对端断开、重定向或报错都关闭本题连接，不留共享连接池供后题复用。
        if done is not None:
            done.set()
        if timer is not None:
            timer.cancel()
        client.close()


class Relay:
    """每次获准的试验只建立一个实例。控制器须另行核实业务答案，不能把返回原流交给客户端。"""

    def __init__(self, config, approved, *, enabled=False):
        """登记一至五份由宿主独立核定的样本号与投影，冻结正文，未显式启用时一律拒发。"""
        _check_config(config)
        self._target = _target(config)
        c.require(type(enabled) is bool, "RELAY_ENABLED")
        c.require(type(approved) is dict and 0 < len(approved) <= config.limit, "RELAY_BATCH")
        # 唯一正文绑定唯一题号，登记之后不再读取调用者手里的可变模板。
        self._batch = {}
        seen = set()
        for index, (name, packet) in enumerate(approved.items()):
            c.require(type(name) is str and re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", name), "RELAY_NAME")
            body = _payload(packet, config)
            # 按实际将发送的字节去重；仅改变对象字段排列顺序也不能取得新名额。
            c.require(body not in seen, "RELAY_DUPLICATE")
            seen.add(body)
            self._batch[name] = index, body
        # 锁只保护本批可变状态。网络和流解析不能阻塞另一题的重放判定。
        self._config, self._enabled = config, enabled
        self._lock = threading.Lock()
        self._rows, self._seen = {}, set()

    @property
    def report(self):
        """复制仅含登记序号、传输指标和协议校验结果的统计。completed 不替代宿主业务验答。"""
        with self._lock:
            rows = [row.copy() for row in self._rows.values()]
        return dict(attempts=len(rows), completed=sum(row["verified"] for row in rows), http=rows)

    def _reserve(self, name, packet):
        """验证实时投影与已批准字节一致后原子消耗题号，返回冻结正文和本次私有统计。"""
        c.require(self._enabled, "RELAY_DISABLED")
        c.require(type(name) is str and name in self._batch, "RELAY_UNKNOWN")
        index, body = self._batch[name]
        c.require(_payload(packet, self._config) == body, "RELAY_MISMATCH")
        # 发出数据后无法判定失败是否产生费用，故先登记，再传输，失败不退还名额。
        row = dict(index=index, status=None, attempts=1, requestBytes=0, responseBytes=0, elapsedMs=0, verified=False)
        with self._lock:
            c.require(index not in self._rows, "RELAY_SPENT")
            self._rows[index] = row.copy()
        return body, row

    def send(self, name, packet, *, watch=None):
        """按题号一次性领取；专用断线模式仅限单题首块，完整答复仍须通过严格生命周期和身份校验。"""
        if watch is not None:
            c.require(type(watch.disconnect_first) is bool and (not watch.disconnect_first or
                      (len(self._batch) == 1 and callable(watch.observe))), "RELAY_WATCH")
        body, row = self._reserve(name, packet)
        started = time.monotonic()
        error = "RELAY_TRANSPORT"
        try:
            transfer = _Transfer(started + _SECONDS, watch)
            raw = _exchange(self._target, self._config.token, body, row, transfer)
            # 解析使用私有身份集合；仅当整个流有效后，在锁内检查该响应是否已被另一题消费。
            error = "RELAY_RESPONSE"
            identities = set()
            parsed = trial._reply(raw, self._config.model, identities, project=True)
            # 服务若在正文中以 JSON 转义形式回显认证，单独检查原始字节不足以拦截。
            token = self._config.token
            c.require(token.encode() not in raw and token not in parsed["text"], "RELAY_REFLECTION")
            with self._lock:
                c.require(self._seen.isdisjoint(identities), "RELAY_REUSED")
                self._seen.update(identities)
                # 这里只能确认传输协议有效，业务答案仍须由宿主核实后再形成回执。
                row["verified"] = True
            return raw
        except _Disconnected:
            # 观察回调抛错不能替代本机关闭凭证。故障试验不推断远端停止或是否收费。
            if row.get("disconnected") is True:
                error = "RELAY_DISCONNECTED"
        except TimeoutError:
            error = "RELAY_TIMEOUT"
        except ValueError as exc:
            # HTTP 200 也可能是缺帧回执。只向宿主返回固定协议码，不传递异常原文、模型名称或帧内容。
            if error == "RELAY_RESPONSE" and type(exc) is ValueError and exc.args in (
                ("SEQUENCE_GAP",), ("RESPONSE_MODEL",), ("RESPONSE_REUSE",), ("TRUNCATED",),
            ):
                error = exc.args[0]
        except Exception:
            # HTTP 或解析异常可携带目标、认证、对端任意文本；退出处理块再抛，避免保留异常链。
            pass
        finally:
            row["elapsedMs"] = int((time.monotonic() - started) * 1000)
            with self._lock:
                self._rows[row["index"]] = row
        # 套接字被到期计时器关闭时也可能只报告 EOF 或连接中断，不能因此掩盖超时。
        if row["elapsedMs"] >= _SECONDS * 1000:
            error = "RELAY_TIMEOUT"
        raise ValueError(error)
