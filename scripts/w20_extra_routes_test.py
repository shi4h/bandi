"""实装交接、拒测与主聊天补测只验证控制帧和阶段边界。测试不获取目标、不启进程、不读用户配置。"""
import unittest
from unittest.mock import Mock, patch

from . import w20, w20_desk_refusal, w20_review_drift
from . import win_accept as driver


CROSS = ('h-cross-10', 'h-cross-100', 'h-cross-1000')
DRIFT = 'w20-review-drift'
TIMING = 'w20-review-time'
REFUSAL = ('w20-refusal-keep', 'w20-refusal-undo', 'w20-refusal-command')
DIRECT = ('qchat-one', 'qchat-two')
UNDO = ('w20-desk-undo', 'w20-desk-decline')


class ExtraRoutes(unittest.TestCase):
    """个人历史、双仓复核的取权入口分开验证，防止用预演或其他用途的接收帧代替。"""

    def test_known_modes(self):
        """只认名录内的完整档位和实装复核组，虚构的历史条数不由调用者动态带进控制器。"""
        for name in (*CROSS, DRIFT, TIMING, *UNDO, *REFUSAL, *DIRECT, 'org-expire', 'export-expire'):
            self.assertEqual(w20._case(name), (name, 0, True))
        for name in ('h-cross-010', 'h-cross-11', 'h-cross-10000', DRIFT + '-local'):
            with self.assertRaisesRegex(ValueError, 'UNKNOWN_CASE'):
                w20._case(name)
        # 即便用户在外层添加预演前缀，也不允许复核组先创建目录或加载目标。
        for case in (DRIFT, TIMING, *UNDO, *REFUSAL, *DIRECT, 'export-expire'):
            with self.assertRaisesRegex(ValueError, 'STAGE_OFFLINE'):
                w20.main(['stage-' + case])

    def test_history_frames(self):
        """三档均只签发原角色对应的一次窗口请求，预演与实装各用对应阶段，目标与复核器不下传。"""
        for mode in (*CROSS, 'org-expire'):
            for installed in (True, False):
                exchange = Mock(return_value=object())
                result = driver._execute((mode, 0, installed), exchange, None, None, candidate=installed)
                self.assertIs(result, exchange.return_value)
                exchange.assert_called_once_with(dict(scenario='w20', mode=mode))

    def test_refuse_crossed_history(self):
        """同值非布尔标记、另一阶段、借入的项目客户端或占用名额一律拦在创建窗口前。"""
        exchange = Mock(side_effect=AssertionError('错误签发控制帧'))
        for installed, live, count, target, reviewer in (
                (False, True, 0, None, None), (True, False, 0, None, None), (1, 1, 0, None, None),
                (True, True, False, None, None), (True, True, 1, None, None),
                (True, True, 0, object(), None), (True, True, 0, None, object())):
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                driver._execute((CROSS[0], count, live), exchange, target, reviewer, candidate=installed)
        exchange.assert_not_called()

    def test_drift_route(self):
        """仅实装的正式交接走一次专用复核代理。目标用不可解释占位，不接入任何第三方。"""
        target, exchange = object(), Mock(side_effect=AssertionError('不得直接调用'))
        with patch.object(w20_review_drift, 'run', return_value=object()) as run:
            result = driver._execute(w20._case(DRIFT), exchange, target, None, candidate=True)
            self.assertIs(result, run.return_value)
            # 控制器不能借普通候选目录、伪造名额或额外复核器创建第二个复核回合。
            for installed, live, count, reviewer in ((False, True, 0, None), (True, False, 0, None),
                                                      (True, True, False, None), (True, True, 0, object())):
                with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                    driver._execute((DRIFT, count, live), exchange, target, reviewer, candidate=installed)
            run.assert_called_once_with(exchange, target)

    def test_review_time(self):
        """计时也必须是独立实装。只交一次匿名控制器，不启动模型，不得用旧预演或另一复核器产生记录。"""
        exchange, target = Mock(side_effect=AssertionError('禁止在路由层取回执')), object()
        with patch('scripts.w20_review_time.run', return_value=object()) as run:
            result = driver._execute(w20._case(TIMING), exchange, target, None, candidate=True)
            self.assertIs(result, run.return_value)
            # 一处阶段、名额、用途和复核器变化均在进入真实流程前拒绝。
            for installed, live, count, reviewer in ((False, True, 0, None), (True, False, 0, None),
                                                      (1, True, 0, None), (True, True, False, None),
                                                      (True, True, 1, None), (True, True, 0, object())):
                with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                    driver._execute((TIMING, count, live), exchange, target, reviewer, candidate=installed)
            run.assert_called_once_with(exchange, target)

    def test_refusal_target(self):
        """每个拒测分支只把本次单题目标交给自己的控制器，不能混入复核器或伪装真实阶段。"""
        exchange, target = Mock(side_effect=AssertionError('不应直接调用')), object()
        for mode in REFUSAL:
            with patch.object(w20_desk_refusal, 'run', return_value=object()) as run:
                result = driver._execute((mode, 0, True), exchange, target, None, candidate=True)
                self.assertIs(result, run.return_value)
                # 只允许一个确切的实装申请，布尔名额和整数真值都不是受控启动。
                for installed, live, count, reviewer in ((True, 1, 0, None), (1, True, 0, None),
                                                         (True, True, False, None), (True, True, 0, object())):
                    with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                        driver._execute((mode, count, live), exchange, target, reviewer, candidate=installed)
                run.assert_called_once_with(mode, exchange, target)

    def test_task_then_chat(self):
        """主输入框实题不能经项目投递端或队列环回，额外名额、目标和其他阶段均不得用来启动。"""
        for mode in DIRECT:
            exchange = Mock(return_value=object())
            result = driver._execute((mode, 0, True), exchange, None, None, candidate=True)
            self.assertIs(result, exchange.return_value)
            # 保留原 qone、qtwo 的环回路径，只新增实际主聊天的独立强校验入口。
            for stage, count, live, target, reviewer in ((False, 0, False, None, None), (1, 0, True, None, None),
                                                        (True, False, True, None, None), (True, 0, 1, None, None),
                                                        (True, 0, True, object(), None), (True, 0, True, None, object())):
                with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                    driver._execute((mode, count, live), exchange, target, reviewer, candidate=stage)
            exchange.assert_called_once_with(dict(scenario='w20', mode=mode))

    def test_ordinary_desk(self):
        """普通工作区目录、拆单和恢复核对只在已装程序触发一次空通道，既不能取得外发能力，也不许从旧库开始。"""
        for mode in ('desk-order', 'desk-inbox', 'desk-roots', 'desk-split'):
            exchange = Mock(return_value=object())
            self.assertEqual(w20._case(mode), (mode, 0, False))
            with self.assertRaisesRegex(ValueError, 'INSTALLED_ONLY'):
                w20.main(['stage-' + mode])
            driver._execute((mode, 0, False), exchange, None, None, candidate=True)
            # 先于普通运行时、复核器与目录签发检查。数字伪布尔、借用真实目标以及已有库均须阻断。
            for live, count, target in ((0, 0, None), (True, 0, None), (False, False, None), (False, 0, object())):
                with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                    driver._execute((mode, count, live), exchange, target, None, candidate=True)
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                driver._session((mode, 0, False), 'candidate', None, reopen=True)
            exchange.assert_called_once_with(dict(scenario='w20', mode=mode))

    def test_reject_before_runtime(self):
        """直接从内部误调时，也要在获取客户端与第三方之前阻断旧版、重开、预演真发和伪造档位。"""
        with patch.object(driver.bench, '_runtime', side_effect=AssertionError('禁止获取运行时')), \
                patch.object(driver, 'selected', side_effect=AssertionError('禁止选择目标')):
            for mode in (*CROSS, DRIFT, TIMING, *UNDO, *REFUSAL, *DIRECT, 'org-expire', 'export-expire'):
                for stage, count, live, reopen in (('installed', 0, True, False), ('candidate', 0, True, True),
                                                    ('candidate-stage', 0, True, False), ('candidate', 0, False, False),
                                                    ('candidate', False, True, False), ('candidate', 1, True, False)):
                    with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                        driver._session((mode, count, live), stage, None, reopen=reopen)
