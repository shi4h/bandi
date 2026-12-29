"""T13 只用虚构 ACP 帧和独占新建根，不发现应用、不读账号、不启动客户端、不调用网络。"""
from contextlib import contextmanager, nullcontext, redirect_stdout
from copy import deepcopy
from io import StringIO
from types import SimpleNamespace
import json
import unittest
from unittest.mock import patch

from . import w20_agy as trial
from .test_project_acp import LocalPipe, reply, sequence, update


def _frames():
    """在现有 1.6.4 虚构夹具上加入定向读取声明和第二进程的只读回放。未知扩展不能当作已核实能力。"""
    first = sequence()
    first[0]['result']['agentCapabilities'] = dict(loadSession=True)
    first[9]['params']['update']['content']['text'] = '虚构配置号'
    first_answer = first[9]
    opened = deepcopy(first[1]['result'])
    del opened['sessionId']
    opened['configOptions'] = first[4]['params']['update']['configOptions']
    opened['modes']['currentModeId'] = 'plan'
    question = update('user_message_chunk', messageId='user', content=dict(type='text', text='占位题'))
    # 原答复标识在两进程之间一致，仅预设原题、原消息、原计量和原模式。
    second = deepcopy([first[0], first[3], first[4], question, first_answer, first[10], reply(2, **opened)])
    return first, second


class SimulatedHome:
    """仅初始化当前 Python 独占的新样本根，文件全为本例占位符，拒绝真实程序入口。"""

    def __init__(self, root):
        """保持与身份检查同样的目录结构，测试不得把预置文件放到当前用户目录。"""
        self.root, self.work, self.binary = root, root / 'work', root / 'placeholder'
        self.gemini = root / 'home' / 'sample'
        self.setting = self.gemini / 'state' / 'unused'
        self.setting.parent.mkdir(parents=True)
        self.work.mkdir()
        self.binary.write_bytes(b'')
        self.code = '虚构配置号'

    def audit(self):
        """仅检查本轮虚构工作区为空，不打开任何其他文件。"""
        if any(self.work.iterdir()):
            raise ValueError('CHANGED_ROOT')


class ReadbackTests(unittest.TestCase):
    """替换所有可打开客户端、访问身份或程序的接点，不允许未知请求在失败后换协议再试。"""

    def setUp(self):
        """原生启动、安装校验和认证全部由内存替代。替身末尾再次断言总请求数。"""
        self.first, self.second = _frames()
        self.frames, self.clean, self.replace = [], True, False
        self.replay = lambda text: text
        fake = trial.guest
        self.enterContext(patch.object(fake, 'Guest', SimulatedHome))
        self.enterContext(patch.object(fake, 'Job', return_value=nullcontext(None)))
        self.enterContext(patch.object(fake, '_prepare', return_value=None))
        self.enterContext(patch.object(fake, 'verify_binary', return_value=None))
        self.enterContext(patch.object(fake, '_check', return_value=None))
        self.enterContext(patch.object(fake, '_spawn', side_effect=AssertionError('不允许真实客户端')))
        self.enterContext(patch.object(trial, '_channel', self.channel))
        self.lookup = self.enterContext(patch.object(trial.shutil, 'which', side_effect=AssertionError('不允许定位')))

    @contextmanager
    def channel(self, job, home, lease):
        """只交回一条虚构管道。第二进程以本例第一进程实际收到的问题，构造原文或独立指定的错误信封。"""
        lease.check()
        rows = self.second if self.frames else self.first
        if self.frames:
            question = self.frames[0][-1][2]['prompt'][0]['text']
            for frame in rows:
                body = frame.get('params', {}).get('update', {}).get('content', {})
                if body.get('text') == '占位题':
                    body['text'] = self.replay(question)
        pipe = LocalPipe(rows)
        # 夹具的 rows 为迭代器，正式管道的 rows 为待收帧队列。单独模拟空队列观察，不能覆盖原迭代器。
        self.frames.append(pipe.sent)
        yield SimpleNamespace(send=pipe.send, receive=pipe.receive, rows=SimpleNamespace(empty=lambda: True))
        # 把已绑定的空工作区换成同名新目录，只允许首进程结束，不能把第二进程交给新目录。
        if self.replace:
            home.work.rename(home.root / 'previous')
            home.work.mkdir()
        if not self.clean:
            raise ValueError('UNCLEAN')

    def run_case(self, *, ascii_only=False):
        """只检查指定题组的固定出站形状和安全摘要，失败不得导出路径、题号、会话、回复文本或尝试第二次发题。"""
        observed = trial.check('虚构程序', enabled=True, ascii_only=ascii_only)
        self.assertEqual(observed['challenge'], 'ascii' if ascii_only else 'original')
        self.assertEqual(self.lookup.call_count, 0)
        self.assertLessEqual(len(self.frames), 2)
        expected = [['initialize', 'session/new', 'session/set_mode', 'session/prompt'], ['initialize', 'session/load']]
        for actual, allowed in zip(self.frames, expected):
            self.assertEqual([method for _, method, _ in actual], allowed[:len(actual)])
        if observed['loadAttempts']:
            directory = self.frames[0][1][2]['cwd']
            self.assertEqual(self.frames[1][1], (2, 'session/load', dict(sessionId='new', cwd=directory, mcpServers=[])))
        self.assertNotRegex(json.dumps(observed, ensure_ascii=False), r'虚构|新会话|占位题|bandi-|不转存标题|sample-low|私密')
        if observed['promptAttempts']:
            text = self.frames[0][-1][2]['prompt'][0]['text']
            self.assertNotIn(text[-20:] if ascii_only else text, json.dumps(observed, ensure_ascii=False))
        self.assertFalse(observed['continued'] or observed['resent'])
        return observed

    def test_explicit_only(self):
        """没有有效授权和固定操作参数时不进入任何客户端路径。"""
        for flag in (None, 1, 'true', False):
            with self.assertRaisesRegex(ValueError, 'AUTHORIZATION'):
                trial.check('虚构程序', enabled=flag)
        for flag in (None, 0, 1, 'ascii'):
            with self.assertRaisesRegex(ValueError, 'SCENARIO'):
                trial.check('虚构程序', enabled=True, ascii_only=flag)
        for args in ([], ['--load', '原会话'], ['--resume'], ['--list'], ['--other'],
                     ['--load', '--load-ascii'], ['--load-ascii', '外来题']):
            self.assertEqual(trial.main(args), 2)
        self.assertFalse(self.frames)
        self.lookup.assert_not_called()

    def test_cli(self):
        """四个开关只各运行一组。该测试不定位或启动任何程序，拒绝回执不能触发兜底提问。"""
        self.lookup.side_effect = None
        self.lookup.return_value = '虚构'
        path = self.enterContext(patch.object(trial, 'Path'))
        path.return_value.resolve.return_value = '占位程序'
        check = self.enterContext(patch.object(trial, 'check', return_value=dict(status='unknown')))
        control = self.enterContext(patch.object(trial, 'probe', return_value=dict(status='unknown')))
        for name in ['--load', '--load-ascii', '--cancel', '--lost']:
            check.reset_mock()
            control.reset_mock()
            with redirect_stdout(StringIO()):
                self.assertEqual(trial.main([name]), 1)
            # 既不互换两个题面，也不以取消或失联路径替代重放失败。
            if name.startswith('--load'):
                check.assert_called_once_with('占位程序', enabled=True, ascii_only=name == '--load-ascii')
                control.assert_not_called()
            else:
                control.assert_called_once_with('占位程序', name[2:], enabled=True)
                check.assert_not_called()

    def test_ascii(self):
        """机器题没有中文、引号、换行或配置号；正文和编号的验收条件与原题完全相同。"""
        questions = []
        for plain in (True, False):
            self.frames = []
            self.first, self.second = _frames()
            if plain:
                del self.second[3]['params']['update']['messageId']
            result = self.run_case(ascii_only=True)
            text = self.frames[0][-1][2]['prompt'][0]['text']
            self.assertRegex(text, r'\ALOCAL_CONFIG_CHALLENGE REPLY_ONLY_RANDOM_CONFIG_CODE NO_TOOLS NO_HISTORY TEST_ID=[a-f0-9]{20}\Z')
            self.assertEqual(result['status'], 'content_only' if plain else 'loaded')
            self.assertFalse(result['userFrame']['asciiEscaped'])
            questions.append(text)
        self.assertNotEqual(*questions)
        # 即使是新题也必须拿到本轮专属配置号，不准重开另一客户端寻找答案。
        self.frames = []
        self.first, self.second = _frames()
        self.first[9]['params']['update']['content']['text'] = '错误配置号'
        self.assertEqual(self.run_case(ascii_only=True)['reason'], 'CHALLENGE')
        self.assertEqual(len(self.frames), 1)

    def test_known_envelopes(self):
        """独立构造紧凑信封。命中任何表示都只能记录准确布尔位，不能替代原文或在未知回放上运行 JSON 解析。"""
        for ascii_only in (False, True):
            for name in ('stringJson', 'contentJson', 'promptJson'):
                for escape in ((False,) if ascii_only else (False, True)):
                    self.frames = []
                    self.first, self.second = _frames()
                    del self.second[3]['params']['update']['messageId']

                    def wrap(question):
                        """只包装已知题面，使用真实发送端的文本块字段顺序，不取探针提供的候选表。"""
                        entry = {'type': 'text', 'text': question}
                        data = {'stringJson': question, 'contentJson': entry, 'promptJson': [entry]}[name]
                        return json.dumps(data, ensure_ascii=escape, separators=(',', ':'))

                    self.replay = wrap
                    with patch.object(trial.json, 'loads', side_effect=AssertionError('禁止解析原文')):
                        result = self.run_case(ascii_only=ascii_only)
                    self.assertEqual((result['reason'], result['event']), ('OTHER_QUESTION', 'user_message_chunk'))
                    self.assertIs(result['userFrame'][name + ('Ascii' if escape else '')], True)
                    self.assertFalse(result['replayMatched'])

    def test_empty_or_unknown_first(self):
        """首帧为空、空白、转义或未知文字都必须中止；后面即便跟着正确原题也不得补证。"""
        for ascii_only in (False, True):
            for value in ('', ' \r\n', '{"私密字段":"私密正文"}', None):
                if ascii_only and value is None:
                    continue
                self.frames = []
                self.first, self.second = _frames()
                self.second.insert(3, update('user_message_chunk', content=dict(type='text', text='占位题')))
                first = [value]

                def wrong_then_correct(text):
                    """仅替换第一条用户帧，第二条保留精确原题。空串或包装错误即使后续正文无误也不允许跳过。"""
                    if not first:
                        return text
                    wrong = first.pop()
                    return wrong if wrong is not None else json.dumps(text, ensure_ascii=True)[1:-1]

                self.replay = wrong_then_correct
                result = self.run_case(ascii_only=ascii_only)
                self.assertEqual((result['reason'], result['event']), ('OTHER_QUESTION', 'user_message_chunk'))
                self.assertEqual(result['frames'], 3)
                shape = result['userFrame']
                self.assertIs(shape['empty'], value == '')
                self.assertIs(shape['blank'], value == ' \r\n')
                self.assertIs(shape['asciiEscaped'], value is None)
                self.assertFalse(result['replayMatched'])

    def test_original(self):
        """首进程完整结束，第二进程只读回同一份原题和原答，重复的用量通知不重复计入。"""
        result = self.run_case()
        self.assertEqual((result['status'], result['promptAttempts'], result['loadAttempts']), ('loaded', 1, 1))
        self.assertTrue(result['firstClean'] and result['replayMatched'])
        self.assertTrue(result['originalAnswerIdMatched'])
        self.assertEqual(result['usage']['totalTokens'], 15)

    def test_plain_frames(self):
        """仅用户、仅答复、两者均无号时分别记录。内容相同只能证明本题可读，不能伪造原答复号。"""
        for indexes in ((3,), (4,), (3, 4)):
            self.frames = []
            self.first, self.second = _frames()
            for index in indexes:
                del self.second[index]['params']['update']['messageId']
            report = self.run_case()
            self.assertEqual(report['status'], 'content_only')
            self.assertTrue(report['replayMatched'])
            self.assertEqual(report['originalAnswerIdMatched'], 4 not in indexes)
            self.assertEqual(report['userFrame']['idPresent'], 3 not in indexes)
            self.assertEqual(report['replyFrame']['idPresent'], 4 not in indexes)

    def test_unidentified_rejected_when_unsafe(self):
        """单帧必须完整且只含本题文字。无号分片、空号、错误标识、重复或穿插均不能拼接过关。"""
        for value in ('虚构配置', '虚构配置号 ', '虚构配置号\n', '私密答复', ''):
            self.frames = []
            self.first, self.second = _frames()
            self.second[4] = update('agent_message_chunk', content=dict(type='text', text=value))
            self.assertEqual(self.run_case()['status'], 'unknown')
        # 明示的空号或错误号不能走无号兼容。无号内容在前也不允许再追加编号补证。
        for wrong in ('', False, None, '私密编号'):
            self.frames = []
            self.first, self.second = _frames()
            self.second[4]['params']['update']['messageId'] = wrong
            self.assertFalse(self.run_case()['originalAnswerIdMatched'])
        for index in (3, 4):
            self.frames = []
            self.first, self.second = _frames()
            self.second.insert(index, deepcopy(self.second[index]))
            del self.second[index]['params']['update']['messageId']
            self.assertFalse(self.run_case()['replayMatched'])

    def test_raw_answer_bound(self):
        """原生主动会话返回时去掉首尾空白，独立重开比较仍以首次收到的原始可见答复为准。"""
        self.first[9]['params']['update']['content']['text'] += '\n'
        self.assertEqual(self.run_case()['status'], 'unknown')
        self.frames = []
        # 新一轮生成全新随机题，不能沿用前一轮已替换成旧题的回放帧。
        self.first, self.second = _frames()
        self.first[9]['params']['update']['content']['text'] += '\n'
        self.second[4]['params']['update']['content']['text'] += '\n'
        self.assertTrue(self.run_case()['replayMatched'])

    def test_output_private(self):
        """未知字段、元信息和嵌套载荷一律拒绝。结构报告不允许透传任何客户端动态键或值。"""
        for key in ('私密字段', '_meta'):
            self.frames = []
            self.first, self.second = _frames()
            self.second[3]['params']['update'][key] = {'私密字段': '私密正文'}
            report = self.run_case()
            self.assertEqual(report['reason'], 'CHUNK')
            self.assertEqual(report['userFrame'], dict(envelope='other', plainText=True, idPresent=True,
                                                       metaPresent=key == '_meta', extraKeys=key != '_meta'))
        # 无号回放也不允许工具引用及嵌套杂项。字段不合规只记录结构检查结果。
        self.frames = []
        self.first, self.second = _frames()
        self.second[3] = update('user_message_chunk', content={'type': 'text', 'text': '占位题', '私密字段': '私密值'})
        self.assertFalse(self.run_case()['userFrame']['plainText'])

    def test_active_still_identified(self):
        """匿名信封仅限读回。主动通道缺号即在首进程失败，绝不能转送定向读取。"""
        del self.first[9]['params']['update']['messageId']
        result = self.run_case()
        self.assertEqual((result['reason'], result['loadAttempts']), ('CHUNK', 0))

    def test_current_capability(self):
        """不把旧声明、布尔外真值、列表或恢复声明当成本次装载许可。"""
        for stage in (0, 1):
            for caps in ({}, {'loadSession': 1}, {'sessionCapabilities': {'resume': {}}}):
                self.frames = []
                self.first, self.second = _frames()
                (self.first, self.second)[stage][0]['result']['agentCapabilities'] = caps
                result = self.run_case()
                self.assertEqual((result['reason'], result['promptAttempts'], result['loadAttempts']),
                                 ('LOAD_NOT_DECLARED', stage, 0))

    def test_unclean_or_different_directory(self):
        """首进程未干净关闭或工作根被替换，均不能再发送定向读取。"""
        self.clean = False
        self.assertEqual(self.run_case()['reason'], 'UNCLEAN')
        self.frames, self.clean, self.replace = [], True, True
        self.assertEqual(self.run_case()['reason'], 'CHANGED_ROOT')
        self.assertEqual(len(self.frames), 1)

    def test_original_proof(self):
        """原题缺终态、私有配置号不一致，禁止第二次握手，更不能另建问题。"""
        self.first[9]['params']['update']['content']['text'] = '错误配置号'
        self.assertEqual(self.run_case()['reason'], 'CHALLENGE')
        self.assertEqual(len(self.frames), 1)
        self.frames = []
        self.first, self.second = _frames()
        self.first.pop()
        self.assertFalse(self.run_case()['firstClean'])
        self.assertEqual(len(self.frames), 1)

    def test_wrong_owner_and_actions(self):
        """拒绝混入别的对话、旧题、额外回答、错计量、权限动作及历史接口请求，保留已确认首轮计量。"""
        wrong_session = deepcopy(self.second[3])
        wrong_session['params']['sessionId'] = '另一会话'
        bad = [wrong_session, update('tool_call'), update('usage_update', size=8192, used=20),
               update('user_message_chunk', messageId='user', content=dict(type='text', text='旧题')),
               update('agent_message_chunk', messageId='other', content=dict(type='text', text='虚构配置号')),
               update('agent_message_chunk', messageId='2', content=dict(type='text', text='私密回答')),
               reply(3, stopReason='end_turn'), reply(2)]
        for method in ['session/list', 'session/request_permission', 'session/resume', 'fs/read_text_file']:
            bad.append(dict(jsonrpc='2.0', id=2, method=method, params={}))
        for extra in bad:
            self.frames = []
            self.first, self.second = _frames()
            self.second.insert(4, extra)
            report = self.run_case()
            self.assertEqual(report['status'], 'unknown')
            self.assertEqual(report['usage']['totalTokens'], 15)

    def test_replay_required(self):
        """仅返回读取成功、缺原题或终态、配置或标签不匹配，都不能替代原题逐字比对。"""
        for index in (3, 4, 6):
            self.frames = []
            self.first, self.second = _frames()
            self.second.pop(index)
            self.assertFalse(self.run_case()['replayMatched'])
        self.frames = []
        self.first, self.second = _frames()
        self.second[-1]['result']['modes']['currentModeId'] = 'default'
        self.assertEqual(self.run_case()['reason'], 'MODE')


if __name__ == '__main__':
    unittest.main()
