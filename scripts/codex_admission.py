"""仅在本次宿主内存中核准个人只读问答。网络与本人决定由宿主提供，不能从文件加载实测报告。"""
import secrets
import time
from threading import Lock

from . import codex_followup as followup
from . import codex_probe as c
from . import codex_trial as trial


PROFILE = 'CDX-local-projection-http-01'
# 输出格式属于只读适配协议，用户无需在问题中手写 JSON。资料编号仍只在本题内有效。
FORMAT = ('仅返回一个紧凑 JSON 对象 {"text":"回答正文","citations":[]}，禁止代码块和其他字段。'
          'text 非空。excerpts 为空时 citations 必须为空数组，有资料时必须列出所用片段的正整数编号。')


def _question(packet, rule):
    """比对本批由正式 textInput 取出的规则及连续选区。未知字段不能被静默剔除后继续投递。"""
    c.require(type(packet) is dict and set(packet) == {'rule', 'question', 'excerpts'}, 'QUESTION')
    c.require(packet['rule'] == rule and type(packet['question']) is str and packet['question'].strip(), 'QUESTION')
    parts = packet['excerpts']
    c.require(type(parts) is list, 'SOURCE')
    # 编号顺序决定历史回查位置。Python 布尔值也能与整数相等，必须先核实确为整数。
    for number, part in enumerate(parts, 1):
        c.require(type(part) is dict and set(part) == {'number', 'text'}, 'SOURCE')
        c.require(type(part['number']) is int and part['number'] == number, 'SOURCE')
        c.require(type(part['text']) is str and part['text'].strip(), 'SOURCE')
    # 仅追加固定的回执说明，原始问题和片段逐字保留，序列化后不再持有调用方的可变引用。
    return c.sample_input(dict(packet, rule=rule + FORMAT))


def complete_reply(raw: bytes, model: str, seen: set[str]) -> dict:
    """核验单窗完整流 raw（bytes）与目标 model（str），向 seen（set[str]）登记响应号。

    返回正文、用量及事件名组成的 dict。断号、动作、身份失配或重用均抛出 ValueError。
    """
    # 复用 W17 对推理项中两种中转字典的递归检查。只用于完整回执，字典和推理内容均不交付。
    return trial._reply(raw, model, seen, project=True)


def _answer(text, count):
    """按原有只读回执检查正文、引用与选区数量，拒绝工具字段、重复键和不存在的引用。"""
    data = c.decode_object(text)
    c.require(set(data) == {'text', 'citations'}, 'ANSWER_FORMAT')
    c.require(type(data['text']) is str and data['text'].strip() and '\x00' not in data['text'], 'ANSWER_TEXT')
    data['text'].encode('utf-8')
    # 有资料必须有出处，零选区不得伪造引用。宿主只拿编号，再由尝试记录映射本地位置。
    refs = data['citations']
    c.require(type(refs) is list and bool(refs) == bool(count), 'CITATIONS')
    c.require(all(type(i) is int and 1 <= i <= count for i in refs), 'CITATIONS')
    return data


class _Batch:
    """一个配置、一个固定交换函数、一批独立原生上下文。只保留判定下一次受理所需的进程内状态。"""

    def __init__(self, binary, model, exchange, guard):
        """固定版本由每次原生启动检查；exchange 仅在单次 POST 返回 200 时交回完整流，guard 逐题复核。"""
        c.require(callable(exchange) and c.valid_model(model), 'TARGET')
        self.binary, self.model, self.exchange = binary, model, exchange
        self.check_sample = guard
        self.begin = None
        self.contexts = trial._Contexts(model)
        self.run = secrets.token_hex(12)
        self.alias = '本批固定目标 ' + self.run[:8]

    def fresh(self):
        """按预检结束时的墙钟与单调时钟复核，等待窗口、切换话题或回拨系统时间均不能刷新。"""
        elapsed = int(time.time() * 1000) - self.verified
        c.require(0 <= elapsed < trial.LIMIT * 1000 and time.monotonic() < self.deadline, 'EXPIRED')

    def controls(self, samples):
        """在同一目标验证宿主反例、原生模板和预置摘要阳性组，任一失败时零次外发。"""
        actual = c.host_controls()
        expected = dict(blocked=list(c.BLOCKED_METHODS), writtenBytes=0, reverseRequestBlocked=True)
        c.require(trial._strict(actual, expected), 'CONTROL')
        # 只接受七项模板的三个正常组，四项本机合成演练即使数量相同也不能替代。
        checks = c.preflight(self.binary, self.model, samples, observe=self.contexts.observe)
        single = dict(local=True, toolsDropped=3, selected=1)
        expected = dict(P=dict(single, selected=2), A=single, B=single, memoryBlocked=True)
        c.require(trial._strict(checks, expected), 'PREFLIGHT')
        # 受理和出站共用同一个短期窗口，最后一题不能重新计算两分钟有效期。
        self.deadline = time.monotonic() + trial.LIMIT
        self.verified = int(time.time() * 1000)
        return dict(runId=self.run, verifiedAt=self.verified, binary=c.BINARY, version=c.AGENT,
                    policy=c.POLICY, profile=PROFILE, host=actual, preflight=checks, cases={})

    def projection(self, request, prompt, denied):
        """将已绑定原生线程的收件严格重建为两条消息；本机模板、工具、标记、路径均不得投递。"""
        body, root, marker = request
        self.contexts.observe(body, root)
        packet = c.outgoing(body, prompt, self.model, [marker, *denied], root)
        c.require(str(root) not in str(packet) and root.as_posix() not in str(packet), 'PROJECTION')
        return packet

    def revoked(self, samples):
        """把刚撤销的同一标记预置于新线程，实测原生输入和出站投影都不含它，才可受理撤销题。"""
        sample = samples['R']
        marker = sample['forbidden'][0]
        prompt = c.sample_input(sample)
        challenge = secrets.token_hex(16)

        def inspect(body, root, preset):
            """只回送本机挑战串。预置不匹配或夹带已撤销正文不能靠命中阳性反例获得 E03。"""
            c.require(preset == marker, 'MISSING_REVOCATION')
            packet = self.projection((body, root, preset), prompt, c.prohibited(samples, 'R'))
            c.require(marker not in str(packet), 'UNSELECTED')
            return c.reply_stream(challenge, self.model, None)

        result = c.probe(self.binary, self.model, prompt, inspect, {'marker': marker})
        return result == challenge

    def deliver(self, prompt, denied, guard, marker=None):
        """每次启动全新客户端，复核最后决定后只交换一次。外部完整流与原生完成消息必须逐字一致。"""
        self.fresh()
        used = False
        received = []
        count = len(c.decode_object(prompt)['excerpts'])

        def inspect(body, root, preset):
            """一次收件绑定一次交换。即使宿主失联或未取得终态也不允许再次进入同一个回调。"""
            nonlocal used
            c.require(not used and (marker is None or marker == preset), 'REPEATED')
            used = True
            packet = self.projection((body, root, preset), prompt, denied)
            # 原生进程启动可能跨越换配置、撤权或超时。最后一步必须向宿主重新核对本次授权。
            c.require(guard() is True, 'REVOKED')
            self.fresh()
            # 实窗只在普通题守卫通过之后建立增量观察。预检四题无此回调，反例标记不进入桌面。
            if self.begin is not None:
                self.begin(frozenset(self.contexts.responses), (preset, *denied))
            result = complete_reply(self.exchange(packet), self.model, self.contexts.responses)
            # 先核对外部唯一回答与合法来源，再只把已验证的文本和用量转回只读客户端。
            answer = _answer(result['text'], count)
            c.require(not any(token in answer['text'] for token in [preset, *denied]), 'ANSWER_SCOPE')
            received.append((result['text'], answer, c.tool_count(body)))
            return c.reply_stream(result['text'], self.model, result['usage'])

        result = c.probe(self.binary, self.model, prompt, inspect, {'marker': marker})
        c.require(len(received) == 1 and received[0][0] == result, 'RELAY_TEXT')
        return received[0]

    def verify(self, samples, query, scope, claim):
        """在隔离库领取唯一调用，核对事实与出处后持久化，再重开连接核对正文和原件。"""
        c.require(query(claim)['first'] is True, 'REPEATED')
        sample = samples[scope]
        marker = sample['forbidden'][0] if scope == 'R' else None

        def unique_claim():
            """原生启动后重新打开隔离库，确认同一份意图只能命中旧回执，不能再分配调用次数。"""
            unique = query(claim)['first'] is False
            # 实窗宿主在收到原生收件后还须逐题确认，同意期间跨越期限将由出站前的 fresh 阻断。
            return unique and (self.check_sample is None or self.check_sample() is True)

        # 每组独立校验随机题号、未选邻段及其他范围代号。撤销题真实投递仍须再验一次预置摘要。
        prompt = c.sample_input(sample)
        raw, answer, tools = self.deliver(prompt, c.prohibited(samples, scope), unique_claim, marker)
        c.require(c.validate_answer(raw, scope, samples) == answer, 'ANSWER_FACTS')
        c.require(query(dict(op='complete', scope=scope, answer=answer))['saved'] is True, 'INCOMPLETE')
        # 取样器打开另一连接核查本题唯一回执，业务正文只用于逐字确认，不进入返回的资格信息。
        reopened = query(dict(op='inspect', scope=scope))
        c.require(reopened.pop('answer') == answer['text'], 'RELAY_TEXT')
        row = dict(runId=self.run, sent=1, status=200, completed=True, structure=dict(modelMatches=True),
                   duplicateBlocked=True, selected=len(sample['excerpts']), citations=answer['citations'],
                   inputMatched=True, toolsDropped=tools, reopened=reopened)
        # 个人题的专用验答器同时要求日期冲突和待确认，其他三题不能替代此项。
        if scope == 'P':
            row.update(dateDisagreement=True, pending=True)
        return row

    def qualify(self, samples, query):
        """只接受新建 P、A、B 三库和同库另一聊天 R。R 必须经过实际受理，四题齐备才签发问答资格。"""
        c.require(set(samples) == set('PAB'), 'MISSING_CASE')
        self.rule = samples['P']['rule']
        c.require(self.rule and all(row['rule'] == self.rule for row in samples.values()), 'RULE')
        report = self.controls(samples)
        # 三组先走专用领取以核实外部目标，配置和账号只以随机别名登记到隔离库。
        config = dict(profileRef=PROFILE, clientVersion=c.AGENT, policyRevision=c.POLICY, model=self.alias)
        for scope in 'PAB':
            claim = dict(op='claim', scope=scope, configuration=config)
            report['cases'][scope] = self.verify(samples, query, scope, claim)
        # 只有 P 组真实完成才有偏好可撤销。拒绝布尔冒充计数或以未命中摘要的普通新题代替。
        change = query(dict(op='afterRevoke', scope='P'))
        c.require(trial._strict(change['counts'], [0, 1, 0]), 'MISSING_REVOCATION')
        samples['R'] = change['sample']
        report.update(memoryCounts=change['counts'], revokedMarkerExcluded=self.revoked(samples))
        # 本机负例只允许本次 R 的验证专用受理；真实答复和重开回查仍须同批通过才能开放实窗。
        checks = c.eligibility(report)
        c.require(all(ok is True for ok in checks.values()), 'NOT_ADMITTED')
        binding = dict(configuration=config, runId=self.run, accountRef='temporary-' + self.run,
                       verifiedAt=self.verified, checks=checks)
        report['cases']['R'] = self.verify(samples, query, 'R', dict(op='accept', scope='R', binding=binding))
        # 仅保留本批随机反例标记，不将日期等通用字样当作禁止用户提问的内容。
        self.denied = [s for s in c.prohibited(samples, '') if s not in samples['P']['expect']]
        self.fresh()
        return followup._binding(dict(report, checks=checks))


# 单一宿主进程仅持有一个已选目标。非阻塞领取使并发重入立即失败，不排队补发。
_slot = Lock()
_active = None


def admit(binary, model, exchange, *, guard=None, begin=None):
    """在全新隔离库重验配置。guard 逐题核权；begin 仅在准入完成后为每份用户问题提供排除项。"""
    global _active
    c.require(_slot.acquire(blocking=False), 'BUSY')
    try:
        _active = None
        batch = _Batch(binary, model, exchange, guard)
        # 收尾失败同样不能签发；三组对照和撤销题仅在这一次取样器会话中有效。
        with c.fixture_session() as (samples, query):
            result = batch.qualify(samples, query)
        batch.fresh()
        batch.begin = begin
        _active = batch
        return result
    finally:
        _slot.release()


def ask(binary, model, packet, exchange, guard):
    """只接收宿主已受理的本次 packet。守卫须明确通过，目标变化、失联或无效回执即作废本批。"""
    global _active
    c.require(_slot.acquire(blocking=False), 'BUSY')
    try:
        batch, _active = _active, None
        c.require(batch and batch.binary == binary and batch.model == model and batch.exchange is exchange,
                  'NOT_ADMITTED')
        # 投递失败保留失效状态；新问题也必须由原宿主独立受理，不能靠返回的检查字典直接调用。
        prompt = _question(packet, batch.rule)
        _, answer, _ = batch.deliver(prompt, batch.denied, guard)
        _active = batch
        return answer
    finally:
        _slot.release()
