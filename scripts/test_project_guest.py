"""隔离客户程序的离线边界。只构造虚构身份和目录，绝不启动 Antigravity 或读取个人配置。"""
from hashlib import sha256
import json
from pathlib import Path
from subprocess import TimeoutExpired
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from . import project_guest as guest_host
from .project_guest import Guest, verify_binary, settings, AGENT
from .project_agy_host import Reviewer, result, question
from .project_agy_input import project
from .test_project_agy import packet


class GuestTests(unittest.TestCase):
    """先确认所有启动输入都来自空目录，再分别破坏工具限制和新建目录结构。"""

    def test_credentials_and_settings(self):
        """旧环境中的标记、凭据与命令路径不能被继承，程序参数不放随机号，跨范围不能携带旧资料。"""
        with TemporaryDirectory() as tmp, patch.dict('os.environ', dict(SAMPLE_TOKEN='不继承', PATH='旧程序')):
            root = Path(tmp).resolve()
            guest = Guest(root)
            self.assertFalse(any(guest.work.iterdir()))
            self.assertFalse({'SAMPLE_TOKEN', 'HTTP_PROXY', 'OPENAI_API_KEY'} & set(guest.env))
            self.assertNotIn('旧程序', guest.env['PATH'])
            self.assertEqual(guest.env['USERPROFILE'], str(root / 'home'))
            proof = guest.definition.read_text('utf-8')
            self.assertIn(guest.code, proof)
            self.assertIn('excludeDefaultComponents: true', proof)
            self.assertIn('tools: []', proof)
            self.assertIn(AGENT, guest.args())
            self.assertNotIn(guest.code, str(guest.args()))
            actual = json.loads(guest.setting.read_bytes())
            self.assertEqual(actual, settings())
            self.assertEqual(len(actual['permissions']['deny']), 7)
            guest.audit()
            guest.setting.write_text('{}', 'utf-8')
            with self.assertRaises(ValueError):
                guest.audit()

    def test_changes_and_bad_program(self):
        """同名程序、别处目录、可复用记忆或意外写入均不得成为一次干净的复核。"""
        with TemporaryDirectory() as tmp:
            guest = Guest(Path(tmp).resolve())
            guest.binary.write_bytes('非程序'.encode())
            with self.assertRaises(ValueError):
                verify_binary(guest.binary)
            (guest.work / '新文件').touch()
            with self.assertRaises(ValueError):
                guest.audit()
            with self.assertRaises(ValueError):
                Guest(Path(tmp).resolve())
        with TemporaryDirectory() as tmp:
            guest = Guest(Path(tmp).resolve())
            (guest.setting.parent / 'knowledge').mkdir()
            with self.assertRaises(ValueError):
                guest.audit()


class LaunchTests(unittest.TestCase):
    """以临时占位文本替代程序。进程、时钟和协议均在内存内运行，实际启动入口始终由测试替换。"""

    def setUp(self):
        """沿用真实目录、复制及摘要比对。先替换全部启动和传输入口，只允许本例的固定占位内容。"""
        self.job = self.enterContext(patch.object(guest_host, 'Job')).return_value.__enter__.return_value
        self.job.spawn.side_effect = self.spawn
        self.pipe = self.enterContext(patch.object(guest_host, 'Pipe'))
        self.enterContext(patch.object(guest_host, 'Conversation'))
        # 只在本次临时目录写入不具可执行格式的文本；全程不接触已安装客户端。
        self.binary = Path(self.enterContext(TemporaryDirectory())).resolve() / 'agy.exe'
        content = b'fictional program'
        self.binary.write_bytes(content)
        self.enterContext(patch.object(guest_host, 'DIGEST', sha256(content).hexdigest()))
        self.clock, self.steps = 0, []
        self.enterContext(patch.object(guest_host, 'monotonic', lambda: self.clock))

    def spawn(self, args, **options):
        """记录每条启动和输出处置。登录检查没有输出，其他预检只返回已知版本和本轮专用定义。"""
        stage = args[1]
        self.steps.append(stage)
        self.assertEqual(options.get('discard', False), stage == 'login')
        proc = Mock(returncode=0)
        proc.poll.return_value = 0
        proc.communicate.return_value = ({'--version': b'1.6.4', 'agents': AGENT.encode()}.get(stage), None)
        return proc

    def run_guest(self, current):
        """仅验证一次预检、进入和退出。业务帧交给原协议测试，此处确保关闭后仍复核授权与时间。"""
        with guest_host.launch(self.binary, current, 85):
            pass

    def test_revoke_between_checks(self):
        """任一预检结束即失效时都必须停在原步骤，尤其不能在版本查询后继续探测登录状态。"""
        stages = ['--version', 'login', 'agents']
        for after in range(1, 4):
            self.steps.clear()

            def current():
                """第 after 个虚构子进程成功后撤权，原先的许可不能用于下一次启动。"""
                if len(self.steps) >= after:
                    raise PermissionError

            with self.subTest(after=after), self.assertRaises(PermissionError):
                self.run_guest(current)
            self.assertEqual(self.steps, stages[:after])
        self.pipe.assert_not_called()

    def test_delayed_gate_and_final_gate(self):
        """模拟许可答复跨过绝对期限，分别覆盖首次启动、正式启动与退出后的签收。"""
        for after in (0, 3, 4):
            self.clock = 0
            self.steps.clear()

            def current():
                """审批端即使给出许可，只要答复耗尽原期限，仍不得推进或再次查询。"""
                self.assertLess(self.clock, 85)
                if len(self.steps) == after and (after < 4 or self.pipe.return_value.close.called):
                    self.clock = 85

            with self.subTest(after=after), self.assertRaisesRegex(ValueError, 'DEADLINE'):
                self.run_guest(current)
            self.assertEqual(len(self.steps), after)

    def test_replaced_copy_after_version(self):
        """在版本核验后换掉副本。不能先用新副本探测身份再到正式启动前才发现不一致。"""
        def current():
            """模拟阻塞核权期间的副本变更，仅触碰本例新建且从未执行的占位文件。"""
            if self.steps == ['--version']:
                self.job.spawn.call_args.args[0][0].write_bytes(b'changed')

        with self.assertRaisesRegex(ValueError, 'BINARY_CHANGED'):
            self.run_guest(current)
        self.assertEqual(self.steps, ['--version'])

    def test_revoked_while_waiting(self):
        """预检无输出时原地复核。撤权后只能终止及收尾，不得重启同一条命令或继续查登录。"""
        proc = Mock()
        proc.poll.return_value = None
        proc.communicate.side_effect = [TimeoutExpired('虚构', .25), (b'', None)]
        self.job.spawn.side_effect = None
        self.job.spawn.return_value = proc

        def current():
            """首次等待无响应即撤权，避免测试依赖真实计时。"""
            if proc.communicate.called:
                raise PermissionError

        with self.assertRaises(PermissionError):
            self.run_guest(current)
        self.job.spawn.assert_called_once()
        proc.kill.assert_called_once()
        self.pipe.assert_not_called()

    def test_wait_uses_original_deadline(self):
        """两次核权各耗十秒。第二次即耗尽本条预检时间，不得再次等待或联系宿主。"""
        proc = Mock()
        proc.poll.return_value = None
        proc.communicate.side_effect = [TimeoutExpired('虚构', .25), TimeoutExpired('虚构', .25), (b'', None)]
        self.job.spawn.side_effect = None
        self.job.spawn.return_value = proc

        def delayed():
            """只在第一条命令已开始时推进时钟，避免把启动前的核验计入子进程预算。"""
            if proc.communicate.called:
                self.clock += 10

        with self.assertRaisesRegex(ValueError, 'DEADLINE'):
            self.run_guest(delayed)
        self.assertEqual(self.clock, 20)
        self.assertEqual([c.kwargs['timeout'] for c in proc.communicate.call_args_list], [.25, .25, 1])
        self.job.spawn.assert_called_once()
        proc.kill.assert_called_once()

    def test_success_one_of_each(self):
        """正常预检不重复启动，登录输出仍丢弃且 ACP 只创建一条管道，全部退出后才返回。"""
        self.run_guest(lambda: None)
        self.assertEqual(self.steps, ['--version', 'login', 'agents', 'acp'])
        self.pipe.return_value.close.assert_called_once()


class AuthorizationTests(unittest.TestCase):
    """真实路径的未授权、混料和伪造答复只做拒绝验证，网络与 CLI 默认均不可达。"""

    def test_refuse(self):
        """数字 1 不是显式同意。缺失资格或程序身份时不能进入会话。"""
        for value in [False, 1, 'true', None]:
            with self.assertRaises(ValueError):
                Reviewer(Path('agy.exe'), authorized=value)

    def test_selected(self):
        """复核只携带重新构造的差异、测试和当前题号，本机随机配置号不在请求正文中。"""
        fixture = packet()
        nonce = 'a' * 24
        body = json.loads(question(project(fixture), nonce))
        self.assertEqual(set(body), {'question', 'nonce', 'patch', 'agreement', 'caseText', 'checks'})
        self.assertEqual(body['nonce'], nonce)
        for key in (fixture['attemptId'], fixture['input']['scopeId'], '前端', '模板.csv', 'a' * 64):
            self.assertNotIn(key, str(body))

    def test_current_turn(self):
        """只有当次配置、当次回合和两项布尔结论都吻合才能交给本机，保留明确的负面意见。"""
        nonce, code = 'd' * 24, 'A-' + 'e' * 24
        reply = dict(nonce=nonce, code=code, columns=True, empty=False)
        self.assertEqual(result(json.dumps(reply), nonce, code), dict(columns=True, empty=False))
        for values in [dict(columns=1), dict(nonce='other'), dict(code='old'), dict(approve=True), dict(empty=None)]:
            with self.assertRaises(ValueError):
                result(json.dumps({**reply, **values}), nonce, code)
