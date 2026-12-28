"""W19 独立单窗虚构项目。手动派发一题，或显式运行三档实窗验收；不读取历史库或已装程序。"""
import json
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic

from . import codex_probe as c
from . import project_codex as project
from . import project_delivery as delivery
from . import project_trial as trial
from .codex_selected import selected
from .codex_trial import LIMIT, MAX_STREAM, _strict
from .project_relay import Relay, Watch


def _prepare(initial=None):
    """固定本机项目版和当前第三方配置，只登记一个新题。每次投递在原生和工作台核对后重查选择。"""
    source = shutil.which("codex.exe")
    c.require(source, "CLIENT")
    binary = Path(source).resolve(strict=True)
    target = selected()
    # 三档各有独立题号，但不能在两档之间自动切换到另一账号或中转。
    c.require(initial is None or target == initial, "PROJECT_REVOKED")
    batch = project.Batch(binary, target.model, 1)
    # 预检只走本机固定响应。四项问答配置和历史报告都不能替代本轮七项检查及宿主反例。
    batch.preflight(batch.cases[0])
    controls = dict(blocked=list(c.BLOCKED_METHODS), writtenBytes=0, reverseRequestBlocked=True)
    c.require(_strict(c.host_controls(), controls), "HOST_DENIED")
    relay = Relay(target, batch.approved, enabled=True)
    deadline = monotonic() + LIMIT

    def current():
        """检查模型、地址、认证和程序均未变更。获准的用户决定不能扩展到新配置或超时后的一题。"""
        entry = shutil.which("codex.exe")
        return bool(entry and Path(entry).resolve(strict=True) == binary and selected() == target
                    and monotonic() < deadline)

    return trial.ApprovedRun(batch, relay, recheck=current)


class _Tracking:
    """单题在途观察只发送原预留的累计净字节。开始和结束不造进度，计数不代表已取得有效候选。"""

    def __init__(self, case, attempt, exchange, cancelled):
        """绑定本次题号、尝试与管道。cancelled 可被静默等待监视线程调用，只允许非阻塞检查。"""
        self.case, self.attempt = case, attempt
        self.exchange, self.cancelled = exchange, cancelled
        self.ended = Event()
        self.stopped = False
        self.seq = self.size = self.next_time = 0

    def disconnected(self):
        """监视线程不读取决定。管道一旦失效就锁定停止状态，后续恢复也不能接收旧提议。"""
        if not self.ended.is_set() and self.cancelled is not None:
            try:
                if self.cancelled() is not False:
                    self.ended.set()
            except Exception:
                # 监听异常无法证明原接收方仍在线，按断管处理，不传播可能带路径的系统错误。
                self.ended.set()
        return self.ended.is_set()

    def observe(self, chunk):
        """仅在传输层确认 200 及事件流头后统计实收分块。首块立即报告，后续限频且最多 32 帧。"""
        c.require(not self.disconnected(), "TRACKING_LOST")
        c.require(type(chunk) is bytes and 0 < len(chunk) <= MAX_STREAM - self.size, "TRACKING_SIZE")
        self.size += len(chunk)
        now = monotonic()
        # 进度不发送正文、摘要、模型标识、用量估计或请求头。限频期间仍完整统计原流用于终态核实。
        if self.seq >= 32 or now < self.next_time:
            return
        self.seq += 1
        progress = dict(seq=self.seq, bytes=self.size)
        try:
            reply = self.exchange(dict(case=self.case, attemptId=self.attempt, progress=progress))
            # 只有本人明确停止才给上层专用码。错号、数字冒充布尔、额外字段和管道故障一律待核实。
            self.stopped = _strict(reply, dict(seq=self.seq, tracking=False))
            c.require(_strict(reply, dict(seq=self.seq, tracking=True)), "TRACKING_LOST")
            self.next_time = monotonic() + 0.15
        except Exception:
            self.ended.set()
            raise ValueError("TRACKING_LOST") from None

    def propose(self, run, permit):
        """所有回包只走原提议端一次。禁止把零分块、不同传输的字节或停跟踪后的迟到回执交给审批。"""
        def current(links):
            """由原批次先消费题号，再检查本次连接。领到预留后失联也不能重用旧题取得新的许可。"""
            c.require(not self.disconnected(), "PROJECT_REVOKED")
            return permit(links)

        watch = Watch(self.disconnected, self.observe)
        receipt = run(self.case, current, watch=watch)
        c.require(not self.disconnected(), "TRACKING_LOST")
        row, = run.relay.report["http"]
        c.require(self.seq > 0 and self.size == row["responseBytes"], "TRACKING_SIZE")
        return receipt


def tracked_round(run, exchange, reservation, *, cancelled=None):
    """仅供显式同窗模式在收到唯一预留后调用。返回原结算与用量，停止或断管须由原尝试记为待核实。"""
    c.require(type(run) is trial.ApprovedRun and len(run.batch.cases) == 1, "PROJECT_CHANNEL")
    c.require(callable(exchange) and (cancelled is None or callable(cancelled)), "PROJECT_CHANNEL")
    c.require(type(reservation) is dict and "reserved" in reservation, "RESERVATION")
    case, = run.batch.cases
    tracking = _Tracking(case, reservation["reserved"], exchange, cancelled)

    def propose(name, permit):
        """仅绑定本次预留的题目，候选、原生关联和许可仍由原流程复验，观察器不能替换题号。"""
        c.require(name == case, "PROJECT_REVOKED")
        return tracking.propose(run, permit)

    try:
        return trial._round(case, propose, exchange, reservation)
    except Exception as error:
        # Relay 仅暴露固定传输错误。停止事实只来自本次序号匹配的本地决定，不能解释为远端已终止。
        if tracking.stopped:
            raise ValueError("TRACKING_STOPPED") from None
        if type(error) is ValueError and str(error) == "TRACKING_STOPPED":
            raise ValueError("TRACKING_LOST") from None
        raise
    finally:
        tracking.ended.set()


def _window(run, scenario):
    """按指定场景启动独立空库与虚构双仓。手动确认和三档自动验收共享一次原生预留及回执核对。"""
    manual = scenario == "manual"
    c.require(type(run) is trial.ApprovedRun and (manual or scenario in trial.SCENARIOS), "PROJECT_CHANNEL")
    case, = run.batch.cases
    # 放在 .smoke 会触发项目索引的隐藏祖先拒绝，导致服务预留前断管。改在已忽略的非隐藏目录独占新根，
    # 保留目录策略，不枚举或复用任何既有安装产物。审批页的试验路径不含用户的私人临时目录。
    base = trial.ROOT / "release"
    base.mkdir(exist_ok=True)
    c.require(base.is_dir() and not base.is_symlink() and base.resolve() == base, "WINDOW_SCOPE")
    with TemporaryDirectory(prefix="project-live-", dir=base) as folder:
        with trial._controller(Path(folder), manual=manual) as exchange:
            reservation = exchange(dict(scenario=scenario, case=case))
            if manual and _strict(reservation, dict(canceled=True)):
                c.require(run.relay.report["attempts"] == 0, "TRANSPORT")
                return dict(结果="本人取消或确认超时", 请求=0)
            # 只有原服务在核对本次原生尝试后才取得一次发送机会。失联或未知结果不会重新申请。
            result, usage = trial._round(case, run, exchange, reservation)
    return _summary(scenario, result, usage, run.relay.report)


def _summary(scenario, result, usage, transport):
    """只公开检验过的调用与决定计数，不记录题号、身份、路径、配置或原始回包。"""
    c.require(transport["attempts"] == transport["completed"] == 1, "TRANSPORT")
    total = usage["total_tokens"]
    c.require(type(total) is int and total >= 0, "TRANSPORT")
    summary = dict(来源="本机 Codex 与已选第三方", 请求=1, 报告用量=total)
    if scenario == "manual":
        # 只接受原步骤核实后的两种结算。已完成开发仍不代表独立复核或交付验收。
        c.require(result in (dict(settled="done"), dict(settled="stopped")), "SETTLEMENT")
        return dict(summary, 决定="本人操作", 结果="完成开发" if result["settled"] == "done" else "拒绝并停止")
    checked = trial._confirmed(scenario, result)
    # 自动化代点仅用于隔离实窗联调，不能把模拟操作记录为真人签收。
    facts = checked["结果"]
    return dict(summary, 决定="脚本代点", 宽度=checked["宽度"], 结果=checked["开发结算"],
                写入=facts["写入"], 命令=facts["命令启动"], 毫秒=transport["http"][0]["elapsedMs"])


def _dual():
    """仅为显式验收复跑同一虚构双仓。两次独立挑战、一次开发和一次二版复核不能互借资格。"""
    print("仅限虚构双仓，脚本代点。将使用本机 agy 登录和已选第三方 Codex，可能计费。", flush=True)
    try:
        target = selected()
        reviewer = delivery.Reviewer(Path(shutil.which("agy.exe")).resolve(strict=True), authorized=True)
        reviewer.preflight()
        # 独立复核预检期间也可能切换中转。继续前再核对，避免让不同接收方承接旧决定。
        developer = _prepare(target)
        case, = developer.batch.cases
        result = delivery.exercise(case, developer, reviewer, route=delivery.Route(1280))
        # 原交付控制器已验证两版、工具许可、意见与验收的先后关系。对外只列固定结论与实际用量。
        totals = [row["实报用量"]["totalTokens"] for row in reviewer.reports]
        tokens = result["开发用量"]["total_tokens"]
        c.require(len(totals) == 3 and all(type(n) is int and n >= 0 for n in [tokens, *totals]), "METER")
        print(json.dumps(dict(宽度=1280, 结果="脚本代点，二版独立复核及验收通过",
                              开发用量=tokens, 两次核验及复核用量=totals), ensure_ascii=False))
        return 0
    except (Exception, KeyboardInterrupt):
        # 未取到完整收尾时不能根据回执数量推断零请求，特别是原生进程退出后临时目录仍被占用的情形。
        print("双仓验收未完成，已有请求及用量待核实，不补发。")
        return 1


def main(args):
    """默认手动单题。两种自动化参数互斥，只有显式双仓验收才能启动独立复核客户端。"""
    if args == ["--verify-dual"]:
        return _dual()
    if args not in ([], ["--verify"]):
        print("默认手动确认一题。--verify 为三档开发验收，--verify-dual 为虚构双仓独立复核。")
        return 2
    scenarios = tuple(trial.SCENARIOS) if args else ("manual",)
    initial = None
    for scenario in scenarios:
        run = None
        try:
            # 逐题重建配置、客户端上下文和额度。控制台只显示固定提示及核验后的脱敏统计。
            if initial is None:
                initial = selected()
            run = _prepare(initial)
            summary = _window(run, scenario)
            print(json.dumps(summary, ensure_ascii=False), flush=True)
        except (Exception, KeyboardInterrupt) as error:
            # 环回失败和中转失败可能携带系统路径或原始报文。白名单外统一隐藏，并明确是否已消耗机会。
            reason = str(error) if type(error) is ValueError else ""
            allowed = {"CONFIG", "CLIENT", "PROFILE", "BINARY_CHANGED", "PROJECT_REVOKED", "RELAY_TIMEOUT",
                       "RELAY_RESPONSE", "RELAY_STATUS", "RELAY_TRANSPORT", "CANDIDATE", "WINDOW_EOF"}
            used = run is not None and run.relay.report["attempts"] > 0
            print("本轮未完成。", reason if reason in allowed else "UNVERIFIED",
                  "已领取一次传输，结果待核实，不补发。" if used else "本题未外发。")
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
