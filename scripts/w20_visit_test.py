"""只在内存测试单题核验。不创建中转、客户端、项目管道、工作区或数据库。"""
from unittest import TestCase

from .w20_visit import _checked, run


def _sample():
    """返回独立构造的三份核验输入，最后一个进度小于传输总量，确保计量不借进度估算。"""
    result = dict(场景='T14', 原申请=1, 核对次数=7, 新印记=6, 目录返回保持=True, 换任交付不变=True, 离开拒绝读取=True,
                  独立拒绝=1, 任务尝试=1, 开发结算='已停止', 写入=0, 命令=0, 复核=0, 额外窗口=0)
    images = ['T14-换任待批-1280.png', 'T14-重入原申请-1280.png']
    frame = dict(settled='stopped', frames=3, bytes=1100, visit=result, images=images, extra=0)
    row = dict(index=0, attempts=1, status=200, verified=True, requestBytes=785, responseBytes=2500, elapsedMs=299)
    return frame, dict(attempts=1, completed=1, http=[row]), dict(total_tokens=124)


class VisitTest(TestCase):
    def test_single(self):
        """只承认一份停止回执和一次已验证的成功响应，费用未知及两图次序都须保留。"""
        frame, transport, usage = _sample()
        result = _checked(frame, transport, usage)
        self.assertEqual(result, dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1,
                                      开发用量=124, 进度次数=3, 请求字节=785, 响应字节=2500, 耗时毫秒=299, 费用=None,
                                      额外窗口=0, 结果=frame['visit'], 截图=frame['images']))

    def test_wrong_transport(self):
        """对原窗、交付结算、传输、HTTP 和计量分别单项打乱。真假混用、错用途、时序或双投均不得出具报告。"""
        changes = [
            dict(settled='done', frames=33, bytes=2501, extra=1, images=list(reversed(_sample()[0]['images'])), other=0),
            dict(场景='T15', 开发结算='待核实', 任务尝试=2, 核对次数=6, 新印记=7, 写入=1, 复核=1, 额外窗口=False),
            dict(attempts=True, completed=0, http=_sample()[1]['http'] * 2),
            dict(index=False, status=201, attempts=2, verified=1, requestBytes=65537, responseBytes=4194305, elapsedMs=298),
            dict(total_tokens=True)]
        for position, cases in enumerate(changes):
            for key, wrong in cases.items():
                frame, transport, usage = _sample()
                layer = (frame, frame['visit'], transport, transport['http'][0], usage)[position]
                layer[key] = wrong
                self.assertRaises(ValueError, _checked, frame, transport, usage)
                # 删除确实需要的字段后仍应在报告边界拒绝，不能用默认值凑出一份成功回执。
                if key != 'other':
                    del layer[key]
                    self.assertRaises(ValueError, _checked, frame, transport, usage)

    def test_no_target(self):
        """缺少唯一合法目标时在握手前拒绝。只给列表追加方法，绝无外部运行入口。"""
        seen = []
        self.assertRaises(ValueError, run, seen.append, None)
        self.assertEqual(seen, [])
