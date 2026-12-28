"""同窗上级控制器的离线反例。只验证分支、计量与原任务归属，不打开外部程序和本机凭据。"""
from unittest import TestCase
from unittest.mock import Mock, patch

from . import workbench_live as window


class WorkbenchTests(TestCase):
    """每例使用隔离替身，拦截任何意外的客户端启动、重复核验或个人资料读取。"""

    def setUp(self):
        """将定位、验证与传输设为显式拒绝，只有本例明确模拟的决定可进入控制器。"""
        self.enterContext(patch('subprocess.Popen', side_effect=AssertionError('不得启动')))
        self.prepare = self.enterContext(patch.object(window.live, '_prepare', side_effect=AssertionError('不得预检')))
        self.enterContext(patch.object(window, 'selected', side_effect=AssertionError('不得读凭据')))
        self.enterContext(patch('builtins.print'))

    def test_extra_flags(self):
        """真实复核和停止选择互斥，不能把多余参数理解为用户同意实测。"""
        self.assertEqual(window.main(['--verify', '--stop']), 2)

    def test_exit(self):
        """只用个人聊天后退出无需项目资格，不能为一个空白项目调用第三方。"""
        channel = Mock(return_value={'unused': True})
        self.assertEqual(window._run('manual', channel, None, None), dict(项目='未发起'))
        channel.assert_called_once_with(dict(scenario='workbench', mode='manual'))
        self.prepare.assert_not_called()

    def test_incomplete_click(self):
        """缺摘要或以数字冒充本人点击时，禁止进入程序预检。"""
        for accepted in (dict(begin=True, build='old'), dict(begin=1, build='a' * 64)):
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                window._run('manual', Mock(return_value=accepted), None, None)
        self.prepare.assert_not_called()

    def test_stop_needs_reopen(self):
        """丢失原尝试、重开失败和名额释放都不能宣称停止恢复完成，亦不补发。"""
        result = dict(bytes=1512, frames=1, unknown=1, reopened=True, call='started')
        for change in (dict(unknown=2), dict(reopened=1), dict(call='ended'), dict(bytes=True), dict(frames=0)):
            channel = Mock(return_value=dict(result, **change))
            with self.assertRaises(ValueError):
                window._stopped(channel, False)
            channel.assert_called_once_with(dict(stopped=True))

    def test_same_attempt_cannot_review(self):
        """即使开发返回结构合法也不能把原开发身份当成独立复核，拒绝前不得调用复核人。"""
        reviewer = Mock()
        with self.assertRaisesRegex(ValueError, 'HANDOFF'):
            window._review(Mock(), reviewer, dict(review=dict(attemptId='same')), dict(reserved='same'))
        reviewer.review.assert_not_called()
