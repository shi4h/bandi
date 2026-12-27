"""任务故障实窗只连接本机环回。明确的客户端拒绝和缺少可靠回执的断流均不允许外发或重试。"""
from copy import deepcopy
import time

from . import codex_probe as c
from . import codex_task_trial as task
from . import codex_trial as trial


def _offline(*_):
    """独立故障样本没有远端执行器。即使误入常规投递函数也立即中止。"""
    raise ValueError("LOCAL_ONLY")


def _partial(model):
    """构造只有开始帧的本机响应，模拟转发端收到了开头却无法证明终态的场景。"""
    data = c.reply_stream("不可交付的虚构正文", model, None)
    return data.split(b"\n\n", 1)[0] + b"\n\n"


class _Fault(trial.Trial):
    """本机故障检查沿用同一项任务预检。窗口仍须独立确认，代码不接收转发地址和执行函数。"""

    def __init__(self, binary, model, fault):
        """只允许本机主动拒绝或未收齐事件。两组各用一次全新资格、目录、短期线程和独立窗口。"""
        c.require(fault in ("rejected", "truncated"), "FAULT")
        super().__init__(binary, model, "task", _offline)
        self.fault = fault
        self.calls = 0
        self.observed = False

    def _client(self, mode, spec):
        """窗口已领取独立任务后启动真实客户端。在绑定当次原生请求后才注入本机故障。"""
        c.require(mode == "failed" and not self.calls, "REPEATED")
        self._live()
        sample = trial._Sample(mode, deepcopy(spec))
        model = self._contexts.model

        def inject(body, root, marker):
            """双重核对真实源包。断流先走与外部试验相同的事件校验器，拒绝时只发送本机固定状态。"""
            self._contexts.inspect(body, root, marker, sample)
            self._live()
            self.calls += 1
            c.require(self.calls == 1, "REPEATED")
            if self.fault == "rejected":
                return c.REFUSE_REQUEST
            # 没有终态，不能根据已开始帧推断失败。以原始事件流被拒绝作为唯一的断流触发证据。
            try:
                trial._reply(_partial(model), model, self._contexts.responses)
            except ValueError as exc:
                self.observed = str(exc) == "TRUNCATED"
                raise
            raise ValueError("INVALID_STREAM")

        result = c.probe(self._binary, model, c.encode(spec).decode(), inject)
        self.observed = self.fault == "rejected" and result is c.REJECTED_TURN
        c.require(self.observed, "FAILED_TURN")
        return result

    def exercise(self):
        """只在对应故障已被独立核实、窗口重载后仍只有一份记录且原稿可继续时生成脱敏证据。"""
        self._prepare("failed")
        try:
            window = task.trial(deepcopy(self._binding), "failed", self._client)
            expected = "failed" if self.fault == "rejected" else "unknown"
            c.require(self.calls == 1 and self.observed and window["state"] == expected, "WINDOW_STATE")
            c.require(window["draftRestored"] is True and window["documents"] == 0, "WINDOW_CHECK")
            # 某些客户端也会将断流转成通用错误。没有带标记的终态时一律只认待核实。
            return dict(self.report, ok=True, fault=self.fault, localOnly=True, externalRequests=0,
                        localRequests=self.calls, window=window, completedAt=int(time.time()*1000),
                        explicitClientFailure=self.fault == "rejected", truncatedBlocked=self.fault == "truncated")
        finally:
            self._binding = self._exchange = None


def exercise(binary, model):
    """以已核实的程序和目标运行两份本机反例。不接收认证项，不生成外部样本或覆盖模型截图。"""
    return [_Fault(binary, model, fault).exercise() for fault in ("rejected", "truncated")]
