"""W19 同版负载控制。仅显式开启实测才使用第三方；模拟、零任务均无配置读取或模型调用。"""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from math import isfinite
import secrets
from threading import Barrier, Event, Lock
from time import monotonic

from . import project_live as project
from . import project_trial as trial
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import Watch


@dataclass(repr=False)
class _Lane:
    """每路一个独立的已批准提议。原句柄、题号和尝试标识仅供本批比较，不写入返回报告。"""

    index: int
    case: str
    run: object
    proc: object = None
    attempt: str = ''
    started: float = 0
    request: float = 0
    permitted: float = 0
    released: float = 0
    sent: float = 0
    first: float = 0
    received: float = 0
    ended: float = 0
    written: int = 0
    size: int = 0
    tokens: int | None = None

    def written_once(self, size):
        """仅在 HTTP 正文全部写完后标时，原生环回和桌面送达许可均不代表真实外发。"""
        require(not self.sent and type(size) is int and size > 0, 'POST')
        self.sent = monotonic()
        self.written = size

    def chunk(self, data):
        """按实际接收的第一块及最后一块计时，响应内容只在原有受控流解析器中使用。"""
        require(self.sent and type(data) is bytes and data, 'RESPONSE')
        self.received = monotonic()
        self.first = self.first or self.received
        self.size += len(data)

    def confirm(self, usage):
        """核实完整流、观察字节、唯一 HTTP 尝试和正常原生退出。模拟路线不计算真实请求与用量。"""
        if self.run is None:
            require(usage is None and not self.sent, 'OFFLINE')
            return
        report = self.run.relay.report
        require(report['attempts'] == report['completed'] == 1 and self.proc.poll() == 0, 'INCOMPLETE')
        # 传输报告、独立钩子及原始请求顺序分别核对，忙碌进程和已许可操作不能冒充在途请求。
        row, = report['http']
        require(0 < self.written == row['requestBytes'] and 0 < self.size == row['responseBytes'], 'METER')
        require(self.released <= self.sent <= self.first <= self.received <= self.ended, 'TIMING')
        self.tokens = usage['total_tokens']
        require(type(self.tokens) is int and self.tokens >= 0, 'METER')

    def report(self, origin):
        """所有时间以宿主指定的本批单调起点为准。模拟保留管道时序，不虚构进程、传输和用量。"""
        def ms(value):
            """只在生成证据时舍入；没有真实传输的时点用空值表示。"""
            return round((value - origin) * 1000) if value else None

        require(origin <= self.started <= self.request <= self.permitted <= self.released <= self.ended, 'TIMING')
        return dict(index=self.index, startedMs=ms(self.started), requestMs=ms(self.request),
                    permittedMs=ms(self.permitted), releasedMs=ms(self.released),
                    barrierMs=round((self.released - self.permitted) * 1000), sentMs=ms(self.sent),
                    firstByteMs=ms(self.first), receivedMs=ms(self.received), endedMs=ms(self.ended),
                    tokens=self.tokens, requestBytes=self.written, responseBytes=self.size)


def _prepare(count, pool, live):
    """所有路线先完成同目标独立预检。离线只生成不同的虚构表头题，不能经此路径获取认证。"""
    if not live:
        return [_Lane(i, 'W17-' + secrets.token_hex(8), None) for i in range(count)]
    target = project.selected()
    runs = list(pool.map(project._prepare, [target] * count))
    # 每路固定一个独立预检身份和单题额度，避免把同一进程或同一份可变发送器分给多个尝试。
    require(len({run.batch.binary for run in runs}) == 1, 'BINARY_CHANGED')
    require(len({id(run.relay) for run in runs}) == count, 'REUSE')
    return [_Lane(i, run.batch.cases[0], run) for i, run in enumerate(runs)]


def _separate(lanes):
    """实际客户端的临时根、原生身份和回执号以未脱敏值仅在内存对比，不能用不同盐的摘要证明独立。"""
    contexts = [lane.run.batch.contexts for lane in lanes]
    for field, count in (('roots', 2), ('identities', 6)):
        # 每路包括预检和实题，分别一套线程、回合、安装标识，任何跨路复用都会阻断整批。
        require(all(len(getattr(ctx, field)) == count for ctx in contexts), 'CONTEXT_REUSE')
        require(len(set().union(*(getattr(ctx, field) for ctx in contexts))) == count * len(lanes), 'CONTEXT_REUSE')


class _Group:
    """同一组只有一个许可屏障。等待本地回信时不持有调度锁，回复顺序由上级按 index 分派。"""

    def __init__(self, lanes, exchange, on_process):
        """绑定本批独立路次、同步交换器和只持有本次原句柄的采样回调。"""
        self.lanes, self.exchange, self.on_process = lanes, exchange, on_process
        self.aborted = Event()
        self.lock = Lock()
        self.responses = set()
        self.reason = None
        self.barrier = Barrier(len(lanes), action=self.validate, timeout=60)

    def validate(self):
        """各路原生收件及本人许可全部完成后才可离开屏障。漏项、换配置和跨路复用都不能部分放行。"""
        lanes = self.lanes
        require(not self.aborted.is_set() and all(lane.permitted for lane in lanes), 'PERMISSION')
        require(len({lane.attempt for lane in lanes}) == len(lanes), 'RESERVATION')
        if lanes[0].run is None:
            return
        # 回调只是为取样提供原进程。直到释放之前每个句柄都必须仍然有效，不能用 PID 重新打开进程。
        require(all(lane.proc.poll() is None for lane in lanes), 'EARLY_EXIT')
        require(len({lane.proc.pid for lane in lanes}) == len(lanes), 'REUSE')
        _separate(lanes)
        require(all(lane.run.recheck() is True for lane in lanes), 'PROJECT_REVOKED')

    def message(self, lane, request):
        """给原三步协议补上唯一的路号。应答由同一上级连接转回，错路或伪整数不能被原核权逻辑采纳。"""
        require(not self.aborted.is_set(), 'ABORTED')
        reply = self.exchange(dict(request, index=lane.index))
        require(type(reply) is dict and type(reply.get('index')) is int and reply['index'] == lane.index, 'LANE')
        return {k: v for k, v in reply.items() if k != 'index'}

    def propose(self, lane, permit):
        """三步交接共用原生提议端和原许可判定。各路独立计量，收齐所有许可之前零次外发。"""
        def authorize(links):
            """原生收件已核实，此时才向桌面领取本次许可。单列等齐时间，不能当作中转响应延迟。"""
            lane.request = monotonic()
            require(permit(links) is True, 'PERMISSION')
            lane.permitted = monotonic()
            self.barrier.wait()
            lane.released = monotonic()
            return not self.aborted.is_set()

        if lane.run is None:
            lane.started = monotonic()
            return trial._rehearsal(lane.case, authorize)

        def started(proc):
            """仅实题的原程序启动时回调，预检进程绝不并入负载样本，采样者不得通过 PID 重新打开。"""
            require(lane.proc is None and not self.aborted.is_set(), 'ABORTED')
            lane.started, lane.proc = monotonic(), proc
            if self.on_process is not None:
                self.on_process(lane.index, proc)

        lane.run.batch.observe_process(started)
        watch = Watch(self.aborted.is_set, lane.chunk, lane.written_once)
        receipt = lane.run(lane.case, authorize, watch=watch)
        # 单题原通道只能判定本路是否重放。交给桌面以前还须排除独立额度间的重复响应号。
        identities = lane.run.batch.contexts.responses
        with self.lock:
            require(len(identities) == 1 and not self.responses.intersection(identities), 'RESPONSE_REUSE')
            self.responses.update(identities)
        return receipt

    def work(self, lane):
        """每路只执行一次预留、核权和原尝试结算。失败解除等待，不换配置、不补发或伪造退出状态。"""
        def exchange(request):
            """路由只携带原工序必需字段，窗口不取得目标地址、认证、PID 或外部原始事件。"""
            return self.message(lane, request)

        def propose(case, permit):
            """原题号与当前独立批次必须逐字相同，不能代替其他路领用。"""
            require(case == lane.case, 'CASE')
            return self.propose(lane, permit)

        try:
            reservation = exchange(dict(case=lane.case))
            lane.attempt = reservation['reserved']
            result, usage = trial._round(lane.case, propose, exchange, reservation)
            # 原生关联、列名提议和收件证据由 _round 检查。这里只认对应路次的一份完成结算。
            lane.ended = monotonic()
            require(_strict(result, dict(settled='done')), 'SETTLEMENT')
            lane.confirm(usage)
        except BaseException as error:
            # 仅保留已知短码，跨线程错误可能含本机标识、配置或收件正文。停止信号不承诺远端已取消。
            allowed = {'LANE', 'PERMISSION', 'RESERVATION', 'EARLY_EXIT', 'CONTEXT_REUSE', 'PROJECT_REVOKED',
                       'SETTLEMENT', 'RELAY_TIMEOUT', 'RELAY_RESPONSE', 'RELAY_TRANSPORT', 'METER', 'TIMING',
                       'RESPONSE_REUSE'}
            with self.lock:
                reason = str(error) if type(error) is ValueError else ''
                self.reason = self.reason or (reason if reason in allowed else 'UNVERIFIED')
            self.aborted.set()
            self.barrier.abort()
            raise


def _report(lanes, origin, live):
    """只按实传区间测量峰值与共同在途时间，不用屏障等待、进程存活或模拟耗时替代外部请求重叠。"""
    count = len(lanes)
    summary = dict(source=('live' if live else 'offline') if count else 'idle', count=count,
                   requests=count if live else 0, overlapMs=0, inFlightMs=0, peak=0,
                   lanes=[lane.report(origin) for lane in lanes])
    if not count or not live:
        return summary
    # 严格比较同一单调时钟下测得的发完与收件时点。只在展示时取整，不靠四舍五入判断重叠。
    last = max(lane.sent for lane in lanes)
    summary['peak'] = max(sum(x.sent <= lane.sent < x.received for x in lanes) for lane in lanes)
    # overlap 取所有路都尚未看到首块的更窄区间，inFlight 允许某路已收到部分字节。无交集就如实报零。
    if count > 1:
        summary['overlapMs'] = max(0, round((min(lane.first for lane in lanes) - last) * 1000))
    summary['inFlightMs'] = max(0, round((min(lane.received for lane in lanes) - last) * 1000))
    return summary


def run(count, exchange, *, live=False, started=None, on_process=None):
    """受控入口。exchange 为线程安全同步函数，started 为单调秒，on_process(index, proc) 仅在本机取样。"""
    require(type(count) is int and count in (0, 1, 2, 4) and type(live) is bool, 'COUNT')
    require(callable(exchange) and (on_process is None or callable(on_process)), 'OPTIONS')
    origin = monotonic() if started is None else started
    require(type(origin) in (int, float) and isfinite(origin) and 0 <= origin <= monotonic(), 'TIMING')
    # 零路只用于外层窗口空闲取样。不会读取凭据、启动客户端、占用任务或交付任何问题。
    if not count:
        return _report([], origin, False)
    with ThreadPoolExecutor(max_workers=count) as pool:
        lanes = _prepare(count, pool, live)
        require(len({lane.case for lane in lanes}) == count, 'CASE')
        group = _Group(lanes, exchange, on_process)
        jobs = [pool.submit(group.work, lane) for lane in lanes]
        # 任一路失败都不能汇总为整组成功。等待本批进程清理后再将固定错误码交还上级。
        for job in jobs:
            if job.exception() is not None:
                raise ValueError(group.reason or 'UNVERIFIED')
    return _report(lanes, origin, live)
