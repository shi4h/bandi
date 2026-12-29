"""T05 普通工作区的协议边界。仅收发内存对象，不启动窗口、原生进程或环回监听。"""
from copy import deepcopy
import unittest
from unittest.mock import Mock, patch

from . import test_w20_loop as samples
from . import w20_delivery as delivery
from . import w20_loop as loop


def outcome():
    """返回测试内存中的最小完整证明。开发进度与 B 四验一答分开，不给复核动作或额外补题留入口。"""
    rows = [dict(用途=stage, 耗时毫秒=10, 请求字节=300, 响应字节=700, 实报Token=None, 费用=None)
            for stage in ['verify'] * 4 + ['ask']]
    report = dict(操作='脚本代点', 开发='测试失败', 写入=1, 命令启动=1, 退出码=1, 审批=2, 已用额度=1, 依赖复核='已暂停',
                  复核调用=0, 无关任务='已完成', 等待名额=True, 最终占用=0, 自动补发=0, 模拟事件=0, 新增任职=1, 新增目录=0,
                  确认版本=2, 旧许可复用=0, 新版执行=0, 实传=rows,
                  截图=['T05-附加条件-1440.png', 'T05-命令失败-1280.png', 'T05-无关任务完成-1024.png', 'T05-确认变更-1280.png'])
    return dict(settled='failed', frames=1, bytes=50, report=report)


class FailDeskTests(unittest.TestCase):
    """仅运行无副作用的协议与合成收件断言，限制复核、外发、临时配置及非本人选择的命令。"""

    def setUp(self):
        """若测试越界取得客户端或创建连接，立即失败，禁止回落到真实收件人。"""
        self.enterContext(patch('socket.socket', side_effect=AssertionError('禁止联网')))
        self.enterContext(patch.object(delivery, '_review', side_effect=AssertionError('禁止复核')))
        self.link = Mock(side_effect=AssertionError('不应发生下一次交接'))

    def test_local(self):
        """预检只准四证之后接受一条严格 B1 题，错号、附加材料、额外文案和再投均拒绝。"""
        cases = loop._Cases('w20-preflight-fail')
        tag = 'STEP-B1-0123456789AB'
        body = '虚构核对 ' + tag + '。虚构订单页翻页时保留筛选。请用“保留”说明筛选条件的处理。 请先逐字写题号，然后仅写简短结论。'
        with self.assertRaises(ValueError):
            cases.answer(samples._message(body, []))
        samples.LoopTests._verify(self, cases)
        for text, excerpts in ((body, ['虚构资料']), (body.replace('B1', 'A1'), []), (body + '再答一项。', [])):
            with self.assertRaises(ValueError):
                cases.answer(samples._message(text, excerpts))
        self.assertEqual(cases.answer(samples._message(body, [])), dict(text=tag + ' 保留', citations=[]))
        with self.assertRaisesRegex(ValueError, 'LOOP_LIMIT'):
            cases.answer(samples._message(body, []))

    def test_manual_failure(self):
        """本人界面计算出的失败不能冒充拒绝或已交接，旧决定保持原有字段与语义。"""
        data = dict(settled='failed', frames=1, bytes=50)
        result, details = delivery.finish_manual(self.link, data, {})
        self.assertEqual((result, details), (data, dict(开发='测试失败', 独立复核='unused', 复核用量=[])))
        with self.assertRaises(ValueError):
            delivery.finish_manual(self.link, dict(data, review='unused'), {})
        old = dict(data, settled='stopped')
        self.assertEqual(delivery.finish_manual(self.link, old, {})[1]['本人决定'], 'stopped')

    def test_report(self):
        """只有经核实的独立进程失败与 B 收件可同时通过。回执字段、次数或版本缺一不可。"""
        def verify(row):
            """使用实装专用协议在本机反验，不启动任何驱动；错误必须在服务调用前抛出。"""
            return delivery.finish_manual(self.link, row, {}, exercise='w20-desk-fail')
        ready = outcome()
        self.assertEqual(verify(ready)[1], ready['report'])
        for key, wrong in [('复核调用', 1), ('等待名额', 1), ('退出码', 0), ('新版执行', 1), ('截图', []), ('实传', [])]:
            with self.assertRaises(ValueError):
                verify(dict(ready, report={**ready['report'], key: wrong}))
        # 未知 Token 必须保持空值。不要把占位 0、假值或合成回执纳入真实计量。
        for key, wrong in [('实报Token', 0), ('用途', 'ask'), ('费用', 0), ('耗时毫秒', False)]:
            bad = deepcopy(ready)
            bad['report']['实传'][0][key] = wrong
            with self.assertRaises(ValueError):
                verify(bad)
        with self.assertRaises(ValueError):
            verify(dict(ready, manualReview={}))
        self.link.assert_not_called()
