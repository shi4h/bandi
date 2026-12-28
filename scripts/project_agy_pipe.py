"""管理宿主独占的单次 ACP 管道；没有启动命令、全局进程查找、登录或自动重连入口。"""
from queue import Empty, SimpleQueue
from threading import Thread
from time import monotonic

from .codex_probe import decode_object, encode, require


class Pipe:
    """只接管宿主为本次复核创建的二进制 Popen；所有阶段共享一个等待截止时间。"""

    def __init__(self, process, deadline, current):
        """保存专用进程、单调时钟截止点和资格回调，另起只读线程避免卡死在未写完的一行。"""
        self.process = process
        self.deadline = deadline
        self.current = current
        self.rows = SimpleQueue()
        self.reader = Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        """将严格限量的完整行送到主线程；半行、超限或读失败均不能冒充干净的流结束。"""
        try:
            with self.process.stdout as stream:
                total = 0
                for _ in range(80):
                    # 一次只传固定短文本。限制总计、单行和帧数，防止持续输出占用无界内存。
                    line = stream.readline(65537)
                    if not line:
                        self.rows.put(None)
                        return
                    total += len(line)
                    # 没有换行的尾部 JSON 即便可解析，也不能用作结束回执。
                    if total > 131072 or len(line) > 65536 or not line.endswith(b'\n'):
                        break
                    self.rows.put(line)
        except (OSError, ValueError, TypeError, AttributeError):
            pass
        self.rows.put(b'')

    def send(self, number, method, params):
        """仅写一条由适配器构造的小请求，超时或短写时中止，避免重发已到达的内容。"""
        frame = encode(dict(jsonrpc='2.0', id=number, method=method, params=params)) + b'\n'
        self.current()
        require(len(frame) <= 2048 and self.deadline > monotonic(), 'SEND')
        stream = self.process.stdin
        require(stream.write(frame) == len(frame), 'SHORT_WRITE')
        stream.flush()

    def receive(self):
        """在共同期限内取一帧，异常闭管、重复字段或不合法编码均不返回可用回执。"""
        while True:
            remaining = self.deadline - monotonic()
            if remaining <= 0:
                raise TimeoutError
            try:
                # 静默等待也要定期重查宿主资格。长时间无回复不能阻碍撤权关停。
                line = self.rows.get(timeout=min(remaining, 0.25))
            except Empty:
                self.current()
                continue
            self.current()
            require(line, 'INCOMPLETE')
            return decode_object(line)

    def close(self):
        """关闭输入并确认无尾帧且正常退出；卡住只终止本次独占进程，返回值决定是否丢弃候选。"""
        limit = min(self.deadline, monotonic() + 0.5)
        try:
            self.process.stdin.close()
            self.process.wait(timeout=max(0, limit - monotonic()))
        finally:
            # 连接器只可交出本轮新进程。失联、未完成清理和非零退出均不能转换成可用意见。
            if self.process.poll() is None:
                self.process.kill()
                self.process.wait(timeout=0.5)
            self.reader.join(timeout=max(0, limit - monotonic()))
        # 终态之后仍有额外消息时可能混入其他回合，只有直接读到 EOF 才承认本次闭管。
        return (not self.reader.is_alive() and self.process.returncode == 0 and monotonic() <= limit
                and not self.rows.empty() and self.rows.get_nowait() is None)
