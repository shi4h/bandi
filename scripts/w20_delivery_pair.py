"""同一受控项目中定点停止第一项，保留第二项的正常终态。仅显式实装用途可调用本轮选中的第三方。"""
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from time import monotonic, sleep
from uuid import UUID

from . import project_trial as trial
from . import win_parallel as parallel
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import Watch


class _Pair(parallel._Group):
    """沿用原并行实例的独立预检、收件许可、身份去重和同步屏障。只有第一项走人工打断协议。"""

    def __init__(self, lanes, exchange):
        """固定本批两路，不给等待中的同会话后续或其他任务任何外发资格。"""
        super().__init__(lanes, exchange, None)
        self.stop = Event()
        self.confirmed = 0.0

    def _decision(self, lane):
        """在两项分别完成写出后，只请求原窗第一项的停止决定。判断未通过时，中止该轮而非等待后重试。"""
        reply = self.message(lane, dict(stop=lane.attempt))
        require(_strict(reply, dict(stopping=True)), 'STOP')
        self.confirmed = monotonic()
        self.stop.set()

    def _written(self, lane, size):
        """只在第一项实际 POST 全部写完时调用。第二项原样收发，不延迟它的响应或交付来制造重叠。"""
        lane.written_once(size)
        other = self.lanes[1]
        until = monotonic() + 8
        while not other.sent and not self.aborted.is_set() and monotonic() < until:
            sleep(.005)
        require(other.sent and not other.received and not self.aborted.is_set(), 'OVERLAP')
        self._decision(lane)
        # 停止发生在本次 POST 后、第一次读取前。原传输器的 finally 关闭连接，不能把本地放弃读取当成远端停算。
        raise ValueError('LOCAL_STOP')

    def _offer(self, lane, permit):
        """第一项仍走独立进程和原始核权。仅离线演练使用假身份，不创建真实进程或传输。"""
        def authorize(links):
            """原生链路经原服务核实，待两路许可和重验同时完成才释放发送权。"""
            lane.request = monotonic()
            require(permit(links) is True, 'PERMISSION')
            lane.permitted = monotonic()
            self.barrier.wait()
            lane.released = monotonic()
            return not self.aborted.is_set()

        if lane.run is None:
            lane.started = monotonic()
            trial._rehearsal(lane.case, authorize)
            self._decision(lane)
            raise ValueError('LOCAL_STOP')

        def started(proc):
            """只登记原生实题进程。开始前检查本路从未启动，不复用测试进程或其他路的句柄。"""
            require(lane.proc is None and not self.aborted.is_set(), 'ABORTED')
            lane.started, lane.proc = monotonic(), proc

        lane.run.batch.observe_process(started)
        watch = Watch(self.aborted.is_set, lane.chunk, lambda n: self._written(lane, n))
        lane.run(lane.case, authorize, watch=watch)
        raise ValueError('MISSED_STOP')

    def _first(self, lane):
        """一条打断只对应一次启动。只有确认按钮、传输关闭和客户端回收同时成立，才可断开原服务的该路。"""
        def channel(request):
            """本路全部消息带原序号，禁止另一条路接收预留、许可或停止确认。"""
            return self.message(lane, request)

        initial = channel(dict(case=lane.case))
        require(set(initial) == {'reserved'} and str(UUID(initial['reserved'])) == initial['reserved'], 'RESERVATION')
        lane.attempt = initial['reserved']
        try:
            trial._bound_proposal(dict(case=lane.case, attemptId=lane.attempt),
                                  lambda _, permit: self._offer(lane, permit), channel)
        except ValueError as error:
            # 原传输器不传播自定义异常。仅传输阶段故障且收到对应停止决定、核实原记录零收件才可判为本地停止。
            require(self.confirmed and self.stop.is_set(), 'UNCONFIRMED')
            require(str(error) == ('RELAY_TRANSPORT' if lane.run else 'LOCAL_STOP'), 'TRANSPORT')
        else:
            raise ValueError('MISSED_STOP')
        if lane.run:
            report = lane.run.relay.report
            require(report['attempts'] == 1 and report['completed'] == 0 and lane.proc.poll() is not None, 'PROCESS')
            row, = report['http']
            require(row['attempts'] == 1 and row['requestBytes'] == lane.written > 0, 'POST')
            require(not row['verified'] and row['responseBytes'] == 0 and not lane.run.batch.contexts.responses, 'STOP')
        lane.ended = monotonic()
        require(_strict(channel(dict(closed=lane.attempt)), dict(unknown=True)), 'RECOVERY')

    def work(self, lane):
        """第二项沿用原完整处理流程。第一项正常停止不得中断另一份投递；任一实际错误则不重新创建工作。"""
        if lane.index == 1:
            return super().work(lane)
        try:
            self._first(lane)
        except BaseException:
            self.aborted.set()
            self.barrier.abort()
            raise

    def propose(self, lane, permit):
        """仅离线替身在停止后给出合成应答。实传不延迟接收、不改送达顺序，若先于停止返回则验收不成立。"""
        response = super().propose(lane, permit)
        if lane.run is None:
            require(self.stop.wait(12), 'STOP')
        return response


def run(exchange, *, live=False):
    """按场景启动同一新库两次。只有实传需要当前配置；最末以统一单调时钟核实真实交集和第二项收到终态时点。"""
    require(type(live) is bool, 'MODE')
    mode = 'w20-pair' if live else 'w20-pair-offline'
    require(_strict(exchange(dict(scenario='w20', mode=mode)), dict(ready=True, count=2)), 'WINDOW')
    lock = Lock()

    def channel(request):
        """仅串行本机确认帧，外发和收件均不持有该锁。"""
        with lock:
            return exchange(request)

    start = monotonic()
    with ThreadPoolExecutor(max_workers=2) as pool:
        lanes = parallel._prepare(2, pool, live)
        require(lanes[0].case != lanes[1].case, 'REUSE')
        pair = _Pair(lanes, channel)
        jobs = [pool.submit(pair.work, lane) for lane in lanes]
        # 等两个本机执行端实际退场再触发重开，线程异常不向上交出含标识或原始回包的诊断。
        if any(job.exception() is not None for job in jobs):
            raise ValueError('PAIR_UNVERIFIED')
    before, after = lanes
    summary = dict(来源='已选第三方' if live else '本机合成对照', 操作='脚本代点', 外发=2 if live else 0)
    if live:
        latest = max(before.sent, after.sent)
        require(0 < latest < pair.confirmed < after.received <= after.ended, 'OVERLAP')
        # 只证明两路均已写完且本机仍在跟踪。远端是否停止、是否继续计费和第一项模型用量均未知。
        summary.update(两项写完至确认停止毫秒=round((pair.confirmed-latest)*1000),
                       停止至另一项收齐毫秒=round((after.received-pair.confirmed)*1000),
                       远端停止=None, 费用=None, 两路=[lane.report(start) for lane in lanes])
    window = channel(dict(finish=True))
    expected = dict(parallel=2, stoppedLocally=1, paused=1, done=1, held=1, reopened=True,
                    simulated=0, attempts=2, extraWindows=0)
    require(_strict(window, expected), 'RECOVERY')
    return dict(summary, 原窗=window)
