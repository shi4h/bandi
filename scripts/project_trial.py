"""W17 受控项目实窗。命令行只演练本地管道，真实提议限外层一次性授权程序注入，不读取本机中转配置。"""
from contextlib import contextmanager
import os
from pathlib import Path
import queue
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
from uuid import UUID

from . import codex_probe as c
from . import project_codex as project
from .codex_trial import _strict
from .project_relay import Relay, Watch


SCENARIOS = {"deny-write": (1024, 0, 0), "deny-command": (1280, 1, 0), "allow-command": (1440, 1, 1)}
ROOT = Path(__file__).resolve().parents[1]
DRIVER = ROOT / "scripts" / "project-window-trial.mjs"
TITLES = {"deny-write": "拒绝写入", "deny-command": "拒绝命令", "allow-command": "分别允许"}


class ApprovedRun:
    """只由当次外层控制器注入已冻结的传输实例，核实逐题 HTTP、模型终态与原生回执的关联。"""

    def __init__(self, batch, relay, *, recheck=None):
        """中转只持有本批白名单。可变配置由独立宿主在投递前重验，不把模型和认证交给窗口。"""
        c.require(type(batch) is project.Batch and type(relay) is Relay, "PROJECT_CHANNEL")
        c.require(recheck is None or callable(recheck), "PROJECT_CHANNEL")
        self.batch, self.relay, self.recheck = batch, relay, recheck

    def __call__(self, case, permit, *, watch=None):
        """仅同窗单题可绑定当次 watch。进度不能代替真实用量、原生成果和题号对应的唯一传输。"""
        c.require(watch is None or (type(watch) is Watch and self.batch.cases == (case,)), "PROJECT_CHANNEL")

        def send(name, packet):
            """原生核验和服务放行可能跨越配置切换。只有同一目标仍生效才消费原题，异常不换目标。"""
            if self.recheck is not None:
                c.require(self.recheck() is True, "PROJECT_REVOKED")
            # 只向原生与桌面两侧都确认的单题附加观察。登录、双仓和原验收入口沿用原来的完整回执。
            if watch is not None:
                c.require(watch.cancelled() is False, "PROJECT_REVOKED")
                return self.relay.send(name, packet, watch=watch)
            return self.relay.send(name, packet)

        before = self.relay.report["attempts"]
        result = self.batch.propose(case, permit, send)
        report = self.relay.report
        c.require(report["attempts"] == before + 1 and result["usage"], "TRANSPORT")
        # 按白名单中的原始序号绑定，不把其他题的成功计入当前操作。
        row = report["http"][-1]
        c.require(row["index"] == self.batch.cases.index(case) and row["verified"] is True
                  and row["status"] == 200 and row["attempts"] == 1, "TRANSPORT")
        return result


def _observations(value, states, *, completed=0):
    """只认固定场景的计数及回执关系，拒绝未知字段或正文混入待归档结构。"""
    writes = int(states[0] == "成功")
    commands = int(len(states) == 2 and states[-1] == "成功")
    count = writes + commands
    target = {"写入": writes, "命令启动": commands, "命令正常退出": commands, "允许": count,
              "拒绝": int("已拒绝" in states), "已领取": count, "回执": count, "已完成步骤": completed,
              "下游未启动": 1, "用户原备注保留": True, "后端约定未变": True, "动作": []}
    for index, state in enumerate(states):
        # 拒绝和申请阶段没有成功回执。命令成功才有退出码，且必须回指同一次写入。
        tested = bool(index and commands)
        target["动作"].append({"类型": "测试" if index else "写入", "状态": state, "有回执": state == "成功",
                             "退出码": 0 if tested else None, "原写入回执及后态相符": True if tested else None})
    # 窗口重排对象键不改变效果。按完整结构核对，避免把计数 1 当成实际许可。
    c.require(_strict(value, target), "EFFECT")


def _environment(root):
    """只把本轮临时目录、系统工具与已安装的 Git 搜索目录交给启动器，应用仍用原有空路径白名单。"""
    system = Path(os.environ["SystemRoot"]) / "System32"
    # Playwright 在 Windows 由 cmd.exe 启动应用。纯空搜索路径会在服务建库前失败，不能继承个人路径列表来修复。
    git = [p for p in os.environ["PATH"].split(";")
           if re.fullmatch(r"[A-Za-z]:\\[^:]*\\Git\\(?:cmd|bin)\\?", p, re.I)]
    locations = dict.fromkeys(("TEMP", "TMP", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA"), str(root))
    return dict(locations, SystemRoot=str(system.parent), WINDIR=str(system.parent),
                ComSpec=str(system / "cmd.exe"), PATH=";".join([str(system), *git]))


@contextmanager
def _controller(root, *, manual=False, workbench=None, windows=None, without_git=False):
    """仓内受控驱动仅接受固定场景。Windows 核验端另需核对系统登记，日常服务仍只得到本轮隔离根。"""
    c.require(type(manual) is bool, "WINDOW_PLATFORM")
    executable = shutil.which("node.exe")
    c.require(executable and os.name == "nt", "WINDOW_PLATFORM")
    binary = Path(executable).resolve()
    c.require(binary.name.lower() == "node.exe" and binary.is_file() and ROOT not in binary.parents, "WINDOW_NODE")
    # 只执行仓内固定驱动，标准错误不入报告，绝不向此进程传送模型、地址、认证或第三方回包。
    env = _environment(root)
    c.require(type(without_git) is bool, "WINDOW_PLATFORM")
    if without_git:
        # 只限定本试验的子进程环境，模拟未找到可信 Git，不改变本机安装、PATH 或其他窗口的工具。
        c.require(windows in ('candidate', 'candidate-stage') and not manual, "WINDOW_PLATFORM")
        env['PATH'] = str(Path(env['SystemRoot']) / 'System32')
    if windows is not None:
        # W20 独立安装产品仍用原受控驱动，候选用途不会由应用页或工作目录决定。
        if windows in ('candidate-stage', 'candidate'):
            env['BANDI_W20_CANDIDATE'] = '1'
            windows = 'installed' if windows == 'candidate' else 'stage'
        c.require(windows in ('stage', 'installed') and workbench is not None, "WINDOW_PLATFORM")
        env['BANDI_WIN_ACCEPTANCE'] = windows
        # 只有实装控制器核对当前用户的固定产品。应用环境从空白重建，绝不继承这里的本机路径。
        if windows == 'installed':
            for key in ('LOCALAPPDATA', 'ProgramFiles'):
                env[key] = os.environ[key]
            # Node 启动系统查询时会补传控制器的临时 USERPROFILE，导致已装产品查成另一位置。
            # 仅以独立字段交给查验子进程，不更换驱动自身、应用或客户端的隔离主目录。
            env['BANDI_REGISTRATION_HOME'] = os.environ['USERPROFILE']
    if workbench is not None:
        c.require(set(workbench) == {"home", "python", "cli", "node", "repo", "binary", "scratch"}, "WINDOW_PLATFORM")
        env["BANDI_CODEX_RUNTIME"] = c.encode(workbench).decode()
        if not manual:
            env["BANDI_CODEX_MEASURE"] = "1"
    process = subprocess.Popen([binary, DRIVER], env=env, cwd=ROOT, stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    incoming = queue.Queue()
    reader = threading.Thread(target=c.listen, args=(process, incoming), daemon=True)

    def exchange(request):
        """逐条等待当前工序的结构化回执。非白名单错误只归为联调未完成，不信任窗口的原始诊断。"""
        frame = c.encode(request) + b"\n"
        try:
            # 刷新时断管不能证明对方未收到决定。短写也必须终止，既不向外传递管道诊断，也不重复发送。
            c.require(process.stdin.write(frame) == len(frame), "WINDOW_INPUT")
            process.stdin.flush()
        except OSError:
            raise ValueError("WINDOW_INPUT") from None
        # 实窗手动等待时不能用演练超时代替本人退出。外发、原生启动和操作管道仍有各自独立时限。
        # 进度通道只等待一次本机确认，不能因手动入口放任中转线程无限占用。个人验证另含四道题的时间。
        # 多个任职、文档与四句组合需分别核验，只调整控制器总等待。每个外发回合及进度通道仍有原时限。
        separate_posts = windows and request.get("scenario") == "w20" and request.get("mode") in (
            "org", "paper", "paper-full", "memory", "qread", "qone", "qtwo", "qchat-one", "qchat-two", "org-roots", "qrule", "qchain", "qcut", "qhold", "qgate", "qgate-file", "queue-expire", "doc-expire", "org-expire", "export-expire", "qstop", "qisolate", "qplan", "qplan-local", "qsuccession", "qsuccession-local", "docdesk", "docdesk-full", "docdesk-nogit", "docdesk-local", "docdesk-full-local", "docdesk-nogit-local", "qhead", "qtransfer", "qproposals", "qamend", "qamend-next", "qwire", "qwire-next", "qmemory", "qreceive", "qquota", "paper-conflict", "paper-native")
        timeout = 12 if workbench and "progress" in request else None if manual else 1080 if separate_posts else 260 if workbench else 65
        reply = incoming.get(timeout=timeout)
        c.require(type(reply) is dict, "WINDOW_EOF")
        phase = reply.get("failed")
        if phase in ("prepare", "fixture", "reserve", "permit", "candidate", "decision", "settle", "workbench",
                     "write", "pause", "confirm", "inspect", "edition", "handoff", "acceptance", "selection"):
            # 仅保留仓内测试脚本行号供定位，避免断言原文泄漏临时路径或动作身份。
            line = reply.get("line")
            source = "_" + str(line) if type(line) is int and 0 < line < 5000 else ""
            # Windows 专项只接收前端预先限定的模块名和短码，防止误用调用方行号定位实窗问题。
            point, reason = reply.get('point'), reply.get('reason')
            if windows and point in ('win-accept-parallel', 'win-accept-ime', 'win-accept-metrics', 'win-accept-window',
                                     'win-accept-basic', 'win-accept-drift', 'win-accept-checkout', 'win-accept-panel',
                                     'win-accept-expiry', 'workbench-window', 'live-window', 'project-window-trial',
                                     'win-input', 'win-window', 'win-terminal', 'win-trial-navigation',
                                     'w20-ownership', 'w20-ownership-state', 'w20-brief-live', 'w20-fail-desk',
                                     'w20-return-check', 'w20-pending-exit', 'w20-timeout', 'w20-timeout-state', 'w20-timeout-proof',
                                     'w20-stale-view', 'w20-stale-view-frame', 'project-delivery-window',
                                     'w20-desk-exercise', 'w20-desk-project'):
                label = point.split('-')[-1].upper()
                if type(reason) is str and re.fullmatch('IME_[A-Z]+|TimeoutError|ERR_ASSERTION|CHECK', reason):
                    raise ValueError('WIN_' + label + '_' + reason.upper() + source)
            raise ValueError("WINDOW_" + phase.upper() + source)
        return reply

    def reap():
        """只等本次驱动退出，超时则终止并再次确认退出。即使等候失败，也收回已启动的读取线程和输出端。"""
        try:
            # 手动窗口有自己的退出核对，允许本人留在原任务检查结果或处理未保存草稿。
            process.wait(timeout=None if manual else 12)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        finally:
            # 线程启动前失败时不能 join 未启动的线程。已退出线程也保留 ident，仍须完成本次回收。
            if reader.ident is not None:
                reader.join(timeout=3)
            process.stdout.close()

    interrupted = False
    try:
        reader.start()
        yield exchange
    finally:
        # 关闭输入会再次刷新缓冲，断管时曾跳过后续回收并覆盖交接拒绝原因。先保留失败事实，再无条件收尾。
        try:
            process.stdin.close()
        except OSError:
            interrupted = True
        finally:
            reap()
    # 已有业务异常时保留其原始阶段。仅在业务正常结束时单独报告关闭失败，不能将其归档为成功。
    c.require(not interrupted, "WINDOW_INPUT")
    c.require(process.returncode == 0, "WINDOW_EXIT")
    c._finished_pipe(reader, incoming)


def _confirmed(scenario, result, *, delivery_width=None, desk=False):
    """按三种场景逐项查验独立计数、原件、结算和未启动的复核，返回仅含脱敏观察值的记录。"""
    width, writes, commands = SCENARIOS[scenario]
    if delivery_width is not None:
        # 同一双仓流程在三档宽度逐一核对。只有完整允许的当前任务可以追加交接，不能复用拒绝组。
        c.require(scenario == "allow-command" and type(delivery_width) is int and delivery_width in (1024, 1280, 1440),
                  "WINDOW_SCOPE")
        width = delivery_width
    c.require(set(result) == {"evidence", "settled"} and result["settled"] == ("done" if commands else "stopped"),
              "SETTLEMENT")
    evidence = result["evidence"]
    stages = ["写入申请"] + (["写入回执", "命令申请"] if writes else []) + ["最终结果"]
    images = [f"{TITLES[scenario]}-{label}-{width}.png" for label in stages]
    fixed = {"场景": scenario, "宽度": width, "高度": 900, "窗口": 1, "原总览申请失效": True, "布局核对": True, "截图": images}
    c.require(set(evidence) == set(fixed) | {"基线", "写入后", "命令待批", "结果"}, "WINDOW_SCOPE")
    c.require(all(c.encode(evidence[k]) == c.encode(v) for k, v in fixed.items()), "WINDOW_SCOPE")
    # 分开核对每一个时点。最终计数相同不能证明第一次允许后没有抢先运行测试。
    _observations(evidence["基线"], ["待授权"])
    if writes:
        _observations(evidence["写入后"], ["成功"])
        _observations(evidence["命令待批"], ["成功", "待授权"])
    else:
        c.require(evidence["写入后"] is None and evidence["命令待批"] is None, "EFFECT")
    # 普通工作区自行结算后才能查最后一份快照。专用演练仍保留零完成断言，两组不得互换。
    c.require(type(desk) is bool and (not desk or delivery_width == 1280 and writes == commands == 1), "WINDOW_SCOPE")
    states = (["成功"] if writes else []) + ["成功" if commands else "已拒绝"]
    _observations(evidence["结果"], states, completed=int(desk))
    return dict(evidence, 开发结算=result["settled"])


def _archive(root, case, screenshots, output):
    """只在明确取证时独占复制本轮遮罩截图。校验名称、普通文件及根目录后，拒绝覆盖任何旧证据。"""
    directory = root / ("evidence-" + case)
    c.require(directory.resolve() == directory and directory.is_dir(), "SCREENSHOT")
    for name in screenshots:
        # 只认两类预置截图，不能将用户路径、任意客户端内容或未检查的图片附带归档。
        c.require(re.fullmatch(r"(?:(拒绝写入|拒绝命令|分别允许|登录)-(写入申请|写入回执|命令申请|最终结果|命令待批|新版分工|分页原状)"
                               r"|双仓交付-(首版退回意见|新版待补测|本版补测回执|独立复核回执|提交待验收|本版已验收|服务变化拒绝验收|变更后保留旧回执))-(1024|1280|1440)\.png", name),
                  "SCREENSHOT")
        source = directory / name
        # 原图只在本次临时包生成。软硬链接和来自其他目录的同名文件都不能被归档。
        c.require(source.is_file() and source.resolve() == source and source.stat().st_nlink == 1, "SCREENSHOT")
        data = source.read_bytes()
        c.require(data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) < 4_000_000, "SCREENSHOT")
        with (output / name).open("xb") as file:
            file.write(data)


def _bound_proposal(proof, propose, exchange):
    """问答、开发和追加共用一次投递许可。原题与可选尝试由宿主指定，返回核准的原生关联和同回合答复。"""
    proof = proof.copy()
    live, approved = True, False
    guard = threading.Lock()

    def permit(links):
        """先向持有原任务的桌面服务核实一次当前权限，同一预留不能领取第二次发送资格。"""
        nonlocal approved
        # 原生环回在独立线程。只在登记和销毁时互斥，不能持锁等待桌面端答复或妨碍断管撤销。
        with guard:
            c.require(live and "links" not in proof, "SPENT")
            proof["links"] = dict(links)
        answer = exchange(proof)
        # 关联已登记时仍可能断开。放行前重查活性，提议端吞掉拒绝也无法交回候选。
        with guard:
            c.require(live and _strict(answer, {"permitted": True}), "PERMISSION")
            approved = True
        return True

    try:
        receipt = propose(proof["case"], permit)
    finally:
        # 首次核权前断管时没有链接，原判定仍能被迟到回调利用。正常或异常退出都立即关闭此回合。
        with guard:
            live = False
    c.require(approved and _strict(receipt["links"], proof["links"]), "NATIVE_BINDING")
    return proof, receipt


def _round(case, propose, exchange, reply):
    """只接受原项目的一次有效预留。回执绑定原生身份且与开发或追加提议相符后才交给审批端。"""
    c.require(set(reply) == {"reserved"} and str(UUID(reply["reserved"])) == reply["reserved"], "RESERVATION")
    proof, receipt = _bound_proposal({"case": case, "attemptId": reply["reserved"]}, propose, exchange)
    project.candidate(c.encode(receipt["answer"]).decode(), case)
    return exchange(dict(proof, answer=receipt["answer"])), receipt.get("usage")


def exercise(scenario, case, propose, *, output=None):
    """建立唯一原项目尝试。提议端必须先回传原生关联，取得本轮许可后，才能将同一回合的候选送入审批。"""
    c.require(scenario in SCENARIOS, "SCENARIO")
    real = type(propose) is ApprovedRun
    c.require(output is None or real, "NO_SIMULATION_ARCHIVE")
    c.require("columns" in project.expected(case), "CASE")
    with tempfile.TemporaryDirectory(prefix="bandi-project-") as directory:
        root = Path(directory).resolve()
        with _controller(root) as exchange:
            reply = exchange({"scenario": scenario, "case": case})
            result, usage = _round(case, propose, exchange, reply)
        # 控制进程无异常退出且没有迟到消息后，才保留去除原生标识与正文的本轮记录。
        evidence = _confirmed(scenario, result)
        evidence["来源"] = "第三方中转与本机 Codex" if real else "本机演练，无第三方传输凭证"
        if output is not None:
            _archive(root, case, evidence["截图"], output)
        return evidence, usage


def _login_checks(result):
    """按两次实窗与本机受控时钟的六份观察核对改版，拒绝多余字段、超范围截图与旧版测试冒用。"""
    c.require(set(result) == {"before", "after", "revision"}, "WINDOW_SCOPE")
    fixed = {"宽度": 1280, "高度": 900, "窗口": 1, "写入": 1, "命令启动": 0, "命令正常退出": 0,
             "回执": 1, "允许": 1, "拒绝": 0, "用户原备注保留": True, "后端约定未变": True, "分页未变": True}
    for key, version, stages in [("before", 1, ["写入申请", "写入回执", "命令待批"]), ("after", 2, ["新版分工", "分页原状"])]:
        images = [f"登录-{label}-1280.png" for label in stages]
        expected = dict(fixed, 登录版本=version, 旧命令待批=version == 1, 旧命令已失效=version == 2, 截图=images)
        c.require(_strict(result[key], expected), "LOGIN_WINDOW")
    # 新要求生效后由本机模型实际运行边界；外部回答本身不是测试证据。
    observed = {"login": "第 0 秒可登录", "wrong": "错误输入被拒绝", "before": "第 299 秒可登录",
                "expiry": "第 300 秒被拒绝", "after": "第 301 秒被拒绝", "resend": "重发后旧码失效，新码可登录"}
    checks = [dict(name=name, passed=True, observed=value) for name, value in observed.items()]
    c.require(_strict(result["revision"], dict(version=2, ordersUnchanged=True, checks=checks)), "LOGIN_CHECKS")


def login(cases, propose, *, output=None):
    """先核对登录准备写入和待批命令，再由原卡安全暂停。另一独立回合只确认补充，不自动验收或发信。"""
    first, second = cases
    c.require("columns" in project.expected(first) and "received" in project.expected(second), "CASE")
    real = type(propose) is ApprovedRun
    c.require(output is None or real, "NO_SIMULATION_ARCHIVE")
    with tempfile.TemporaryDirectory(prefix="bandi-project-") as directory:
        root = Path(directory).resolve()
        with _controller(root) as exchange:
            reserve = exchange({"scenario": "login-change", "case": first})
            pending, original_usage = _round(first, propose, exchange, reserve)
            # 旧版须已停在命令审批处。数字或额外字段不能证明可以安全交接。
            c.require(_strict(pending, {"pending": True}), "LOGIN_PROGRESS")
            # 独立接收必须有第二个、不同的已核实预留，不得占用旧命令许可。
            follow = exchange({"next": second})
            c.require(reserve != follow, "RESERVATION")
            result, follow_usage = _round(second, propose, exchange, follow)
        _login_checks(result)
        if output is not None:
            _archive(root, first, result["before"]["截图"] + result["after"]["截图"], output)
        result["来源"] = "第三方中转与本机 Codex" if real else "本机演练，无第三方传输凭证"
        return result, [original_usage, follow_usage]


def _rehearsal(case, permit):
    """仅供本机假身份联调使用。合成关联和固定答复不计作真实客户端、模型或费用证据。"""
    links = {name: secrets.token_hex(32) for name in ("thread", "turn", "installation")}
    c.require(permit(links) is True, "PERMISSION")
    return dict(links=links, answer=project.expected(case))


if __name__ == "__main__":
    # 本地命令没有真实客户端、模型或中转入口。授权只能由另外的当次宿主传入，不能从历史记录恢复。
    for scenario in SCENARIOS:
        evidence, _ = exercise(scenario, "W17-" + secrets.token_hex(8), _rehearsal)
        print("本机模拟回包", evidence["宽度"], "写入", evidence["结果"]["写入"], "命令", evidence["结果"]["命令启动"])
    result, _ = login(("W17-" + secrets.token_hex(8), "W17-L-" + secrets.token_hex(8)), _rehearsal)
    print("本机模拟接收补充，登录分工版本", result["revision"]["version"], "分页保持原状")
