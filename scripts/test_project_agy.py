"""仅在新建空目录内运行固定的虚构 ACP 对端，验证公开入口，不加载引擎、账号或外部服务。"""
import os
from pathlib import Path
import subprocess
import sys
from time import monotonic
import unittest
from uuid import uuid4

from .project_agy import review


def packet():
    """按复核收件契约创建独立的虚构二版样本，任务、执行人与测试尝试均只在本地绑定。"""
    sample = {
        'kind': 'export', 'version': 2, 'planVersion': 1, 'taskId': str(uuid4()), 'scopeId': str(uuid4()),
        'developerId': str(uuid4()), 'reviewerId': str(uuid4()), 'sourceStamp': 'a' * 64, 'testStamp': 'a' * 64,
        'agreement': '姓名,房间,电话', 'caseText': '姓名,房间,电话\n小禾,,示例号码\n',
        'patch': '@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话',
        'files': [
            dict(repo='前端', base='b' * 40, name='导出模板.csv', hash='c' * 64),
            dict(repo='服务', base='d' * 40, name='字段约定.csv', hash='e' * 64),
            dict(repo='前端', base='b' * 40, name='空房间号用例.csv', hash='f' * 64),
        ],
        'test': dict(attemptId=str(uuid4()), startedAt='2026-01-01T00:00:00.001Z',
                     finishedAt='2026-01-01T00:00:00.002Z', source='memory', checks=[
                         dict(name='columns', passed=True, observed='字段顺序正确'),
                         dict(name='empty', passed=True, observed='房间列保留空值，电话仍在第三列'),
                     ]),
    }
    return {'attemptId': str(uuid4()), 'input': sample}


# 让独立进程逐帧断言宿主实际发送的请求。只要申请登录、恢复历史或发送多余正文，进程就以非零码退出。
INITIALIZE = r'''
import json, os, sys

def expect(number, method):
    """只认本阶段的请求号和方法，拒绝额外参数借道进入协商。"""
    row = json.loads(sys.stdin.buffer.readline())
    params = row.pop('params')
    assert row == dict(jsonrpc='2.0', id=number, method=method)
    return params

def send(**fields):
    """以真实 UTF-8 管道发送一条协议帧，不读取宿主环境中的任何凭据。"""
    raw = json.dumps(dict(jsonrpc='2.0', **fields), ensure_ascii=False).encode()
    sys.stdout.buffer.write(raw + b'\n')
    sys.stdout.buffer.flush()

assert os.listdir() == []
assert expect(1,'initialize') == dict(protocolVersion=1, clientCapabilities={})
'''

HANDSHAKE = INITIALIZE + '''
send(id=1, result=dict(protocolVersion=1, agentCapabilities={'loadSession': True}))
assert expect(2,'session/new') == dict(cwd=os.getcwd(), mcpServers=[])
'''

EOF = '''
assert not sys.stdin.buffer.read()
'''

UNAUTHENTICATED = HANDSHAKE + '''
send(id=2, error=dict(code=-32000,message='Authentication required'))
''' + EOF

PROMPT = HANDSHAKE + r'''
import re
send(id=2, result=dict(sessionId='isolated-01'))
params = expect(3,'session/prompt')
text, = params.pop('prompt')
assert params == dict(sessionId='isolated-01')
body = json.loads(text.pop('text'))
assert text == {'type':'text'}
nonce = body.pop('nonce')
assert re.fullmatch('[0-9a-f]{24}', nonce)
# 完整匹配投影，避免任务号、任职、会话、工作区路径、哈希和测试时间进入复核输入。
assert body == dict(
    question='只核对虚构导出列顺序和空房间号用例。禁用工具。仅返回含原 nonce、布尔值 columns 和 empty 的 JSON 对象。',
    patch='@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话',
    agreement='姓名,房间,电话', caseText='姓名,房间,电话\n小禾,,示例号码\n',
    checks={'columns':'字段顺序正确', 'empty':'房间列保留空值，电话仍在第三列'})

def chunk(text, session='isolated-01'):
    """模拟当前新会话的文本片段，允许反例故意替换其所属会话。"""
    update = dict(sessionUpdate='agent_message_chunk', content=dict(type='text',text=text))
    send(method='session/update',params=dict(sessionId=session, update=update))

answer = json.dumps(dict(nonce=nonce, columns=True, empty=False))
'''

FINISH = '''
send(id=3, result=dict(stopReason='end_turn'))
''' + EOF

COMPLETE = PROMPT + '''
chunk(answer[:8])
chunk(answer[8:])
''' + FINISH


class ReviewTests(unittest.TestCase):
    """只通过 review 和真实管道观察复核候选、拒绝与进程回收。"""

    def run_peer(self, source, *, case=None, permit=lambda _: True, timeout=5):
        """用固定对端脚本和可撤销的资格回调运行一次；核实全新目录被回收且没有重试。"""
        children = []

        def connect(cwd):
            """隔离虚构进程的工作目录和环境，仅保留 Python 在 Windows 启动必需的系统根目录。"""
            env = {key: cwd for key in ('HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATH', 'TEMP', 'TMP')}
            if os.name == 'nt':
                env['SystemRoot'] = os.environ['SystemRoot']
            # 隔离模式不加载用户站点与启动脚本；测试代码只从本模块读取，业务输入只走标准管道。
            process = subprocess.Popen([sys.executable, '-I', '-S', '-B', '-X', 'utf8', '-c', source],
                                       env=env, cwd=cwd, stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            children.append((cwd, process))
            self.cwd = Path(cwd)
            return process

        case = case or packet()
        result = review(case, permit=permit, connect=connect, timeout=timeout)
        self.assertEqual(len(children), 1)
        cwd, process = children[0]
        # 成功关闭须包含对端断言通过；超时场景允许适配器终止本次专属进程。
        self.assertIsNotNone(process.poll())
        self.assertFalse(Path(cwd).exists())
        self.assertEqual(result['attemptId'], case['attemptId'])
        return result, process.returncode

    def test_authentication_required(self):
        """复现 P0 隔离环境中 session/new 的确切错误，不发送样本，也不尝试登录。"""
        case = packet()
        result, code = self.run_peer(UNAUTHENTICATED, case=case)
        self.assertEqual((result, code), ({'attemptId': case['attemptId'], 'status': 'authentication_required'}, 0))

    def test_only_two_opinions(self):
        """独立对端只见白名单正文；两段合并且正常结束时，保留负面意见，不生成验收结果。"""
        case = packet()
        result, code = self.run_peer(COMPLETE, case=case)
        self.assertEqual(result, dict(attemptId=case['attemptId'], status='candidate', columns=True, empty=False))
        self.assertEqual(code, 0)

    def test_invalid_packet_denied_before_contact(self):
        """越界字段、错版、错人、失真的测试和缺失的依据一律在创建进程前停止。"""
        contacted = []
        for path, value in [
            ('input.version', 1), ('input.version', 2.0), ('input.planVersion', True),
            ('input.taskId', '秘密'), ('input.sourceStamp', '0' * 64), ('input.kind', 'login'),
            ('input.patch', '未获准正文'), ('input.caseText', '多余用例'), ('input.agreement', '任意指令'),
            ('input.files.1.repo', '前端'), ('input.files.0.hash', '截图'), ('input.files.0.base', '3' * 40),
            ('input.files.2.name', '导出模板.csv'), ('input.files.1.path', '本机位置'),
            ('input.test.startedAt', '2027-01-01T00:00:00Z'), ('input.test.finishedAt', '2999-01-01T00:00:00Z'),
            ('input.test.source', 'approved'), ('input.test.checks.0.passed', 1),
            ('input.test.checks.0.name', 'empty'), ('input.test.checks.1.observed', '其他任务正文'),
            ('input.test.checks.0.token', '令牌'), ('input.test.checks', []), ('input.test.result', '通过'),
            ('input.grant', True), ('history', []),
        ]:
            with self.subTest(path=path):
                case = packet()
                row = case
                *keys, last = path.split('.')
                for key in keys:
                    row = row[int(key)] if key.isdigit() else row[key]
                # 逐项改单值，确认不是碰巧由另一个无效字段挡住了外发。
                row[last] = value
                result = review(case, permit=lambda _: True, connect=contacted.append)
                self.assertEqual(result, dict(attemptId=case['attemptId'], status='denied'))
        self.assertFalse(contacted)

    def test_host_permission_and_identity(self):
        """同人自审、冒用测试尝试和失效的宿主确认都不得打开连接器，非法编号也不得原样返回。"""
        contacted = []
        same, repeated, invalid = packet(), packet(), packet()
        same['input']['reviewerId'] = same['input']['developerId']
        repeated['attemptId'] = repeated['input']['test']['attemptId']
        invalid['attemptId'] = '未获准的原文'
        for case, answer in [(same, True), (repeated, True), (invalid, True), (packet(), False), (packet(), 1)]:
            result = review(case, permit=lambda _: answer, connect=contacted.append)
            expected = None if case is invalid else case['attemptId']
            self.assertEqual(result, dict(attemptId=expected, status='denied'))
        self.assertFalse(contacted)

    def test_failed_observation_and_broken_eligibility(self):
        """与桌面交接保持一致，失败观察或宿主核权异常不能仅凭格式正确就发给对端。"""
        contacted = []

        def unavailable(_):
            """模拟资格服务不可用，异常详情不该出现在状态或诊断中。"""
            raise RuntimeError('私人诊断内容')

        for index, observed in enumerate(('字段顺序不符', '空房间号对应的电话列错位')):
            case = packet()
            case['input']['test']['checks'][index].update(passed=False, observed=observed)
            result = review(case, permit=lambda _: True, connect=contacted.append)
            self.assertEqual(result, dict(attemptId=case['attemptId'], status='denied'))
        case = packet()
        result = review(case, permit=unavailable, connect=contacted.append)
        self.assertEqual(result, dict(attemptId=case['attemptId'], status='denied'))
        self.assertFalse(contacted)

    def test_revoked_during_connection(self):
        """创建传输时已撤权，对端连初始化请求也不应收到，仍应正常退出并被回收。"""
        source = 'import sys\n' + EOF
        result, code = self.run_peer(source, permit=lambda _: not hasattr(self, 'cwd'))
        self.assertEqual(code, 0)
        self.assertEqual(result, dict(attemptId=result['attemptId'], status='denied'))

    def test_bad_handshake(self):
        """协商和建会话须逐阶段对应，配额失败、错误文字相似或带私有详情均不能被判断为未登录。"""
        for step, response in [
            (INITIALIZE, 'send(id=True, result=dict(protocolVersion=1))'),
            (INITIALIZE, 'send(id=1, result=dict(protocolVersion=True))'),
            (INITIALIZE, 'send(id=1, result=dict(protocolVersion=2))'),
            (INITIALIZE, 'send(id=1, result=dict(protocolVersion=1, agentCapabilities=[]))'),
            (INITIALIZE, 'send(id=1, result=dict(protocolVersion=1, authMethods="秘密"))'),
            (INITIALIZE, 'send(id=1, result=dict(protocolVersion=1), method="session/load")'),
            (HANDSHAKE, 'send(id=2, result=dict(sessionId="../历史"))'),
            (HANDSHAKE, 'send(id=1, error=dict(code=-32000, message="Authentication required"))'),
            (HANDSHAKE, 'send(id=2, error=dict(code=-32603, message="Authentication required"))'),
            (HANDSHAKE, 'send(id=2, error=dict(code=-32000, message="其他"))'),
            (HANDSHAKE, 'send(id=2, error=dict(code=-32000, message="Authentication required", data="秘密"))'),
        ]:
            with self.subTest(response=response):
                result, code = self.run_peer(step + response + EOF)
                self.assertEqual((result, code), (dict(status='unknown', attemptId=result['attemptId']), 0))

    def test_reverse_actions_are_never_authorized(self):
        """反向申请和工具执行不获任何批准或响应，即使随后伪造正常终态，也不能形成候选。"""
        methods = ('session/request_permission', 'fs/read_text_file', 'fs/write_text_file', 'terminal/create',
                   'session/list', 'session/load', 'session/fork', 'authenticate')
        for method in methods:
            with self.subTest(method=method):
                request = f'send(id=10,method={method!r},params=dict(secret="秘密"))\n'
                result, code = self.run_peer(PROMPT + request + 'chunk(answer)' + FINISH)
                self.assertEqual((result['status'], code), ('unknown', 0))
        # 无请求号的工具通知仍属越界，不能因为对端没有索取权限就假定已获同意。
        for kind in ('tool_call', 'tool_call_update', 'agent_thought_chunk', 'available_commands_update'):
            with self.subTest(kind=kind):
                update = f'send(method="session/update",params=dict(sessionId="isolated-01",update=dict(sessionUpdate={kind!r})))\n'
                result, code = self.run_peer(PROMPT + update + 'chunk(answer)' + FINISH)
                self.assertEqual((result['status'], code), ('unknown', 0))

    def test_malformed_opinions_and_final_frames(self):
        """外来会话、错误随机数、额外字段或终态后才到的内容一概丢弃；不提取局部可用的 JSON。"""
        for body in [
            'chunk(answer, "another")',
            'chunk(answer.replace(nonce, "old"))',
            'chunk(answer.replace("true","1"))',
            'chunk(answer[:-1] + \',"approved":true}\')',
            'chunk(answer[:-1] + \',"empty":true}\')',
            'chunk("说明" + answer)',
            'chunk(answer * 12)',
            'chunk(answer)\nsend(id=4, result=dict(stopReason="end_turn"))',
            'chunk(answer)\nsend(id=3, result=dict(stopReason="cancelled"))',
            'chunk(answer)\nsend(id=3, result=dict(stopReason="end_turn"))',
        ]:
            with self.subTest(body=body):
                result, _ = self.run_peer(PROMPT + body + FINISH)
                self.assertEqual(result, dict(attemptId=result['attemptId'], status='unknown'))

    def test_revoked_at_release(self):
        """对端完成后、宿主接收前一刻撤销资格，必须丢弃完整候选，不能靠首次资格继续。"""
        def still_active(snapshot):
            """用临时工作区的生命期模拟宿主撤权；篡改回调副本也不能控制后续复核事实。"""
            eligible = snapshot['input']['kind'] == 'export'
            snapshot['input']['kind'] = 'login'
            return eligible and (not hasattr(self, 'cwd') or self.cwd.exists())

        result, code = self.run_peer(COMPLETE, permit=still_active)
        self.assertEqual(code, 0)
        self.assertEqual(result, dict(attemptId=result['attemptId'], status='denied'))

    def test_missing_terminal_and_timeout(self):
        """断管、半行、超限、超时以及给出终态后拒绝退出均丢弃，回收单个对端且不补发请求。"""
        for broken in [
            'chunk(answer)',
            'chunk(answer)\nsys.stdout.buffer.write(b\'{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}\')',
            'sys.stdout.buffer.write(b"x"*65537)',
            'sys.stdout.buffer.write(b"\\xff\\n")',
            'chunk(answer)\nsend(id=3, result=dict(stopReason="end_turn"))\nsys.exit(9)',
        ]:
            with self.subTest(broken=broken):
                result, _ = self.run_peer(PROMPT + broken)
                self.assertEqual(result['status'], 'unknown')
        for script in [PROMPT, COMPLETE]:
            with self.subTest(closing=script == COMPLETE):
                start = monotonic()
                result, code = self.run_peer(script + '\nimport time\ntime.sleep(5)', timeout=0.4)
                self.assertLess(monotonic() - start, 3)
                self.assertNotEqual(code, 0)
                self.assertEqual(result['status'], 'unknown')
