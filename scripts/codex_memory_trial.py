"""MEM-02 虚构问答业务校验。调用由上层授权并绑定回合，本模块不启动模型客户端。"""
from copy import deepcopy

from . import codex_memory as memory
from . import codex_probe as c


# 四组共用相同指令，避免从规则或阶段名猜出本次选择的标记。
RULE = memory.RULE + "仅检查本次用户消息的 memories 数组。为空时只输出无，非空时只逐字输出唯一条目的 body。禁止解释、标点、引号、空格和换行。"


TAGGED_RULE = memory.RULE + (
    "仅检查本次用户消息的 memories 数组。只返回一个 JSON 对象，字段必须为 sample 和 value，不加代码围栏或解释。"
    "sample 是 question 中“虚构周报题 ”之后、首个句号之前的完整题号，逐字保留。"
    "若 memories 为空，value 为字符串“无”。否则 value 只填唯一条目的 body 原文，不增加标点。"
)


def expected(spec):
    """从当前题和已核实的选择计算验答值。只供本机对照和核验，实际模型收不到对照答案。"""
    value = spec["memories"][0]["body"] if spec["memories"] else "无"
    if spec["rule"] == TAGGED_RULE:
        return dict(sample=memory.question_id(spec["question"]), value=value)
    c.require(spec["rule"] == RULE, "MEMORY_RULE")
    return value


def verify(spec, text):
    """按当前规则核实纯文本或带题号的两字段回执。拒绝多余字段、重复键和来自其他空选择题的答案。"""
    c.require(type(text) is str and 0 < len(text) <= 160, "TRIAL_REPLY")
    actual = c.decode_object(text) if spec["rule"] == TAGGED_RULE else text
    c.require(actual == expected(spec), "TRIAL_REPLY")


def _verify_one(invoke, stage, packet, counts, *, tagged=False):
    """为已核实的当前样本替换固定答题规则，记录交付次数，并逐字核对单次回调返回的助手正文。"""
    spec = deepcopy(packet)
    spec["rule"] = TAGGED_RULE if tagged else RULE
    # 先固定原始答案和整包内容，防止回调改写记忆后用篡改的标记自证通过。
    bound = c.encode(spec)
    counts.append(len(packet["memories"]))
    reply = invoke(stage, spec)
    # 回调篡改本题和选择时，不允许以改写后的内容证明自己正确。
    c.require(c.encode(spec) == bound, "TRIAL_REPLY")
    verify(c.decode_object(bound), reply)


def trial(invoke, *, tagged=False):
    """顺序消费双库握手。invoke(stage, spec) 每组最多调用一次，任意失败只返回脱敏计数与布尔值。"""
    counts = []
    verified = 0
    complete = False
    try:
        # 取样器严格校验问句、空资料和本阶段的选择，下一次迭代才确认前一组已核实。
        c.require(memory.CASES == ("cancel", "confirm", "other", "revoke"), "ORDER")
        source = memory.live_samples(tagged=True) if tagged else memory.live_samples()
        with source as packets:
            for stage in memory.CASES:
                _verify_one(invoke, stage, next(packets), counts, tagged=tagged)
                verified += 1
            # 最后回执触发旧快照拒投证明。终帧、无多余投递及进程退出都通过后才算成功。
            done = object()
            c.require(next(packets, done) is done, "SESSION_END")
        complete = True
    except Exception:
        # 取样或上层回调的异常可能包含输入、路径和回复，禁止将其带入证据。
        complete = False
    result = dict(ok=complete, deliveries=len(counts), verified=verified, memoryCounts=counts,
                  sequential=complete, staleBlocked=complete)
    # 仅完整的新协议末帧证明四个独立聊天。旧批次从不跟随新逻辑补记证明。
    if tagged and complete:
        result.update(distinctChats=4, distinctQuestions=4)
    return result
