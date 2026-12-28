"""用纯内存通知验证 W17 的原生回合归属和终态，不读取程序、配置、会话或网络。"""
import unittest
from copy import deepcopy

from . import codex_probe as c
from .project_codex import CLIENT
from .test_codex_trial_fault import rejection


PROMPT = "虚构表头"
ANSWER = "虚构结果"
OWNER = dict(threadId="thread_local", turnId="turn_local")


def notifications():
    """按新版只读程序的成功回执构造独立消息副本，拆分两条增量以检验顺序与拼接。"""
    user = dict(type="userMessage", id="user_local", clientId=None, startedAtMs=1000, completedAtMs=None,
                content=[dict(type="text", text=PROMPT, text_elements=[])])
    agent = dict(type="agentMessage", id="agent_local", text="", startedAtMs=1002, completedAtMs=None,
                 delivery=None, fileEnvironment=None, memoryCitation=None, moderation=None, phase=None, questions=None)
    # 终态摘要与已完成消息的值一致，但不得共用对象，否则单帧篡改会同时改动两处。
    final = dict(agent, text=ANSWER, completedAtMs=1005)
    turn = dict(clientTurnId=None, completedAt=1, durationMs=5, error=None, id=OWNER["turnId"],
                items=[deepcopy(final)], itemsView="summary", rootTurnId=OWNER["turnId"], startedAt=1, status="completed")
    end = dict(threadId=OWNER["threadId"], turn=turn)
    # 账户和远程控制的状态通知无回合号，不能据此跳过有归属的线程和用量通知。
    events = [
        ("account/rateLimits/updated", {}),
        ("thread/started", dict(thread=dict(id=OWNER["threadId"]))),
        ("thread/status/changed", dict(threadId=OWNER["threadId"])),
        ("turn/started", dict(threadId=OWNER["threadId"], turn=dict(id=OWNER["turnId"]))),
        ("item/started", dict(OWNER, item=user, startedAtMs=1000)),
        ("item/completed", dict(OWNER, item=dict(deepcopy(user), completedAtMs=1001),
                                completedAtMs=1001, contentTokenCount=None)),
        ("item/started", dict(OWNER, item=agent, startedAtMs=1002)),
        ("item/agentMessage/delta", dict(OWNER, itemId=agent["id"], delta=ANSWER[:2])),
        ("thread/tokenUsage/updated", OWNER.copy()),
        ("item/agentMessage/delta", dict(OWNER, itemId=agent["id"], delta=ANSWER[2:])),
        ("item/completed", dict(OWNER, item=final, completedAtMs=1005, contentTokenCount=None)),
        ("remoteControl/status/changed", {}),
        ("turn/completed", end),
    ]
    return end, events


class NativeProjectTests(unittest.TestCase):
    """仅对项目客户端加严校验；P1 已核实的空摘要和独立拒绝路径仍依原规则处理。"""

    def setUp(self):
        """直接核对项目绑定的客户端类型，避免实现存在但真实入口误接回旧版；此处不启动任何程序。"""
        self.client = CLIENT
        self.assertIsInstance(self.client, c.ProjectClient)
        self.assertNotIsInstance(c.QUESTION_CLIENT, c.ProjectClient)

    def reject(self, pair):
        """核实冲突通知只给固定错误码，不携带被拒的内容、线程或题目。"""
        end, events = pair
        with self.assertRaises(ValueError) as caught:
            c._native_result(self.client, end, events, PROMPT, False)
        self.assertRegex(str(caught.exception), r"^[A-Z_]+$")

    def test_split_and_single_delta(self):
        """允许一条或多条非空正文增量，不要求整条助手回答总在单个通知中出现。"""
        end, events = notifications()
        self.assertEqual(c._native_result(self.client, end, events, PROMPT, False), ANSWER)
        events[7][1]["delta"] = ANSWER
        del events[9]
        self.assertEqual(c._native_result(self.client, end, events, PROMPT, False), ANSWER)

    def test_old_protocol_keeps_its_own_summary(self):
        """同一份空摘要对旧问答合法，对 W17 不能替代本次助手完成副本。"""
        end, events = notifications()
        end["turn"]["items"] = []
        self.assertEqual(c._native_result(c.QUESTION_CLIENT, end, events, PROMPT, False), ANSWER)
        self.reject((end, events))

    def test_explicit_refusal_is_only_an_old_probe_result(self):
        """复用旧问答的本机故障夹具，原始拒绝仍可确证，但不能在项目通道冒充已交付的候选。"""
        end, events = rejection()
        self.assertIs(c._native_result(c.QUESTION_CLIENT, end, events, PROMPT, True), c.REJECTED_TURN)
        with self.assertRaisesRegex(ValueError, "^PROJECT_END$"):
            c._native_result(self.client, end, events, PROMPT, True)

    def test_final_message_and_scope(self):
        """即使独立完成帧正确，终态另附动作、另一回合或不一致正文也必须拒绝。"""
        for changes in (dict(rootTurnId="other"), dict(clientTurnId="other"), dict(itemsView="full"),
                        dict(items=[dict(type="commandExecution")]), dict(extra="夹带正文")):
            end, events = notifications()
            end["turn"].update(changes)
            self.reject((end, events))
        # 在终态另外篡改同一消息的副本，不能只比较可见文字。
        for changes in (dict(text="另一个结果"), dict(id="other"), dict(completedAtMs=True)):
            end, events = notifications()
            end["turn"]["items"][0].update(changes)
            self.reject((end, events))

    def test_every_notification_has_one_owner(self):
        """逐项替换线程、回合或消息号，覆盖用户、助手、增量、用量及启动通知。"""
        for index in (2, 3, 4, 5, 6, 7, 8, 9, 10):
            end, events = notifications()
            events[index][1]["threadId"] = "other"
            self.reject((end, events))
        # 线程内还可能有其他回合。单独破坏内层启动号与业务消息中的回合号。
        for index in range(4, 11):
            end, events = notifications()
            events[index][1]["turnId"] = "other"
            self.reject((end, events))
        # 两种启动通知都将关键编号放在内层，外层的线程匹配不能替代它们。
        for index, key in ((1, "thread"), (3, "turn")):
            end, events = notifications()
            events[index][1][key]["id"] = "other"
            self.reject((end, events))

    def test_delta_identity_order_and_content(self):
        """验证丢帧、异号、同号乱序、额外动作或增量正文与最终文本不符均不可交付。"""
        for changes in (dict(itemId="other"), dict(delta="额外内容"), dict(delta=""), dict(tool="未授权")):
            end, events = notifications()
            events[7][1].update(changes)
            self.reject((end, events))
        # 未见开始、额外通知或先完成后补增量都缺少同一回合有序输出的证据。
        for index in (1, 3, 4, 5, 6, 7, 9):
            end, events = notifications()
            del events[index]
            self.reject((end, events))
        # 事件集合相同不代表顺序有效，尤其要识别交错的用户、助手和完成通知。
        for i, j in ((4, 5), (5, 6), (7, 9), (9, 10)):
            end, events = notifications()
            events[i], events[j] = events[j], events[i]
            self.reject((end, events))
        # 旧成功终态只看助手完成项时会漏过未知的动作通知。
        end, events = notifications()
        events.insert(8, ("item/commandExecution/outputDelta", dict(OWNER, delta="意外动作")))
        self.reject((end, events))

    def test_user_and_assistant_items(self):
        """回执必须复现唯一用户题目，所有助手副本一致也不能夹带记忆引用、问题或新动作。"""
        for index in (4, 5):
            end, events = notifications()
            events[index][1]["item"]["content"][0]["text"] = "另一题"
            self.reject((end, events))
        # 同时替换终帧副本，验证加严逻辑覆盖语义和字段，而非仅比较两个字典。
        for changes in (dict(memoryCitation={}), dict(questions=[]), dict(phase="commentary"),
                        dict(extra="未批准"), dict(id="user_local"), dict(completedAtMs=False)):
            end, events = notifications()
            events[10][1]["item"].update(changes)
            end["turn"]["items"][0].update(changes)
            self.reject((end, events))
        # 开始时已有正文意味着本次增量不是唯一来源，不能当成完整的一条新回答。
        end, events = notifications()
        events[6][1]["item"]["text"] = "抢先出现的第二份正文"
        self.reject((end, events))

    def test_incomplete_or_contradictory_messages(self):
        """原本没有回合号的通知也不得指向其他调用，损坏的完成项不能携带原始异常退出。"""
        for index in (0, 1, 2, 3, 11):
            end, events = notifications()
            events[index][1]["turnId"] = "other"
            self.reject((end, events))
        # 通用终态按嵌套结构读取助手条目；结构不完整时仍须给出可归档的固定拒绝码。
        for value in (None, {}, [], "错误结构"):
            end, events = notifications()
            events[10][1]["item"] = value
            self.reject((end, events))

    def test_outer_timestamp_must_match_message(self):
        """本版开始和完成时间在通知和消息中各出现一次。两处冲突或意外附带计数均不能当作同一份回执。"""
        for index, field in ((4, "startedAtMs"), (5, "completedAtMs"), (6, "startedAtMs"),
                             (10, "completedAtMs"), (10, "contentTokenCount")):
            end, events = notifications()
            events[index][1][field] = 999
            self.reject((end, events))
