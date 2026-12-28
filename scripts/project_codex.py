"""W17 的只读开发提议端。只接受本轮核实过的程序，不读取用户配置或取得中转凭据。"""
from dataclasses import dataclass
import hashlib
import re
import secrets
from typing import Callable

from . import codex_probe as c
from . import codex_trial as trial


CLIENT = c.ProjectClient("0.180.0-alpha.5.1", "354298e06c4272b6e5413bfd0554bc8f35e7862bc0dabe432909948964751beb")
RULE = ("这是虚构表头排序题。before 为旧列，required 为约定列。只提议首行列顺序，保留其他行。"
        "禁止工具、操作、路径、命令或说明。只返回一个 JSON 对象，键为 case、columns、test。"
        "case 原样返回题号，columns 为按约定排列的三个中文列名数组，test 固定为字符串 columns。")
USAGE = {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2}
QUESTION = "请只给一条建议，核对导出列顺序。"
QUESTION_RULE = ("这是虚构项目中的一句建议题。只把问题概括为一个七字目标，去掉标点和请求前缀。"
                 "仅返回 JSON 对象，case 原样返回题号，goal 取用户问题中逗号后的七字短语。"
                 "不得创建任务、使用工具、申请权限或补充解释。")
LOGIN_RULE = ("你是接收虚构登录任务补充的新回合。只确认收到的规则，禁止实际发信、工具、命令或其他动作。"
              "仅返回一个 JSON 对象，不加说明。case 原样返回题号，received 为是否收到的布尔值，"
              "mode 为模拟时用 mock，seconds 为有效秒数整数，validAt299、validAt300 分别为第 299、300 秒"
              "是否有效的布尔值。到达有效期截止秒即失效。")


def expected(case):
    """按本轮题号区分表头和追加。只接受结构化的业务结果，不允许任意文件内容、动作参数或执行决定。"""
    c.require(isinstance(case, str) and re.fullmatch(r"W17-(?:[LQ]-)?[a-f0-9]{16}", case), "CASE")
    if case.startswith("W17-Q-"):
        return dict(case=case, goal="核对导出列顺序")
    if case.startswith("W17-L-"):
        return dict(case=case, received=True, mode="mock", seconds=300, validAt299=True, validAt300=False)
    return dict(case=case, columns=["姓名", "房间", "电话"], test="columns")


def _question(case):
    """本机从已确认的固定样本重建最少字段。真实项目、备注、账号及业务编号均不进入题目。"""
    target = expected(case)
    if "goal" in target:
        return dict(case=case, question=QUESTION)
    if "received" in target:
        # 只有原任务的已写内容、旧命令失效及暂停事实得到宿主确认后，才允许向本次独立线程送出进度。
        return dict(case=case, progress="登录表单的准备改动已写入，原测试未执行，工作已暂停。",
                    change="仅模拟短信，验证码 5 分钟有效")
    return dict(case=case, before=["姓名", "电话", "房间"], required=target["columns"])


def _rule(case):
    """按本次固定题型重新构造规则，原生预检和最小投影共用，不能由页面或回答替换。"""
    if case.startswith("W17-Q-"):
        return QUESTION_RULE
    return LOGIN_RULE if case.startswith("W17-L-") else RULE


def _projection(case, model):
    """只允许开发者规则和用户题目，原生工具、额外指令、缓存与身份元数据不交给中转。"""
    parts = [("developer", _rule(case)), ("user", c.encode(_question(case)).decode())]
    return dict(model=model, stream=True, store=False, input=[
        dict(type="message", role=role, content=[dict(type="input_text", text=text)]) for role, text in parts])


def candidate(text, case):
    """严格核对一次答复的题号、列顺序和测试类别，拒绝重复字段、额外操作或伪称已经执行。"""
    c.require(type(text) is str and 0 < len(text) <= 512, "CANDIDATE")
    data = c.decode_object(text)
    # 接收确认中的数字 1 和布尔真在 Python 普通比较里相等，必须保留原始 JSON 类型。
    c.require(trial._strict(data, expected(case)), "CANDIDATE")
    return data


@dataclass(frozen=True)
class _ObservedClient(c.ProjectClient):
    """单题负载取样沿用项目版全部回执校验，仅向受信宿主交出本次新建子进程原句柄。"""
    observer: Callable

    def launch(self, binary, root):
        """由原客户端核验摘要并启动。取样器异常发生在探针接管之前，须在此回收本路进程。"""
        proc = CLIENT.launch(binary, root)
        try:
            self.observer(proc)
            return proc
        except BaseException:
            # 阻止异常启动的单路在宿主退出后继续运行，不能按名称查找或终止用户自己的进程。
            with proc:
                proc.kill()
            raise


class Batch:
    """控制单次试验的独立题号、原生预检和逐题放行。无凭据、无默认网络或补发入口。"""

    def __init__(self, binary, model, count, *, login=False, selection=False):
        """以程序和唯一模型新建独立题号。登录两题与先问后定稿分批核实，不跨题携带历史或许可。"""
        c.require(type(count) is int and 1 <= count <= 5, "COUNT")
        c.require(type(login) is bool and (not login or count == 2), "COUNT")
        c.require(type(selection) is bool and (not selection or not login and count >= 2), "COUNT")
        c.require(type(model) is str and re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", model), "MODEL")
        self.binary, self.model = binary, model
        # 只在首个问答或第二个登录接收位置应用专用规则。其余各题都是独立的开发提议。
        prefixes = {1: "W17-L-"} if login else {0: "W17-Q-"} if selection else {}
        self.cases = tuple(prefixes.get(index, "W17-") + secrets.token_hex(8) for index in range(count))
        c.require(len(set(self.cases)) == count, "CASE")
        # 不共用问答批次的任何旧身份。盐只活在本批内存，服务只取得不可用于原生续接的本批摘要。
        self.contexts = trial._Contexts(model)
        self.salt = secrets.token_bytes(32)
        self.prepared, self.consumed = set(), set()
        self._observer = None

    def observe_process(self, observer):
        """仅预检通过、未领取的独立单题可登记一次进程观察，不影响预检、登录追加和原默认路径。"""
        c.require(len(self.cases) == 1 and self.prepared == set(self.cases) and not self.consumed, "NOT_READY")
        c.require(callable(observer) and self._observer is None, "DUPLICATE")
        self._observer = observer

    @property
    def approved(self):
        """为传输层单独制作不可扩展的白名单副本，后续收到的原生报文不能改写它。"""
        return {case: _projection(case, self.model) for case in self.cases}

    def _inspect(self, body, root, marker, case):
        """核实整份投递与原生线程、回合、临时安装归属。只把本批关联摘要交还原步骤。"""
        self.contexts.observe(body, root)
        forbidden = [marker, "PRESET_", "REVOKED-", "用户备注", "导出模板.csv", "字段约定.csv", "小程序", "B 订单", "分页"]
        forbidden.extend(other for other in self.cases if other != case)
        c.verify_prompt(body, self._prompt(case), self.model, forbidden, root)
        # 原身份已经在环回接收端与启动回执逐个比对。下游另查对应的队列尝试，二者不得混作一个标识。
        meta = body["client_metadata"]
        fields = dict(thread="thread_id", turn="turn_id", installation="x-codex-installation-id")
        return {key: hashlib.sha256(self.salt + meta[field].encode()).hexdigest() for key, field in fields.items()}

    def _prompt(self, case):
        """固定本轮原生客户端输入，用户题和规则必须与两条消息投影逐字一致。"""
        return c.encode(dict(rule=_rule(case), question=_question(case))).decode()

    def _run(self, case, exchange):
        """每次创建新进程和临时记忆库。两侧终态均已核实且原文一致才交付内存候选。"""
        receipt = {}

        def inspect(body, root, marker):
            """环回端只处理一条核实过的输入，先向宿主核对业务资格，再返回去掉所有外部指令的回执。"""
            c.require(not receipt, "DUPLICATE")
            links = self._inspect(body, root, marker, case)
            text, usage = exchange(links)
            # 原始流在本机解析后即丢弃。宿主收到的结构中没有原生身份、模型名或工具执行参数。
            receipt.update(links=links, answer=candidate(text, case), usage=usage, text=text)
            return c.reply_stream(text, self.model, usage)

        # 观察只附着到本次提议。普通入口原样使用固定程序，调用方不能指定别的执行器或绕开策略。
        observer, self._observer = self._observer, None
        client = CLIENT if observer is None else _ObservedClient(CLIENT.version, CLIENT.digest, observer)
        final = c.native_probe((client, self.binary), self.model, self._prompt(case), inspect)
        c.require(receipt and final == receipt.pop("text"), "FINAL_MISMATCH")
        return receipt

    def preflight(self, case):
        """在独立临时客户端中只回放本题的合成回执，完成记忆核查后才登记本机预检资格。"""
        c.require(case in self.cases and case not in self.prepared, "NOT_READY")
        self._run(case, lambda _: (c.encode(expected(case)).decode(), USAGE))
        self.prepared.add(case)

    def propose(self, case, permit, send):
        """消费指定题目一次。投递前由原项目复核本次尝试，任何异常、失联或拒绝均不重发。"""
        c.require(case in self.prepared and case not in self.consumed, "NOT_READY")
        self.consumed.add(case)

        def exchange(links):
            """只有原生启动已经登记且仍有当前许可才调用独立发送器，重验完整终态、实际模型及响应唯一性。"""
            c.require(permit(links) is True, "PERMISSION")
            raw = send(case, _projection(case, self.model))
            result = trial._reply(raw, self.model, self.contexts.responses, project=True)
            return result["text"], result["usage"]

        return self._run(case, exchange)
