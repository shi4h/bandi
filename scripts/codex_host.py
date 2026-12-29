"""个人问答专用子进程。只按标准管道的核验和受理消息工作，不接收配置、路径、凭据或历史报告。"""
import os
import secrets
import sys
import time

from . import codex_admission as admission
from . import codex_probe as c
from . import codex_selected as selected
from . import codex_stream as stream
from . import project_relay as relay


_REASONS = {
    'CONFIG', 'CLIENT', 'PROTOCOL', 'REVOKED', 'EXPIRED', 'NOT_ADMITTED', 'MISSING_REVOCATION',
    'REPEATED', 'CONTROL', 'PREFLIGHT', 'FIXTURE_FAILED', 'PROFILE', 'CONTEXT_CHANGED', 'CONTEXT_REUSE', 'INSTRUCTIONS',
    'BINARY_CHANGED', 'VERSION', 'THREAD', 'MODEL', 'APPROVAL', 'SANDBOX', 'TURN_POLICY', 'TURN_SCOPE',
    'INPUT', 'SOURCE', 'UNSELECTED', 'NO_POST', 'CLIENT_TIMEOUT', 'CLIENT_EXIT', 'LATE_EVENT',
    'RELAY_TRANSPORT', 'RELAY_RESPONSE', 'RELAY_TIMEOUT', 'RELAY_BODY', 'RELAY_TEXT', 'REFLECTION',
    'SEQUENCE_GAP', 'TRUNCATED', 'RESPONSE_MODEL', 'RESPONSE_REUSE', 'INVALID_REASONING', 'INVALID_STREAM', 'ANSWER_FORMAT',
    'ANSWER_TEXT', 'ANSWER_SCOPE', 'ANSWER_FACTS', 'CITATIONS', 'DATE_CONFLICT', 'NO_CONFLICT', 'FIELD_ORDER',
}


def _read(reader):
    """管道只读一行限长 UTF-8 对象；完整关闭正常退出，截断、重复键及多余数据不得当成决定。"""
    line = reader.readline(262145)
    if not line:
        raise EOFError
    c.require(len(line) <= 262144 and line.endswith(b'\n'), 'PROTOCOL')
    return c.decode_object(line)


def _write(writer, op, **fields):
    """严格按单行协议输出公开字段，立即刷新以便桌面在本次调用前作决定或记录结果。"""
    writer.write(c.encode(dict(op=op, **fields)) + b'\n')
    writer.flush()


def _safe(text, config):
    """核对已解码的消息值，拒绝外部回显凭据、地址或原始模型目标，避免落入历史和窗口。"""
    c.require(all(value not in text for value in (config.token, config.base_url, config.model)), 'REFLECTION')


def _meter(writer, channel, tokens):
    """只报告单次 HTTP 实传的标量，未得到已核验用量时保持未知，绝不推算零消耗。"""
    rows = channel.report['http']
    if rows:
        row, = rows
        _write(writer, 'meter', status=row['status'], elapsedMs=row['elapsedMs'],
               requestBytes=row['requestBytes'], responseBytes=row['responseBytes'], tokens=tokens)


def _closed(reader):
    """检查 reader（二进制标准输入流）的对端是否结束，返回 bool。只观察本次连接，不抢读下一份本人决定。"""
    if reader is not sys.stdin.buffer:
        return False
    if sys.platform == 'darwin':
        import select
        from contextlib import closing
        # Node 的子进程管道在 Mac 上可能是 socketpair。EV_EOF 同时覆盖管道和套接字关闭。
        with closing(select.kqueue()) as watcher:
            event = select.kevent(reader.fileno(), filter=select.KQ_FILTER_READ, flags=select.KQ_EV_ADD)
            return any(row.flags & (select.KQ_EV_EOF | select.KQ_EV_ERROR) for row in watcher.control([event], 1, 0))
    if sys.platform != 'win32':
        return False
    import ctypes
    import msvcrt
    # 关闭和句柄无效均须停止观察。只能探测本次父进程管道，绝不枚举别的进程或会话。
    handle = ctypes.c_void_p(msvcrt.get_osfhandle(reader.fileno()))
    return not ctypes.windll.kernel32.PeekNamedPipe(handle, None, 0, None, None, None)


def _identity(prefix, model, seen):
    """完整前缀已通过严格单响应、连续编号和动作检查，再核实创建帧的显式目标与本批唯一身份。"""
    identity = None
    for _, raw in stream._frames(prefix):
        event = c.decode_object(raw)
        if event['type'] not in ('response.created', 'response.in_progress'):
            continue
        # 没有终态时不能容忍目标缺失。即使其余字段已构成合法前缀，也先等完整流再核验。
        row = event['response']
        if row.get('model') != model or row['id'] in seen:
            return None
        identity = row['id']
    return identity


def _public_prefix(text, protected):
    """截留可能跨分块的敏感前缀。最多比较前三字符，宁可推迟展示到终态也不提前披露一段密钥。"""
    end = len(text)
    for value in protected:
        c.require(value not in text, 'REFLECTION')
        # 潜在未完整回显只会从末尾 len(value)-1 字内开始。单、双字符结尾也要拦住。
        first = max(0, len(text) - len(value) + 1)
        start = text.find(value[:3], first)
        if start != -1:
            end = min(end, start)
        for size in (1, 2):
            if len(value) > size and text.endswith(value[:size]):
                end = min(end, len(text) - size)
    return text[:end]


class _Preview:
    """只观察用户新题的完整 SSE 前缀，不处理引用和终态。每个新题独立计数和核对已发正文。"""

    def __init__(self, host, seen, denied):
        """绑定本轮响应排除清单、原生预置摘要和不可公开配置。仅保留有界的临时原始前缀。"""
        self.host, self.seen = host, seen
        config = host.config
        self.protected = (config.token, config.base_url, config.model, *denied)
        self.buffer = bytearray()
        self.sent = ''
        self.identity = None
        self.minimum = self.count = self.next_time = 0

    def observe(self, chunk):
        """几何递增地抽查真实分块，限制总扫描量、事件频率与内存。超出观察范围仍须核验整份回答。"""
        if self.count >= 128 or len(self.buffer) + len(chunk) > 524288:
            self.count = 128
            return
        self.buffer.extend(chunk)
        # 半帧、半个 UTF-8 字符或尚未收齐的转义不能通过截去末尾强行凑成一条可见增量。
        size = len(self.buffer)
        if size < self.minimum or not self.buffer.endswith((b'\n\n', b'\r\n\r\n')):
            return
        now = time.monotonic()
        if now < self.next_time:
            return
        # 每次复验全部前缀，按原始字节数至少增长 1/12 后才重复扫描，避免超长逐字流二次方开销。
        self.minimum = size + max(128, size // 12)
        prefix = bytes(self.buffer)
        text = stream.partial_text(prefix)
        if not text:
            return
        # 带推理、缓冲、动作、断号和未识别元数据的前缀都不会产生 text。身份缺证继续等终态。
        identity = _identity(prefix, self.host.config.model, self.seen)
        if not identity:
            return
        c.require(self.identity in (None, identity) and '\x00' not in text, 'RESPONSE_REUSE')
        safe = _public_prefix(text, self.protected)
        # 只送新增的已核实正文，不补造引用，不在同一轮对已显示片段执行替换。
        c.require(safe.startswith(self.sent), 'RELAY_TEXT')
        if len(safe) <= len(self.sent):
            return
        self.host.current()
        c.require(not _closed(self.host.reader), 'REVOKED')
        _write(self.host.writer, 'delta', text=safe[len(self.sent):])
        self.identity, self.sent = identity, safe
        self.next_time = now + 0.08
        self.count += 1

    def finish(self, identities, text):
        """同一 HTTP 回执的最终响应号和解码正文必须覆盖全部可见片段，失配则原尝试留待核实。"""
        if self.identity is not None:
            c.require(identities == {self.identity} and text.startswith(self.sent), 'RELAY_TEXT')


class _Host:
    """启动只绑定一组配置；每个准入样本和用户新题都须领取对应的一次性桌面许可。"""

    def __init__(self, reader, writer):
        """仅在收到明确核验请求后读配置，固定程序路径和当前中转，模型与认证均不交给桌面。"""
        self.reader, self.writer = reader, writer
        self.config = selected.selected()
        self.binary = selected.question_binary()
        self.allowed = False
        self.preview = None

    def begin(self, seen, denied):
        """收到原生守卫后才为普通问答创建观察器，核验四题和其他请求不继承旧观察状态。"""
        c.require(self.preview is None and self.allowed, 'REVOKED')
        self.preview = _Preview(self, seen, denied)

    def current(self):
        """配置或程序定位发生变化即停用。程序摘要与版本另由每个原生回合复核。"""
        c.require(selected.selected() == self.config, 'CONFIG')
        c.require(selected.question_binary() == self.binary, 'BINARY_CHANGED')

    def guard(self):
        """收件核实后才生成新挑战，拒绝预填、重放、替换或附带其他参数的决定。"""
        c.require(not self.allowed, 'REPEATED')
        identity = secrets.token_hex(16)
        _write(self.writer, 'guard', id=identity)
        c.require(_read(self.reader) == dict(op='allow', id=identity), 'REVOKED')
        # 桌面同意只对这一题有效，等待过程中切换目标也不能继续。
        self.current()
        self.allowed = True
        return True

    def exchange(self, packet):
        """按一次守卫发送 packet 的两条已核准消息并返回原始完整流。仅 T05 隔离题附计时，不向页面追加字段，失败不重试。"""
        c.require(self.allowed, 'REVOKED')
        self.allowed = False
        channel = relay.Relay(self.config, {'one': packet}, enabled=True)
        preview, self.preview = self.preview, None
        watch = relay.Watch(lambda: _closed(self.reader), preview.observe if preview else None)
        finish = None
        # 仅 Windows 本批虚构问答的独占临时根会启用数字计时，四道验证、普通工作区及其他平台不加载验收模块。
        if preview and sys.platform == 'win32' and os.path.basename(os.environ.get('TEMP', '')).startswith('bandi-w20-t05-'):
            from .w20_wire import local_watch
            watch, finish = local_watch(watch)
        tokens = None
        try:
            raw = channel.send('one', packet, watch=watch)
            # 本题计量与批内去重共用完整流规则，避免两处对同一推理项的中转字典判定不一致。
            identities = set()
            result = admission.complete_reply(raw, self.config.model, identities)
            tokens = result['usage']['total_tokens']
            # 仅查 SSE 原始字节会漏掉回答对象内的二次 Unicode 转义，必须解码正文再交给原生客户端。
            data = c.decode_object(result['text'])
            c.require(type(data.get('text')) is str, 'ANSWER_TEXT')
            _safe(data['text'], self.config)
            if preview:
                preview.finish(identities, data['text'])
            # 到此才能把当次观测标为传输完整。客户端后续的归属核实、回答落库仍是独立的必要证据。
            if finish:
                finish()
            return raw
        finally:
            _meter(self.writer, channel, tokens)

    def run(self):
        """先完成同批四题，再顺序接收新问题；断线后不得从旧输入、旧报告或原生历史恢复资格。"""
        # 绑定一次方法对象，避免 Python 每次访问实例方法产生不同对象而误认为切换接收方。
        exchange = self.exchange
        binding = admission.admit(self.binary, self.config.model, exchange, guard=self.guard, begin=self.begin)
        self.current()
        _write(self.writer, 'ready', binding=binding)
        while True:
            message = _read(self.reader)
            c.require(message.get('op') == 'ask' and set(message) == {'op', 'packet'}, 'PROTOCOL')
            self.current()
            # 只接受正式服务核过的本题文本和选区。检查解码后的字段，不能把认证当作问题或资料投递。
            packet = message['packet']
            _safe(packet['question'], self.config)
            for part in packet['excerpts']:
                _safe(part['text'], self.config)
            answer = admission.ask(self.binary, self.config.model, packet, exchange, self.guard)
            # 原生回执返回期间发生换配置时不再交付正文，留给原尝试按失联处理。
            self.current()
            _write(self.writer, 'answer', answer=answer)


def serve(reader, writer):
    """只处理一次核验生命周期。任何错误关闭本批，外部报文、系统路径、配置或异常细节不回显。"""
    try:
        c.require(_read(reader) == {'op': 'verify'}, 'PROTOCOL')
        _Host(reader, writer).run()
    except (EOFError, BrokenPipeError):
        return
    except Exception as error:
        reason = str(error) if type(error) is ValueError and str(error) in _REASONS else 'UNVERIFIED'
        try:
            _write(writer, 'blocked', reason=reason)
        except OSError:
            # 管道已关闭时没有其他收件人，不向终端或文件补写错误。
            return


if __name__ == '__main__':
    serve(sys.stdin.buffer, sys.stdout.buffer)
