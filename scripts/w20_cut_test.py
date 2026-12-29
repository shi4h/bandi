"""T12 断点协议反例。只使用内存替身，真实服务断点和本机命令由独立离线子进程测试核实。"""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from . import w20_cut as cut


def sample(index):
    """按索引独立列出三个断点的预期窗口证据，禁止从被测代码读取预设结果来证明其自身正确。"""
    width = [1440, 1280, 1024][index]
    mode = ['w20-cut-before', 'w20-cut-during', 'w20-cut-after'][index]
    marks = [['写入', '批准未领取'], ['写入', '启动'], ['写入', '启动', '正常退出']][index]
    result = dict(宽度=width, 中断时='已授权' if not index else '已领取', 重开='待核实' if index else '已失效',
                  观察=marks, 写入=1, 命令回执=0, 旧待办失效=True, 旧决定被拒=True, 原回合待核实=True,
                  重开新增执行=0, 取消退出保留原窗=True)
    # 中途断开要求独立确认检查器未遗留，退出后断开要求已观察到真实成功，二者不可互换。
    if index == 1:
        result.update(输入写完未关闭=True, 失联后检查器已退出=True)
    images = [f'实提议-待批写入-{width}.png', f'实提议-重开核对-{width}.png']
    return dict(mode=mode, result=result, images=images, extra=0, frames=2, bytes=121)


class CutTrial(TestCase):
    """只检查原生宿主与重开控制器之间的边界，样本不代表实传或实装结论。"""

    def setUp(self):
        """主动封住进程、网络与本机选择。用明确单题回包区分错组、错证及计量未知。"""
        for name in ('socket.socket', 'subprocess.Popen', 'scripts.project_live.selected'):
            self.enterContext(patch(name, side_effect=AssertionError('禁止外部访问')))
        self.prepare = self.enterContext(patch.object(cut.live, '_prepare'))
        self.send = self.enterContext(patch.object(cut.live, 'tracked_round'))
        self.target = cut.RelayConfig('虚构', '本机占位', '不可使用', limit=1)
        self.receipt = dict(reserved=str(uuid4()))
        self.case = 'W17-' + '1' * 16
        # 真实接收字节大于最后一帧抽样，禁止把进度值当成最终流量或用量。
        self.row = dict(index=0, attempts=1, status=200, verified=True, requestBytes=90, responseBytes=310, elapsedMs=17)
        self.report = dict(http=[self.row], attempts=1, completed=1)
        self.usage = dict(total_tokens=7)
        self.prepare.return_value = SimpleNamespace(batch=SimpleNamespace(cases=(self.case,)),
                                                    relay=SimpleNamespace(report=self.report))

    def test_single_delivery(self):
        """三组分别仅核验和投递一次。重开不得重新进入提议，记录不得包含请求号或传输原文。"""
        for index in range(3):
            frame = sample(index)
            mode = frame['mode']
            exchange = Mock(side_effect=[dict(begin=True, mode=mode, installed=True), self.receipt])
            self.prepare.reset_mock()
            self.send.reset_mock()
            self.send.return_value = frame, self.usage
            result = cut.run(mode, exchange, self.target)
            self.prepare.assert_called_once_with(self.target)
            self.send.assert_called_once_with(self.prepare.return_value, exchange, self.receipt)
            # 控制层只允许一个新题，归档严格约束为固定字段和原实报数据。
            self.assertEqual([call.args[0] for call in exchange.call_args_list],
                             [dict(scenario='w20', mode=mode), dict(case=self.case)])
            self.assertEqual(result, dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头',
                                          请求=1, 开发用量=7, 进度次数=2, 响应字节=310, 请求字节=90, 耗时毫秒=17,
                                          费用=None, 额外窗口=0, 结果=frame['result'], 截图=frame['images']))

    def test_route(self):
        """未经安装核对的握手、原合成角色及额外额度必须在取得预检资格前被拒。"""
        mode = 'w20-cut-before'
        accepted = dict(begin=True, mode=mode, installed=True)
        for bad in [dict(accepted, begin=1), dict(accepted, mode='w20-cut-after'),
                    dict(accepted, installed=False), dict(accepted, simulate=True)]:
            with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
                cut.run(mode, Mock(return_value=bad), self.target)
        start = Mock(side_effect=AssertionError('不许开窗'))
        with self.assertRaisesRegex(ValueError, 'WINDOW_SCOPE'):
            cut.run('w20-recovery', start, self.target)
        with self.assertRaisesRegex(ValueError, 'RELAY_LIMIT'):
            cut.run(mode, start, cut.RelayConfig('虚构', '本机占位', '不可使用', limit=2))
        self.prepare.assert_not_called()
        self.send.assert_not_called()

    def test_recovery(self):
        """旧探针、缺回收证据、重复执行、错误断点或补写命令回执均不能当作恢复成功。"""
        frame = sample(1)
        mode = frame['mode']
        for change in [dict(观察=['写入', '启动', '空输入退出']), dict(失联后检查器已退出=False), dict(输入写完未关闭=1),
                       dict(命令回执=1), dict(重开='已失效'), dict(重开新增执行=1), dict(原回合待核实=False),
                       dict(旧决定被拒=False), dict(写入=True), dict(旧待办失效=False)]:
            with self.assertRaisesRegex(ValueError, 'SETTLEMENT'):
                cut._checked(mode, dict(frame, result=dict(frame['result'], **change)), self.report, self.usage)
        for bad in [sample(0), sample(2), dict(frame, images=sample(0)['images']), dict(frame, extra=1), dict(frame, other=0)]:
            with self.assertRaises(ValueError):
                cut._checked(mode, bad, self.report, self.usage)

    def test_no_replay(self):
        """已领取后失联无法确认，不允许重复询问或静默重试。"""
        mode = 'w20-cut-after'
        exchange = Mock(side_effect=[dict(begin=True, mode=mode, installed=True), self.receipt])
        self.send.side_effect = ValueError('TRACKING_LOST')
        with self.assertRaisesRegex(ValueError, 'TRACKING_LOST'):
            cut.run(mode, exchange, self.target)
        self.assertEqual(exchange.call_count, 2)
        self.send.assert_called_once()

    def test_meter(self):
        """拒绝未知用量、重发、未验证或错误的进度与字节数，不能用真假值伪装计量。"""
        frame = sample(2)
        mode = frame['mode']
        for change in [dict(index=False), dict(attempts=2), dict(status=403), dict(verified=False), dict(responseBytes=0)]:
            with self.assertRaises(ValueError):
                cut._checked(mode, frame, dict(self.report, http=[dict(self.row, **change)]), self.usage)
        for tokens in [True, 0, None, -1]:
            with self.assertRaises(ValueError):
                cut._checked(mode, frame, self.report, dict(total_tokens=tokens))
        for change in [dict(bytes=311), dict(bytes=0), dict(frames=True), dict(frames=33)]:
            with self.assertRaisesRegex(ValueError, 'PROGRESS'):
                cut._checked(mode, dict(frame, **change), self.report, self.usage)
