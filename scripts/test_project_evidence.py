"""W17 脱敏归档离线复验。沿用实窗宿主校验入口，不查询客户端、个人配置或模型，也不签发执行资格。"""
import re
import struct
import unittest
from pathlib import Path

from . import codex_stream, project_acp
from .codex_probe import decode_object, require
from .codex_trial import _strict
from .project_codex import CLIENT
from .project_delivery import _proof
from .project_guest import DIGEST
from .project_trial import SCENARIOS, _confirmed, _login_checks


ROOT = Path(__file__).resolve().parents[1] / "docs/evidence"
BASE = "p3-handoff"
FINAL = "p3-handoff-final"
WIDTHS = [1024, 1280, 1440]


def exact(actual, expected):
    """证据字段和类型必须完全匹配，失败不回显可能含未脱敏内容的原值。"""
    require(_strict(actual, expected), "EVIDENCE")


def read(group, name):
    """仅从下方固定组别读取已核对名称的普通文件，禁止外链、共享硬链接与超长内容。"""
    path = ROOT / group / name
    require(path.resolve() == path and path.is_file() and path.stat().st_nlink == 1, "OWNERSHIP")
    require(0 < path.stat().st_size < 4_000_000, "SIZE")
    return path.read_bytes()


def report(group, name):
    """复用控制器的严格 JSON 入口，任何层级的重复键及额外地址、身份或凭据都不能混入脱敏报告。"""
    raw = read(group, name + ".json")
    require(not re.search(rb"(?i)://|[a-z]:\\|bearer |api[_-]?key|authorization|[a-f0-9]{8}-[a-f0-9]{4}-", raw), "PRIVATE")
    return decode_object(raw)


def pictures(group, window):
    """只在实窗清单已经匹配后打开图片，核对实际 PNG 尺寸和尾块，不能拿其他宽度或半张截图交付。"""
    for name in window["截图"]:
        image = read(group, name)
        require(image[:8] == b"\x89PNG\r\n\x1a\n" and image[12:16] == b"IHDR", "PNG")
        exact(struct.unpack(">II", image[16:24]), [window["宽度"], 900])
        require(image.endswith(b"\0\0\0\0IEND\xaeB`\x82"), "TRUNCATED")


def positive(value):
    """请求字节、耗时只接受正整数，布尔标志和计量缺失都不能折算成有效读数。"""
    require(type(value) is int and value > 0, "METRIC")
    return value


def relay(row, index, usage):
    """将第三方回执还原为批准题号的一个 POST，用量必须满足原协议的总量和明细约束。"""
    exact(row, dict(index=index, status=200, attempts=1, verified=True, requestBytes=positive(row["requestBytes"]),
                    responseBytes=positive(row["responseBytes"]), elapsedMs=positive(row["elapsedMs"])))
    exact(usage, codex_stream._usage(usage))
    positive(usage["input_tokens"])
    positive(usage["output_tokens"])


def acp(row, stage):
    """真实复核与空会话分开核账，思考量包含在输出内。收尾未知或出现工具请求不计为完成。"""
    used = row["实报用量"]
    meter = project_acp._usage(dict(stopReason="end_turn", usage=used), used["totalTokens"])
    exact(row, dict(环节=stage, 毫秒=positive(row["毫秒"]), 实报用量=meter, 全新会话=True, 专用配置命中=True,
                    工具请求=0, 原生模式="plan", 配置与空目录未变=True, 独立作业结束=True))


def approved(window):
    """从脱敏审批报告还原原始三阶段核对参数，单独提取结算，不把开发结束当成已验收。"""
    source = window.copy()
    return dict(settled=source.pop("开发结算"), evidence=source)


class ProjectEvidenceTests(unittest.TestCase):
    """真实归档不参与普通演练发放资格。各组对照同一份业务约束，旧报告不能替换后续失败或文件变化。"""

    def test_decisions_and_revision(self):
        """先逐次核对原五题，拒绝与允许各走独立流程。追加必须保留原写入且不能借用已过期的旧命令。"""
        group = "p3-project"
        for name, count in (("导出联调", 3), ("登录追加联调", 2)):
            data = report(group, name)
            exact([data["客户端"], data["程序摘要"]], [CLIENT.version, CLIENT.digest])
            exact([data[k] for k in ("上限", "本机预检", "独立中转终态数", "唯一原生标识数")], [count]*3 + [6*count])
            # 未触达原生宿主的拒绝动作不能具有副作用，各题请求也不能发生重试或重定向。
            exact(data["宿主拦截"], dict(blocked=["fs/writeFile", "command/exec", "outbound/send", "thread/list", "thread/resume"],
                                        writtenBytes=0, reverseRequestBlocked=True))
            rows = data["传输统计"]
            exact([rows["attempts"], rows["completed"], len(rows["http"]), data["重试"], data["跳转"]], [count]*3 + [0, 0])
            if count == 3:
                self.decisions(group, rows, data["场景"])
            else:
                revision = data["原卡核对"].copy()
                exact(revision.pop("来源"), "第三方中转与本机 Codex")
                _login_checks(revision)
                # 两份用量分别属于原准备与新版接收，不沿用同一次答复。
                for i, key in enumerate(("before", "after")):
                    relay(rows["http"][i], i, data["中转用量"][i])
                    pictures(group, revision[key])

    def decisions(self, group, rows, samples):
        """独立按本次登记顺序校验三条真实提议及两处审批，模板或截图来自其他样本立即拒绝。"""
        for i, (scenario, sample) in enumerate(zip(SCENARIOS, samples, strict=True)):
            relay(rows["http"][i], i, sample["中转用量"])
            exact([sample[k] for k in ("次序", "独立原生回合", "题号与候选匹配", "本机权限重查")], [i+1, True, True, True])
            window = sample["审批窗口"].copy()
            exact(window.pop("来源"), "第三方中转与本机 Codex")
            pictures(group, _confirmed(scenario, approved(window)))

    def test_preflight_and_refused_questions(self):
        """每批两次空会话独立计量，两个失败样本保留原样，HTTP 成功绝不等于已收到可用定稿。"""
        for group in (BASE, BASE+"-verify", BASE+"-check", FINAL):
            data = report(group, "引擎核验")
            exact(data["客户端"], dict(Codex=CLIENT.version, Antigravity="1.6.4"))
            exact(data["程序摘要"], dict(Codex=CLIENT.digest, Antigravity=DIGEST))
            exact([data["单题重试"], data["跟随跳转"]], [0, 0])
            # 同一批只检查预定组别，不把前两次失败后未开展的 1280、1440 和变动样本当作完成。
            exact(data["Codex 预检题数"], 3 if group == BASE else 5)
            exact(data["独立窗口"] if group == BASE else data["组别"], WIDTHS if group == BASE else WIDTHS + ["drift"])
            first, second = data["Antigravity 配置核验"]
            acp(first, "空会话核验1")
            acp(second, "空会话核验2")
            if group not in (BASE, FINAL):
                failed = report(group, "失败说明")
                keys = ("第三方请求", "状态码", "协议校验通过", "计量", "重试", "跳转", "新建任务", "业务复核已取用")
                exact([failed[k] for k in keys], [1, 200, 0, None, 0, 0, 0, 0])

    def test_handoff(self):
        """首组三档和补验三档分别核对真实来源。变动组必须拒绝旧验收并保留旧回执，不得计作第四次验收。"""
        for i, width in enumerate(WIDTHS):
            self.delivery(BASE, "双仓验收-" + str(width), width, i)
            self.delivery(FINAL + "/" + str(width), "实测", width, i+1)
        self.delivery(FINAL + "/变动", "实测", 1440, 4)

    def delivery(self, group, name, width, index):
        """按外部题序和窗口宽度复用真实宿主证明，额外问答只允许在补验 1024 选择之前出现。"""
        drift = group == FINAL + "/变动"
        row = report(group, name)
        exact(row["顺序"], index+1 if group == BASE else index)
        relay(row["第三方回执"], index, row["开发用量"])
        acp(row["复核观测"], "二版独立复核")
        required = {"时间", "顺序", "第三方回执", "开发用量", "审批窗口", "复核观测", "交付窗口"}
        if group == FINAL + "/1024":
            # 选择前必须没有任务与尝试。选择后只生成两步的一项任务，单次覆盖不污染下一份默认值。
            required.update({"问答传输", "问答用量", "收到定稿", "选择后"})
            relay(row["问答传输"], 0, row["问答用量"])
            exact(row["收到定稿"], dict(asked=True, tasks=0, drafts=0, queued=0, attempts=0))
            exact(row["选择后"], dict(selected=1, tasks=1, queued=2, attempts=0, unselectedExcluded=True,
                                   override=True, defaults=True, nextDefault=True))
        require(set(row) == required, "UNEXPECTED_FIELDS")
        # 先核准审批结果和交付版本，之后才能将已校验的固定文件名用于读图。
        proof = dict(approved(row["审批窗口"]), delivered=row["交付窗口"])
        for window in _proof(proof, width, drift=drift):
            pictures(group, window)

    def test_agent_cancellation(self):
        """只有原生主动取消组有终态。断管组无停止证明，用量缺失也不能作为零费用归档。"""
        data = report(BASE, "独立复核中断")
        exact([data["程序摘要"], data["客户端"]], [DIGEST, "Antigravity 1.6.4"])
        exact([data[k] for k in ("重新发送", "历史查询", "恢复执行")], [0, 0, 0])
        first, second = data["组别"]
        # 两项首通知均为会话资料变化，不宣称已经开始模型计算或厂商已经终止计费。
        exact(first, dict(scenario="cancel", status="cancelled", phase="done", firstUpdate="session_info_update",
                          action="cancel_sent", terminal="cancelled", cleanup="verified", usage=None,
                          elapsedMs=positive(first["elapsedMs"])))
        exact(second, dict(scenario="lost", status="unknown", phase="close", firstUpdate="session_info_update",
                           action="pipe_closed", terminal="none", cleanup="unknown", usage=None,
                           elapsedMs=positive(second["elapsedMs"])))

    def test_local_lifecycle(self):
        """重开后读取到 interrupted 不证明强制断管前已经停止，保留主动停止与失联的不同业务判定。"""
        data = report(BASE, "原线程核实")
        exact([data["客户端"], data["程序摘要"]], [CLIENT.version, CLIENT.digest])
        expected = []
        for name, status in (("completed", "正常结束"), ("interrupted", "主动中断"), ("lost", "待核实")):
            live = None if name == "lost" else dict(threadStatus="idle", turnStatus=name)
            new = dict(线程状态="notLoaded", 回合状态="completed" if name == "completed" else "interrupted")
            # 只允许原目录、原线程和原回合，不能凭历史枚举或重发取得另一个成功结果。
            checks = dict(localInput=True, active=True, readOnly=True, memoryUnchanged=True, fullReadDeprecated=True,
                          wrongWorkspaceDenied=True, wrongThreadDenied=True, wrongTurnDenied=True, resent=False)
            expected.append(dict(场景=name, 原回合=live, 重开读取=new, 业务判定=status, 核对=checks))
        exact(data["组别"], expected)
