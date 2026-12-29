"""T13 内存协议反例。所有工作区、客户端、会话和计量均为本次虚构对象，不接触安装、登录或外部历史。"""
from contextlib import nullcontext
from copy import deepcopy
from json import dumps
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from . import project_agy_host as host
from . import w20_ownership as owner
from .project_acp import Conversation
from .test_project_acp import LocalPipe, sequence, update
from .test_project_agy import packet
from .test_project_delivery import result


class Ownership(TestCase):
    """固定仅有一次预留、一次业务首帧、一次完整回执。失联、变权或错误帧都不准重投。"""

    def setUp(self):
        """拦截客户端、网络和外部目标解析。只有显式替换的本机内存对象可继续。"""
        for name in ('subprocess.Popen', 'socket.socket.connect', 'shutil.which'):
            self.enterContext(patch(name, side_effect=AssertionError('禁止外部访问')))
        self.enterContext(patch.object(owner, 'which', side_effect=AssertionError('禁止查找')))
        self.enterContext(patch.object(host, 'verify_binary'))

    def test_observe_once(self):
        """配置挑战、标题、思考和空白不能代替业务正文。两段正文只观察一次，回调没有内容参数。"""
        rows = sequence()
        rows[9:9] = [update('agent_message_chunk', messageId='2', content=dict(type='text', text=' '))]
        rows.insert(11, update('agent_message_chunk', messageId='2', content=dict(type='text', text='核对')))
        pipe, observed = LocalPipe(rows), Mock(return_value=True)
        peer = Conversation(pipe, '虚构空目录')
        self.assertEqual(peer.ask('虚构业务题', observed=observed), '仅本次核对')
        observed.assert_called_once_with()
        self.assertEqual([name for _, name, _ in pipe.sent].count('session/prompt'), 1)
        with self.assertRaisesRegex(ValueError, 'SPENT'):
            peer.ask('不得重试', observed=observed)

    def test_wrong_update(self):
        """错会话、空白、逆向工具、无号正文和超长回答都不能在核对前触发回调。"""
        for fault in ['session', 'message', 'length', 'action', 'empty']:
            rows = sequence()
            data = rows[9]['params']
            if fault == 'session':
                data['sessionId'] = 'other'
            elif fault == 'message':
                del data['update']['messageId']
            elif fault == 'action':
                rows[9] = update('tool_call')
            else:
                data['update']['content']['text'] = ' ' if fault == 'empty' else '假' * 513
            observed = Mock(return_value=True)
            with self.assertRaises(ValueError):
                Conversation(LocalPipe(rows), '虚构空目录').ask('虚构业务题', observed=observed)
            observed.assert_not_called()

    def test_revoked(self):
        """真回调前后均须重验同一收件，对错号、撤权、断管不重试。摘要副本被改也不能改写原生候选。"""
        for fault in ['正常', '撤权', '拒绝', '错号']:
            reviewer = host.Reviewer('虚构', authorized=True)
            reviewer.active, reviewer.until, reviewer.reports = True, float('inf'), [{}, {}]
            rows = sequence()
            rows[9]['params']['update']['content']['text'] = dumps(dict(
                nonce='ticket', code='fixture', columns=True, empty=True))
            peer, source = Conversation(LocalPipe(rows), '虚构空目录'), packet()
            guest = SimpleNamespace(code='fixture')
            permit = Mock(side_effect=[True, fault != '撤权'])
            seen = []

            def exchange(frame):
                """严格只接一次在途观察，模拟本机接收后篡改副本、错答和断开，不调用外部程序。"""
                seen.append(deepcopy(frame))
                self.assertEqual(set(frame), {'reviewFrame', 'links'})
                self.assertEqual(frame['reviewFrame'], source['attemptId'])
                frame['links'].clear()
                if fault == '拒绝':
                    raise ValueError('CLOSED')
                return dict(observed='other' if fault == '错号' else source['attemptId'])

            with patch.object(host, 'token_hex', return_value='ticket'), patch.object(
                    host, 'launch', return_value=nullcontext((guest, peer))):
                if fault == '正常':
                    final = owner._opinion(exchange, reviewer, source, permit)
                    self.assertEqual(final['links'], seen[0]['links'])
                    self.assertEqual(permit.call_count, 2)
                else:
                    with self.assertRaises(ValueError):
                        owner._opinion(exchange, reviewer, source, permit)
                    self.assertFalse(reviewer.eligible())
            self.assertEqual(len(seen), 1)
            self.assertEqual([name for _, name, _ in peer.pipe.sent].count('session/prompt'), 1)

    def test_wrong_opinion(self):
        """候选不能用另一会话号、首次观察之前的终态、重复观察或身份碰撞换取接收。"""
        source = packet()
        links = dict(installation='a'*64, session='b'*64, turn='c'*64)
        for fault in ['missing', 'second', 'stale', 'same', 'session']:
            send = Mock(return_value=dict(observed=source['attemptId']))

            def fake(data, permit, *, observed):
                """按一种错误生成一份内存终态，确保每个拒绝点独立。"""
                if fault != 'missing':
                    observed(dict(links, turn=links['session']) if fault == 'same' else links)
                if fault == 'second':
                    observed(links)
                return dict(attemptId='other' if fault == 'stale' else data['attemptId'], status='candidate',
                            links=dict(links, session='d'*64) if fault == 'session' else links, columns=True, empty=True)

            with self.assertRaises(ValueError):
                owner._opinion(send, SimpleNamespace(review=fake), source, Mock())
            self.assertLessEqual(send.call_count, 1)

    def test_proof(self):
        """沿用普通工作区双仓实收的严格审批和交付规则，冷启只认原尝试。错图、额外调用与强称续接均拒绝。"""
        report = result()
        for stage in ('evidence', 'delivered'):
            report[stage]['宽度'] = 1280
            report[stage]['截图'] = [name.replace('-1440.', '-1280.') for name in report[stage]['截图']]
        report['evidence']['结果']['已完成步骤'] = 1
        state = dict(开发在途绑定=True, 开发候选同源=True, 复核正文在途绑定=True, 复核候选同源=True,
                     本机尝试=3, 同库冷启=1, 原任务一致=True, 原尝试一致=True, 原复核回执一致=True, 原交付已验收=True,
                     冷启新增尝试=0, 冷启新增投递=0, 新增窗口=0, 原生续接=None, 原生停止=None)
        record = dict(settled='done', review='reviewed', frames=2, bytes=128, report=report,
                      owner=dict(归属=state, 截图=['T13-冷启原交付-1280.png']))
        meter = dict(状态=200, 传输次数=1, 响应字节=256, 实报Token=17, 请求字节=100, 费用=None, 耗时毫秒=600)
        proof = owner._ownership(record, [1, 2, 3], meter)
        self.assertEqual(proof['交接']['开发用量'], 17)
        self.assertEqual(proof['归属'], state)
        for key, value in [('原生续接', True), ('冷启新增投递', 1), ('原尝试一致', 1), ('原生号', '虚构')]:
            bad = deepcopy(record)
            bad['owner']['归属'][key] = value
            with self.assertRaises(ValueError):
                owner._ownership(bad, [1, 2, 3], meter)
        for key, value in [('frames', 33), ('bytes', 257), ('owner', {}), ('review', 'unknown')]:
            with self.assertRaises(ValueError):
                owner._ownership(dict(record, **{key: value}), [1, 2, 3], meter)

    def test_unconfirmed(self):
        """未获当前业务许可时不定位客户端，拒绝跨预留、错误核权或旧版样本。"""
        source, send = packet(), Mock(return_value=dict(sequence=1, eligible=False))
        with self.assertRaises(ValueError):
            owner._review(send, dict(manualReview=source), dict(reserved=source['attemptId']))
        send.assert_not_called()
        with self.assertRaisesRegex(ValueError, 'REVOKED'):
            owner._review(send, dict(manualReview=source), dict(reserved=str(uuid4())))
        send.assert_called_once()
