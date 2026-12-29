"""T07 漂移原件的离线协议检查。只在内存核对单题、完整回执与报告投影。"""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from . import w20_changes as changes


class ChangesTrial(TestCase):
    """线上步骤一律替换为内存对象，防止测试阶段触发预检、启动本机程序或发送问题。"""

    def setUp(self):
        """阻断外部能力，给每个测试建立独立的模拟单题计量、窗口和三张图片预期。"""
        for name in ('subprocess.Popen', 'socket.socket', 'scripts.project_live.selected'):
            self.enterContext(patch(name, side_effect=AssertionError('离线测试禁止访问外部')))
        self.prepare = self.enterContext(patch.object(changes.live, '_prepare'))
        self.transfer = self.enterContext(patch.object(changes.live, 'tracked_round'))
        self.target = changes.RelayConfig('不可访问', '本地', '占位', limit=1)
        # 窗口结果和传输按不同通道填写，进度末帧不等于收到的完整字节数。
        self.mode = 'w20-changes'
        self.begin = dict(begin=True, mode=self.mode, installed=True)
        self.row = dict(index=0, attempts=1, status=200, verified=True, requestBytes=81, responseBytes=306, elapsedMs=13)
        self.transport = dict(attempts=1, completed=1, http=[self.row])
        self.usage = dict(total_tokens=31)
        # 明确列出全部效果，不能和单独撤销、用户拒绝、两次成功写入共用预期。
        result = dict(写入=1, 命令=0, 回执=1, 失效=2, 重提新许可=True, 后续编辑保留=2, 旧待办失效=True,
                      原回合待核实=True, 下游未启动=1)
        images = ['实提议-待批写入-1280.png', '实提议-重提写入-1280.png', '实提议-反向失效-1280.png']
        self.window = dict(mode=self.mode, result=result, images=images, frames=2, bytes=78, extra=0)
        self.case = 'W17-' + '7' * 16
        self.prepare.return_value = SimpleNamespace(batch=SimpleNamespace(cases=(self.case,)),
                                                    relay=SimpleNamespace(report=self.transport))
        self.transfer.return_value = self.window, self.usage

    def test_one_answer(self):
        """仅在实装开始且确认用途后准备单题，保持原预留，输出白名单计数，不能拷贝配置、题号或额外字段。"""
        ticket = dict(reserved='本例预留号')
        exchange = Mock(side_effect=[self.begin, ticket])
        result = changes.run(self.mode, exchange, self.target)
        self.prepare.assert_called_once_with(self.target)
        self.transfer.assert_called_once_with(self.prepare.return_value, exchange, ticket)
        self.assertEqual([entry.args[0] for entry in exchange.call_args_list],
                         [dict(scenario='w20', mode=self.mode), dict(case=self.case)])
        self.assertEqual(result, dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=31,
                                      进度次数=2, 响应字节=306, 请求字节=81, 耗时毫秒=13, 费用=None, 额外窗口=0,
                                      结果=self.window['result'], 截图=self.window['images']))

    def test_routes(self):
        """未安装、错误角色、超额额度和冒用旧请求在原生预检前直接拒绝。"""
        for bad in [dict(begin=1), dict(installed=False), dict(mode='w20-drift'), dict(extra=True)]:
            with self.assertRaises(ValueError):
                changes.run(self.mode, Mock(return_value=dict(self.begin, **bad)), self.target)
        never = Mock(side_effect=AssertionError('不应接入任何窗口'))
        with self.assertRaises(ValueError):
            changes.run('w20-block-undo', never, self.target)
        with self.assertRaises(ValueError):
            changes.run(self.mode, never, changes.RelayConfig('不可访问', '本地', '占位', limit=2))
        self.prepare.assert_not_called()

    def test_wrong_action(self):
        """对照实物决定，单次执行和未知终态不可合并，缺少任一证据或错用真假值均阻断归档。"""
        for bad in [dict(回执=True), dict(命令=1), dict(写入=2), dict(失效=1), dict(原回合待核实=False),
                    dict(旧待办失效=False), dict(重提新许可=1), dict(下游未启动=0), dict(后续编辑保留=1), dict(结算='done')]:
            window = dict(self.window, result=dict(self.window['result'], **bad))
            with self.assertRaisesRegex(ValueError, 'SETTLEMENT'):
                changes._checked(self.mode, window, self.transport, self.usage)
        for bad in [dict(images=self.window['images'][1:]), dict(frames=0), dict(bytes=True), dict(bytes=307),
                    dict(extra=1), dict(mode='w20-drift'), dict(正文='不可归档')]:
            with self.assertRaises(ValueError):
                changes._checked(self.mode, dict(self.window, **bad), self.transport, self.usage)

    def test_distinct_transport(self):
        """必须是唯一经过验收的原生通道，缺字节数、真实用量或多次发送均不能通过。"""
        for bad in [dict(verified=False), dict(index=False), dict(attempts=True), dict(responseBytes=-1), dict(status=500)]:
            transport = dict(self.transport, http=[dict(self.row, **bad)])
            with self.assertRaises(ValueError):
                changes._checked(self.mode, self.window, transport, self.usage)
        for value in [{}, None, dict(total_tokens=0), dict(total_tokens=True)]:
            with self.assertRaises(ValueError):
                changes._checked(self.mode, self.window, self.transport, value)
        with self.assertRaises(ValueError):
            changes._checked(self.mode, self.window, dict(self.transport, http=[self.row, self.row]), self.usage)

    def test_no_retry(self):
        """外部投递失联时只返回原异常，不能再请求一次提议。"""
        self.transfer.side_effect = ValueError('TRACKING_LOST')
        exchange = Mock(side_effect=[self.begin, dict(reserved='本例预留号')])
        with self.assertRaisesRegex(ValueError, 'TRACKING_LOST'):
            changes.run(self.mode, exchange, self.target)
        self.assertEqual(exchange.call_count, 2)
        self.transfer.assert_called_once()
