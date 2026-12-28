"""W17 独立复核授权的内存联测。复用已核对的协议事件和虚构收件，不创建进程、目录或网络连接。"""
from contextlib import contextmanager
from copy import deepcopy
from io import BytesIO
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch

from . import project_agy_host as gate
from . import project_agy_pipe, project_guest
from .codex_probe import decode_object, encode
from .project_acp import Conversation, SessionRefused
from .project_agy_input import project
from .test_project_acp import LocalPipe, sequence
from .test_project_agy import packet


class Exchange(LocalPipe):
    """用原 1.6.4 协议夹具响应单次会话。按本例指定的失效点替换虚构数据，不读取原生客户端。"""

    def __init__(self, run, guest, current):
        """按轮次分配不同会话和挑战号，给故障场景单独注入旧会话、模型变化或错误的终态。"""
        rows = sequence()
        self.run, self.guest, self.current = run, guest, current
        self.output = rows[-3]['params']['update']['content']
        opened = rows[1]['result']
        session = 'guest-' + str(1 if run.fault == '旧会话' else run.count)
        # 只改变实际模型选择。模式与推理档仍一致，不能因这些部分相符就继续发送正文。
        if run.fault == '换模型':
            opened['models'] = dict(currentModelId='other', availableModels=[dict(modelId='other')])
        opened['sessionId'] = session
        for row in rows:
            if 'params' in row:
                row['params']['sessionId'] = session
        super().__init__(rows)

    def send(self, number, method, params):
        """每次客户端收件都要求新鲜核权。仅按实际收到的题号及本轮专用挑战生成两项意见。"""
        self.current()
        super().send(number, method, params)
        if method != 'session/prompt':
            return
        text = params['prompt'][0]['text']
        self.run.prompts.append(text)
        # 两个准入题只回配置号。业务题不从宿主对象借答案，先从真实出站文本提取题号。
        if text in gate.CHALLENGES:
            self.output['text'] = '过期挑战' if self.run.fault == '错误配置' else self.guest.code
            return
        actual = decode_object(text)
        answer = dict(nonce=actual['nonce'], code=self.guest.code, columns=True, empty=True)
        # 用单个错误构造相互独立的反例，排除误将数字、外来结论或额外批准认作独立意见。
        faults = {'错误配置': dict(code='过期挑战'), '错题': dict(nonce='旧题'), '数字': dict(columns=1),
                  '夹带批准': dict(approved=True), '否定': dict(empty=False)}
        answer.update(faults.get(self.run.fault, {}))
        self.output['text'] = encode(answer).decode()

    def receive(self):
        """与原管道一样逐帧核权，断管场景只丢终态，不能把已经接到的完整正文当成成功。"""
        self.current()
        row = super().receive()
        if self.run.fault == '断管' and row.get('id') == 4:
            raise BrokenPipeError
        return row


class Batch:
    """每项测试独占一份内存传输，记下开始、投递和清理次数以区别拒绝、重复与真实消耗。"""

    def __init__(self):
        """仅保存虚构状态。时钟由测试前移，不依赖系统时间或实际等待。"""
        self.count = self.closed = 0
        self.now, self.fault, self.prompts = 100, '', []

    @contextmanager
    def launch(self, binary, current, deadline):
        """替换整个进程入口，按实际交互顺序在开始前、发收时及清理后检查许可，始终使用内存协议端。"""
        current()
        if binary != '虚构程序' or not self.now < deadline:
            raise AssertionError('调用未绑定本次程序或已经超期')
        self.count += 1
        try:
            # 预检启动可以在连接成功前失联。此时仍然不能用同一许可再启动两次。
            if self.fault == '启动失败':
                raise BrokenPipeError
            guest = SimpleNamespace(code='A-' + str(1 if self.fault == '复用配置' else self.count).zfill(24))
            peer = Conversation(Exchange(self, guest, current), '虚构空工作区')
            current()
            yield guest, peer
        finally:
            self.closed += 1
        # 模拟关闭失败和最后一次核权。两者都在取得终态之后，但不得提前登记成功。
        if self.fault == '未清理':
            raise RuntimeError('虚构进程未结束')
        current()


class GateTests(unittest.TestCase):
    """只从宿主准入入口驱动两次探针和本版收件。任何路径都不能触发实际程序验证或启动。"""

    def setUp(self):
        """在创建 Reviewer 前替换文件检查、时钟和进程入口，测试结束后由 unittest 恢复原对象。"""
        self.runbook = Batch()
        self.verify = self.enterContext(patch.object(gate, 'verify_binary'))
        self.enterContext(patch.object(gate, 'launch', self.runbook.launch))
        self.enterContext(patch.object(gate, 'monotonic', lambda: self.runbook.now))

    def ready(self):
        """仅通过两次原生协议形状的挑战取得本例可用实例，不直接改写准入标志或报告。"""
        reviewer = gate.Reviewer('虚构程序', authorized=True)
        reviewer.preflight()
        self.assertTrue(reviewer.eligible())
        self.assertEqual(self.runbook.prompts, list(gate.CHALLENGES))
        return reviewer

    @contextmanager
    def rejected(self, *, extra=b'', exit_code=0):
        """保留真实握手、闭管及收尾核权，只用内存字节替换本次客户端；不接触程序、用户目录或网络。"""
        refusal = dict(jsonrpc='2.0', id=2, error=dict(code=-32000, message='Authentication required'))
        frames = b''.join(encode(frame) + b'\n' for frame in (sequence()[0], refusal))
        process = Mock(stdout=BytesIO(frames + extra), returncode=exit_code)
        process.stdin.write.side_effect = len
        process.poll.return_value = exit_code
        # 作业组明确报告已无存活进程，不能依赖通用模拟对象的默认真值。
        job = MagicMock()
        job.return_value.__enter__.return_value.idle.return_value = True
        # 复用原宿主退出顺序，禁止创建目录或进程。管道时钟与上层预检同源，避免测试依赖本机运行时长。
        with (patch.object(gate, 'launch', project_guest.launch),
              patch.multiple(project_guest, Job=job, TemporaryDirectory=MagicMock(), Path=Mock(), Guest=Mock(),
                             _prepare=Mock(), _spawn=Mock(return_value=process), monotonic=lambda: self.runbook.now),
              patch.object(project_agy_pipe, 'monotonic', lambda: self.runbook.now)):
            yield process
        # 只允许初始化、建会话两条原始请求。不得补发业务题、申请登录或改用新会话。
        methods = [decode_object(call.args[0])['method'] for call in process.stdin.write.call_args_list]
        self.assertEqual(methods, ['initialize', 'session/new'])
        process.stdin.close.assert_called_once()

    def test_verified_session_refusal(self):
        """只有原号明确未认证、无业务投递、正常退出且关闭后许可有效，才能向原尝试交回未启动凭据。"""
        reviewer, case = self.ready(), packet()
        with self.rejected() as process:
            result = reviewer.review(case, lambda _: True)
            process.wait.assert_called_once()
        self.assertEqual(result, dict(attemptId=case['attemptId'], status='authentication_required'))
        # 本批失效，已核过的两次探针没有新增用量、复核意见或可复用资格。
        self.assertFalse(reviewer.eligible())
        self.assertEqual(len(reviewer.reports), 2)
        with self.assertRaises(ValueError):
            reviewer.review(case, lambda _: True)

    def test_session_refusal_without_cleanup_or_authorization(self):
        """尾帧、非零退出或关管后撤权令未启动依据不足。不得用之前的未认证帧释放未知占用。"""
        for fault in ('尾帧', '异常退出', '撤权', '超时'):
            self.runbook.prompts.clear()
            reviewer = self.ready()
            tail = b'{}\n' if fault == '尾帧' else b''
            with self.subTest(fault=fault), self.rejected(extra=tail, exit_code=int(fault == '异常退出')) as process:
                def permit(_):
                    """模拟闭管后撤权或核权跨过本次 85 秒期限，前面的每次许可均保持正常。"""
                    if process.wait.called and fault == '超时':
                        self.runbook.now += 85
                    return not (fault == '撤权' and process.wait.called)

                with self.assertRaises(ValueError):
                    reviewer.review(packet(), permit)
                self.assertFalse(reviewer.eligible())
                self.assertEqual(len(reviewer.reports), 2)

    def test_refusal_from_another_pipe(self):
        """核权期间若转抛了其他连接的拒绝，不能把它解释成这个工作区的建会话回执。"""
        pipe = LocalPipe([])
        pipe.receive = Mock(side_effect=[sequence()[0], SessionRefused(object())])
        with self.assertRaisesRegex(ValueError, '^SESSION$'):
            project_guest._open(pipe, SimpleNamespace(work='本例空目录'))

    def test_preflight_refusal_cannot_reach_task(self):
        """预检未认证只关闭本批资格。没有业务尝试号，不能生成复核回执或再次探测。"""
        reviewer = gate.Reviewer('虚构程序', authorized=True)
        with self.rejected(), self.assertRaisesRegex(ValueError, '^IDENTITY$'):
            reviewer.preflight()
        self.assertFalse(reviewer.eligible())
        self.assertEqual(reviewer.reports, [])
        with self.assertRaisesRegex(ValueError, '^SPENT$'):
            reviewer.preflight()

    def test_grant_before_binary(self):
        """缺许可、数字和字符串都不能触碰程序。仅构造实例也不能直接发送二版。"""
        for flag in (False, None, 1, 'true'):
            with self.assertRaises(ValueError):
                gate.Reviewer('虚构程序', authorized=flag)
        self.verify.assert_not_called()
        reviewer = gate.Reviewer('虚构程序', authorized=True)
        with self.assertRaises(ValueError):
            reviewer.review(packet(), lambda _: True)
        self.assertEqual(self.runbook.count, 0)

    def test_preflight_no_repeat_after_early_failure(self):
        """首个会话未建成时尚无模型摘要，这种异常仍须消费本次预检资格，禁止用原实例补发。"""
        reviewer = gate.Reviewer('虚构程序', authorized=True)
        self.runbook.fault = '启动失败'
        with self.assertRaises(BrokenPipeError):
            reviewer.preflight()
        self.runbook.fault = ''
        with self.assertRaises(ValueError):
            reviewer.preflight()
        self.assertEqual((self.runbook.count, self.runbook.closed, reviewer.reports), (1, 1, []))
        self.assertFalse(reviewer.eligible())

    def test_preflight_needs_two_independent_sessions(self):
        """两轮探针独立核对会话、配置及关闭。第二轮复用任何身份都不能产生准入资格。"""
        for fault in ('旧会话', '复用配置', '错误配置', '断管', '未清理'):
            with self.subTest(fault=fault):
                reviewer = gate.Reviewer('虚构程序', authorized=True)
                self.runbook.fault = fault
                self.runbook.count = self.runbook.closed = 0
                with self.assertRaises((ValueError, BrokenPipeError, RuntimeError)):
                    reviewer.preflight()
                self.assertFalse(reviewer.eligible())
                self.assertEqual(self.runbook.count, self.runbook.closed)
                self.assertLess(len(reviewer.reports), 2)

    def test_positive_minimal_projection_and_replay(self):
        """先核对实际出站投影、收件摘要和脱敏报告，再分别重用原尝试和原版本，均不能追加会话。"""
        reviewer, original = self.ready(), packet()
        frozen = deepcopy(original)

        def permit(value):
            """依原宿主收件决定；故意修改收到的副本，验证不会污染下一次核对或原始投递。"""
            self.assertEqual(value, frozen)
            value['input'].clear()
            return True

        result = reviewer.review(original, permit)
        self.assertEqual(original, frozen)
        self.assertEqual(set(result), {'attemptId', 'status', 'links', 'columns', 'empty'})
        self.assertEqual(result['attemptId'], original['attemptId'])
        self.assertEqual((result['status'], result['columns'], result['empty']), ('candidate', True, True))
        # 核对真实发送内容，不允许把项目、审批、路径或会话编号投递给独立复核人。
        text = decode_object(self.runbook.prompts[-1])
        text.pop('question')
        nonce = text.pop('nonce')
        self.assertEqual(text, project(frozen))
        self.assertEqual(set(result['links']), {'session', 'installation', 'turn'})
        self.assertEqual(len(set(result['links'].values())), 3)
        for digest in result['links'].values():
            self.assertRegex(digest, r'^[a-f0-9]{64}$')
        # 业务题号、配置挑战和本机项目身份都不属于验收报告。已经结束的三笔分别保留对应实报用量。
        self.assertEqual([row['实报用量']['totalTokens'] for row in reviewer.reports], [15, 15, 15])
        report = encode(reviewer.reports).decode()
        for secret in (nonce, original['attemptId'], original['input']['scopeId'], 'guest-', 'A-000', '示例号码'):
            self.assertNotIn(secret, report)
        other = deepcopy(original)
        other['input']['sourceStamp'] = other['input']['testStamp'] = 'b' * 64
        # 分别尝试同号异版、异号同版和重新预检。两种业务重放均不得触发第三次之外的任何投递。
        for repeat in (other, packet()):
            with self.assertRaises(ValueError):
                reviewer.review(repeat, permit)
        with self.assertRaises(ValueError):
            reviewer.preflight()
        self.assertEqual((self.runbook.count, self.runbook.closed), (3, 3))

    def test_expired_and_wrong_edition(self):
        """非二版和超时都不能到达业务对端，已经完成的两条探针不等于当前仍有资格。"""
        reviewer, case = self.ready(), packet()
        case['input']['version'] = 1
        with self.assertRaises(ValueError):
            reviewer.review(case, lambda _: True)
        self.runbook.now += 900
        self.assertFalse(reviewer.eligible())
        with self.assertRaises(ValueError):
            reviewer.review(packet(), lambda _: True)
        self.assertEqual(self.runbook.count, 2)

    def test_bad_review_attempt_rejected_before_permit(self):
        """最外层复核尝试须与内层测试尝试分别核对，畸形编号不得查询许可、占用有效版次或进入业务会话。"""
        reviewer, case, permit = self.ready(), packet(), Mock(return_value=True)
        for invalid in (None, True, 1, [], '虚构路径', case['input']['test']['attemptId']):
            with self.subTest(value=invalid), self.assertRaisesRegex(ValueError, 'ATTEMPT'):
                reviewer.review({**case, 'attemptId': invalid}, permit)
        # 同一有效版本仍可投递一次。由业务入口重走核权，避免只验证未发送而漏检已消费的版次。
        permit.assert_not_called()
        self.assertEqual(self.runbook.count, 2)
        self.assertEqual(reviewer.review(case, permit)['status'], 'candidate')

    def test_permission_must_be_literal_true(self):
        """在任何业务进程开始前拒绝伪真值。拒绝后不能以稍后恢复授权为由补发同一份收件。"""
        reviewer, case = self.ready(), packet()
        with self.assertRaises(ValueError):
            reviewer.review(case, lambda _: 1)
        self.assertFalse(reviewer.eligible())
        with self.assertRaises(ValueError):
            reviewer.review(case, lambda _: True)
        self.assertEqual(self.runbook.count, 2)

    def test_late_revocation(self):
        """在最后一次清理之后撤回原任职，也须丢弃已经完整收到的双肯定意见，不生成第三条通过报告。"""
        reviewer = self.ready()
        with self.assertRaises(ValueError):
            reviewer.review(packet(), lambda _: self.runbook.closed < 3)
        self.assertEqual((self.runbook.count, self.runbook.closed, len(reviewer.reports)), (3, 3, 2))
        self.assertFalse(reviewer.eligible())

    def test_lease_expires_during_last_permit(self):
        """许可查询本身也可能跨过到期点。最后一次核权请求发出时有效，收到真值时超时仍须拒收。"""
        reviewer = self.ready()
        self.runbook.now += 899

        def delayed(_):
            """只延后最终收尾时的许可响应一秒，不移动先前请求的时间。"""
            if self.runbook.closed == 3:
                self.runbook.now += 1
            return True

        with self.assertRaises(ValueError):
            reviewer.review(packet(), delayed)
        self.assertFalse(reviewer.eligible())
        self.assertEqual((self.runbook.count, self.runbook.closed, len(reviewer.reports)), (3, 3, 2))

    def test_overlap_cannot_open_another_review(self):
        """在第一笔询问许可时嵌入另一份有效收件，验证不同尝试和不同版本也不能同时冒领本批资格。"""
        reviewer, other = self.ready(), packet()
        other['input']['sourceStamp'] = other['input']['testStamp'] = 'c' * 64
        seen = []

        def permit(_):
            """只在第一次核权时插入另一份交接，不借线程调度顺序掩盖重入问题。"""
            if not seen:
                seen.append(True)
                with self.assertRaises(ValueError):
                    reviewer.review(other, lambda _: True)
            return True

        self.assertEqual(reviewer.review(packet(), permit)['status'], 'candidate')
        self.assertEqual((len(seen), self.runbook.count, self.runbook.closed), (1, 3, 3))

    def test_negative_opinion_is_not_acceptance(self):
        """独立复核人有权否定其中一项；原布尔值保留给宿主判断，不能被完整终态或成功用量改写。"""
        reviewer = self.ready()
        self.runbook.fault = '否定'
        answer = reviewer.review(packet(), lambda _: True)
        self.assertEqual((answer['status'], answer['columns'], answer['empty']), ('candidate', True, False))

    def test_failed_review_consumes_batch(self):
        """逐项替换模型、身份、回包和清理结果。已发出正文但未取得有效闭管时也只能保留前两份报告。"""
        faults = ('换模型', '旧会话', '复用配置', '错误配置', '错题', '数字', '夹带批准', '断管', '未清理')
        for fault in faults:
            with self.subTest(fault=fault):
                self.runbook.count = self.runbook.closed = 0
                self.runbook.fault = ''
                self.runbook.prompts.clear()
                reviewer = self.ready()
                self.runbook.fault = fault
                with self.assertRaises((ValueError, BrokenPipeError, RuntimeError)):
                    reviewer.review(packet(), lambda _: True)
                self.assertFalse(reviewer.eligible())
                # 串会话、复用配置或换模型时实际材料绝不发出。其他故障在收到正文后触发，不允许重试。
                expected = 2 if fault in ('换模型', '旧会话', '复用配置') else 3
                self.assertEqual(len(self.runbook.prompts), expected)
                self.assertEqual((self.runbook.closed, len(reviewer.reports)), (3, 2))
                with self.assertRaises(ValueError):
                    reviewer.review(packet(), lambda _: True)
                self.assertEqual(self.runbook.count, 3)
