"""R7 普通工作区简报的控制器边界。只用内存请求，绝不签发应用、原生进程或真实项目的资格。"""
import unittest
from unittest.mock import Mock

from . import w20
from . import win_accept as driver


class DeskBrief(unittest.TestCase):
    """同样查看甲乙项目时，普通工作区的本机事项与带开发提议的在途场景必须严格区分。"""

    def test_local(self):
        """两种构建阶段都只给本机简报一次独立控制帧，实装的开发待批组仍须独立授权。"""
        local = w20._case('brief-desk')
        self.assertEqual(local, ('brief-desk', 0, False))
        self.assertEqual(w20._case('w20-brief-live'), ('w20-brief-live', 0, True))
        for installed in (True, False):
            exchange = Mock(return_value=object())
            answer = driver._execute(local, exchange, None, None, candidate=installed)
            self.assertIs(answer, exchange.return_value)
            exchange.assert_called_once_with(dict(scenario='w20', mode='brief-desk'))

    def test_scope(self):
        """历史入口、非零负载、虚拟的真实目标和复核器不得混入。拒绝时不能误发任何控制帧。"""
        exchange = Mock(side_effect=AssertionError('不应启窗'))
        for count, live, target, reviewer in ((1, False, None, None), (False, False, None, None),
                                              (0, True, None, None), (0, False, object(), None),
                                              (0, False, None, object())):
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                driver._execute(('brief-desk', count, live), exchange, target, reviewer)
        exchange.assert_not_called()
        # 在检查本地临时目录和客户端之前直接拒绝，连测试工作区也无需建立。
        for stage, reopen in (('installed', False), ('stage', False), ('candidate', True)):
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                driver._session(w20._case('brief-desk'), stage, None, reopen=reopen)
