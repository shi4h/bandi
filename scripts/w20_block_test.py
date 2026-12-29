"""表头单题的内存协议反例。只验证每项窗口决定、唯一传输和失联路径，不启动客户端或读任何本机选择。"""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from . import w20_block as block


class BlockTrial(TestCase):
    """每项测试独立替换原生入口，便于识别重复领取、错场景接收或把反向操作误报为通过。"""

    def setUp(self):
        """封住进程、网络及配置访问。使用一次性内存替身，仅测协议，不为本机联调提供任何可选回包。"""
        for name in ('subprocess.Popen', 'socket.socket', 'scripts.project_live.selected'):
            self.enterContext(patch(name, side_effect=AssertionError('本组不允许外部访问')))
        self.prepare = self.enterContext(patch.object(block.live, '_prepare'))
        self.transfer = self.enterContext(patch.object(block.live, 'tracked_round'))
        self.target = block.RelayConfig('不可访问', '虚构', '占位', limit=1)
        self.reserved = dict(reserved=str(uuid4()))
        # 故意让抽样字节数小于完整流。检验不把最后进度当成完整流或模型用量。
        self.case = 'W17-' + '1' * 16
        self.row = dict(index=0, status=200, attempts=1, verified=True, requestBytes=90, responseBytes=300, elapsedMs=8)
        self.report = dict(attempts=1, completed=1, http=[self.row])
        self.usage = dict(total_tokens=7)
        self.prepare.return_value = SimpleNamespace(batch=SimpleNamespace(cases=(self.case,)),
                                                    relay=SimpleNamespace(report=self.report))

    def window(self, mode):
        """为指定模式单独填写预期效果，避免依赖被测代码的默认值掩盖审批分支串用。"""
        names = {'w20-block-write': '拒绝写入', 'w20-block-test': '拒绝测试', 'w20-block-undo': '单独撤销'}
        if mode == 'w20-block-undo':
            result = dict(写入=2, 命令=0, 回执=2, 独立反向许可=True, 原操作及时间可查=True, 原备注保留=True,
                          并发批准请求=4, 原回合待核实=True)
        else:
            n = int(mode == 'w20-block-test')
            result = dict(写入=n, 命令=0, 拒绝=1, 回执=n, 结算='stopped', 旧待办失效=True, 重交冲突=True, 并发批准请求=n * 2)
        if mode == 'w20-block-test':
            # 只有拒测路径已经执行正向写入，能在未提请测试前核实同号和原回执。
            result['同号核验'] = dict(同号重读=True, 同号异义拒绝=True, 写入=1, 命令=0, 允许=1, 已领取=1, 回执=1)
        return dict(mode=mode, frames=2, bytes=100, result=result, extra=0,
                    images=['实提议-待批写入-1280.png', '实提议-' + names[mode] + '-1280.png'])

    def test_one_real_round_contract(self):
        """每个独立场景都只允许一次预检与一次传输，结果只包含脱敏计数、固定图名和空费用。"""
        for mode in ('w20-block-write', 'w20-block-test', 'w20-block-undo'):
            self.prepare.reset_mock()
            self.transfer.reset_mock()
            first = dict(begin=True, mode=mode, installed=True)
            exchange = Mock(side_effect=[first, self.reserved])
            window = self.window(mode)
            self.transfer.return_value = window, self.usage
            result = block.run(mode, exchange, self.target)
            self.prepare.assert_called_once_with(self.target)
            self.transfer.assert_called_once_with(self.prepare.return_value, exchange, self.reserved)
            self.assertEqual([frame.args[0] for frame in exchange.call_args_list],
                             [dict(scenario='w20', mode=mode), dict(case=self.case)])
            # 原始预留、题号、地址或任意回包不能跟随统计透出。
            self.assertEqual(result, dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1,
                                          开发用量=7, 进度次数=2, 响应字节=300, 请求字节=90, 耗时毫秒=8, 费用=None,
                                          额外窗口=0, 结果=window['result'], 截图=window['images']))

    def test_scope(self):
        """合成提议、错路由、未安装、额外字段和非单题配置均须在预检前阻断。"""
        mode = 'w20-block-test'
        first = dict(begin=True, mode=mode, installed=True)
        for bad in [dict(first, installed=False), dict(first, mode='w20-block-write'),
                    dict(first, begin=1), dict(first, allowed=True)]:
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                block.run(mode, Mock(return_value=bad), self.target)
        # 未授权的模式或批量额度甚至不能开启工作台。
        start = Mock(side_effect=AssertionError('不得开窗'))
        with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
            block.run('w20-deny-write', start, self.target)
        with self.assertRaisesRegex(ValueError, 'RELAY_LIMIT'):
            block.run(mode, start, block.RelayConfig('不可访问', '虚构', '占位', limit=2))
        self.prepare.assert_not_called()
        self.transfer.assert_not_called()

    def test_request_identity(self):
        """不同申请竞争获准一次并不足以通过。缺少同号冲突、真假值冒充计数或第二次生效都拒绝。"""
        mode = 'w20-block-test'
        window = self.window(mode)
        proof = window['result']['同号核验']
        for bad in [None, {}, dict(proof, 同号重读=1), dict(proof, 同号异义拒绝=False),
                    dict(proof, 写入=2), dict(proof, 已领取=True), dict(proof, 回执=2)]:
            altered = dict(window, result=dict(window['result'], 同号核验=bad))
            with self.assertRaisesRegex(ValueError, 'SETTLEMENT'):
                block._checked(mode, altered, self.report, self.usage)

    def test_effect(self):
        """不能把成功的反向写入当作已测或用户拒绝。多余窗口、伪造图名与错号的动作回执也不能归档。"""
        mode = 'w20-block-undo'
        actual = self.window(mode)
        for change in [dict(原回合待核实=False), dict(原备注保留=1), dict(命令=1), dict(回执=1), dict(结算='done')]:
            with self.assertRaisesRegex(ValueError, 'SETTLEMENT'):
                block._checked(mode, dict(actual, result=dict(actual['result'], **change)), self.report, self.usage)
        for change in [dict(mode='w20-block-write'), dict(extra=1), dict(images=['未知.png']), dict(secret=True),
                       dict(frames=True), dict(frames=33), dict(bytes=301)]:
            with self.assertRaises(ValueError):
                block._checked(mode, dict(actual, **change), self.report, self.usage)

    def test_no_retry(self):
        """原生核验之后失去回执仅保留失败，禁止用另一题或默认结算代替这次不明尝试。"""
        mode = 'w20-block-write'
        exchange = Mock(side_effect=[dict(begin=True, mode=mode, installed=True), self.reserved])
        self.transfer.side_effect = ValueError('TRACKING_LOST')
        with self.assertRaisesRegex(ValueError, 'TRACKING_LOST'):
            block.run(mode, exchange, self.target)
        self.assertEqual(exchange.call_count, 2)
        self.transfer.assert_called_once()

    def test_meter(self):
        """未知、未核验或重复响应均不能生成已核实的单题记录；禁止把空用量替换成零。"""
        mode = 'w20-block-test'
        for changes in [dict(status=401), dict(verified=False), dict(attempts=2), dict(requestBytes=True),
                        dict(index=False), dict(attempts=True)]:
            report = dict(self.report, http=[dict(self.row, **changes)])
            with self.assertRaises(ValueError):
                block._checked(mode, self.window(mode), report, self.usage)
        for n in [0, None, True, -1]:
            with self.assertRaises(ValueError):
                block._checked(mode, self.window(mode), self.report, dict(total_tokens=n))
