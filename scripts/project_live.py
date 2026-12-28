"""W19 独立单窗虚构项目。手动派发一题，或显式运行三档实窗验收；不读取历史库或已装程序。"""
import json
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
from time import monotonic

from . import codex_probe as c
from . import project_codex as project
from . import project_delivery as delivery
from . import project_trial as trial
from .codex_selected import selected
from .codex_trial import LIMIT, _strict
from .project_relay import Relay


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
