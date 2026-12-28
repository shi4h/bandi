"""A10 离线核对。边界值只在内存中变更，原件重算只读仓内的本次脱敏记录。"""
import copy
import unittest
from unittest.mock import patch

from . import win_accept_budget as budget
from . import win_accept_report as report
from .test_win_accept_report import _nine


class BudgetTests(unittest.TestCase):
    """验证三档最大值、阈值边界、中转单列以及跨版本与缺证阻断。"""

    def test_confirmed_archive(self):
        """预算回执须从现有九份原件逐项复现，不能只验最终成功标志。"""
        result = budget.evaluate()
        saved = budget._parse(budget.EVIDENCE / 'p4-win-accept-state' / '性能预算.json')
        self.assertEqual(budget._standard(result), budget._standard(saved))
        self.assertTrue(result['本机达标'])
        idle, one, four = result['档位']
        self.assertNotIn('单列观察', idle)
        self.assertEqual(one['指标']['工作集MiB']['最大'], 698.265625)
        # 分别断言两个起点，避免把窗口接收后的显示时间偷换成包含原生处理的时间。
        self.assertEqual(four['指标']['提议到卡片显示毫秒']['最大'], 46)
        self.assertEqual(max(r['末块至显示约毫秒'] for r in four['单列观察']), 465)

    def test_maximum_and_equality(self):
        """三档每个限额均包含等号，任一轮的原始值超出极小量也不能靠取整或均值通过。"""
        for count, memory in ((0, 700), (1, 850), (4, 1300)):
            limits = dict(工作集MiB=memory, CPU百分比=15, 启动至草稿可见毫秒=1000, 逐字毫秒=25, 六字读回毫秒=60, 首击至同步毫秒=1100)
            if count:
                limits.update(排队至预留毫秒=50, 预留至启动毫秒=1000, 提议到卡片显示毫秒=100)
            measures = [(limits.copy(), dict(排队至完成显示毫秒=99000)) for _ in range(3)]
            self.assertTrue(budget._compare(count, measures)['达标'])
            for name in limits:
                # 仅中间一轮超线，另两轮归零。中转总耗时故意远超本机预算，必须始终独立列出。
                changed = copy.deepcopy(measures)
                changed[0][0][name] = changed[2][0][name] = 0
                changed[1][0][name] += 0.000001
                actual = budget._compare(count, changed)
                self.assertFalse(actual['达标'])
                self.assertFalse(actual['指标'][name]['达标'])

    def test_per_key_and_missing_round(self):
        """逐字取首字与后五字中最慢的一次。缺少轮次或任一指标时拒绝给出达标结论。"""
        row = _nine()[1]
        keys = row['结果']['window']['input']
        self.assertEqual(budget._measure(row, 1)[0]['逐字毫秒'], 12)
        keys.update(keysMs=[12, 2, 3, 4, 26, 6], readMs=53)
        measure = budget._measure(row, 1)
        self.assertEqual(measure[0]['逐字毫秒'], 26)
        with self.assertRaises(report.Invalid):
            budget._compare(1, [measure, measure])
        del measure[0]['逐字毫秒']
        with self.assertRaises(report.Invalid):
            budget._compare(1, [measure] * 3)

    def test_summary_spoof(self):
        """人为调低汇总、把数字换成真值或替换全部九份来源均不能得到本次结论。"""
        original = budget._parse
        for change in ('工作集', '真值'):
            def spoof(path):
                """只在读取汇总时构造反例，不回写任何证据。"""
                data = original(path)
                if path.name == '三轮负载.json':
                    if change == '工作集':
                        data['档位'][2]['进程']['近时点合计']['工作集MiB']['最大'] = 1
                    else:
                        data['有效'] = 1
                return data

            with patch.object(budget, '_parse', side_effect=spoof), self.assertRaises(report.Invalid):
                budget.evaluate()
        rows = _nine()
        with patch.object(report, '_read', side_effect=rows), self.assertRaises(report.Invalid):
            budget.evaluate()

    def test_wrong_original(self):
        """安装前清单、产品登记及包摘要分别绑定。相同版本号或另一件同名安装均不能复用。"""
        proof = report._read(budget.EVIDENCE / 'p4-win-accept' / 'a09-01-0' / 'result.json')['原件']
        for field in ('构建', '包', '清单', '安装'):
            changed = copy.deepcopy(proof)
            if field == '安装':
                changed[field]['文件数'] += 1
            else:
                changed[field] = 'b' * 64
            with self.assertRaises(report.Invalid):
                budget._candidate(budget.EVIDENCE, changed)


if __name__ == '__main__':
    unittest.main()
