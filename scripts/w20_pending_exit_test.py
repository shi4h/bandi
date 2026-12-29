"""仅用内存反例核对待批退出的本机证据，不调用原生程序或中转。"""
from unittest import TestCase

from .w20_pending_exit import _checked, run


def _sample():
    """模拟已收到单题且未作业务决定的三份证据，进度不等于完整响应，费用仍未知。"""
    result = dict(场景='T12', 原申请=1, 关闭面板后待批=1, 取消退出=1, 未保存提示=1, 取消后原稿保留=True, 明确退出=1,
                  同库冷启=1, 重开失效=1, 自然过期=False, 旧入口='已失效', 原印记更换=True, 旧决定提交=0,
                  开发结算='未收到', 未决尝试=1, 保留占用=1, 批准=0, 拒绝=0, 写入=0, 命令=0, 复核=0, 重开新增投递=0)
    images = ['T12-取消退出仍待批-1280.png', 'T12-重开原申请失效-1280.png']
    frame = dict(frames=2, bytes=113, pending=result, images=images, extra=0)
    row = dict(index=0, attempts=1, status=200, verified=True, requestBytes=785, responseBytes=2020, elapsedMs=149)
    return frame, dict(attempts=1, completed=1, http=[row]), dict(total_tokens=203)


class PendingExitTest(TestCase):
    def test_single(self):
        """依照已完成的唯一投递计量，不因退出推断停止或另一份消费。"""
        frame, transport, usage = _sample()
        self.assertEqual(_checked(frame, transport, usage),
                         dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1, 开发用量=203,
                              进度次数=2, 请求字节=785, 响应字节=2020, 耗时毫秒=149, 费用=None, 额外窗口=0,
                              结果=frame['pending'], 截图=frame['images']))

    def test_rejected(self):
        """每次仅改变一项，区分自然过期、撤权、已停止、误触审批、重复传输、计量不全和缺失的对照图。"""
        changes = [
            dict(settled='stopped', frames=33, bytes=2021, images=list(reversed(_sample()[0]['images'])), extra=1),
            dict(场景='T14', 开发结算='已停止', 保留占用=0, 未决尝试=False, 明确退出=0, 自然过期=True, 旧决定提交=1, 命令=1),
            dict(http=_sample()[1]['http'] * 2, attempts=2, completed=True),
            dict(index=False, attempts=2, verified=1, status=201, requestBytes=65537, responseBytes=4194305, elapsedMs=148),
            dict(total_tokens=0)]
        for i, fields in enumerate(changes):
            for key, wrong in fields.items():
                frame, transport, usage = _sample()
                layer = (frame, frame['pending'], transport, transport['http'][0], usage)[i]
                layer[key] = wrong
                self.assertRaises(ValueError, _checked, frame, transport, usage)
                if key != 'settled':
                    del layer[key]
                    self.assertRaises(ValueError, _checked, frame, transport, usage)

    def test_no_entry(self):
        """缺目标时连本机工作台也不打开。无实际收发器，绝不发起送题。"""
        seen = []
        self.assertRaises(ValueError, run, seen.append, None)
        self.assertEqual(seen, [])
