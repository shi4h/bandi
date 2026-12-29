"""仅在内存测试单题等待超时的计量和双时限。无客户端、时间替换、工作区或真实投递。"""
from unittest import TestCase

from .w20_timeout import _checked, run


def _sample():
    """用同批虚构帧区分完整接收、无开发结算、旧页面和原审批重读后的失效。"""
    result = dict(场景='T07', 原申请=1, 发送前提示秒=100, 原页提示秒=0, 原申请有效毫秒=600000,
                  跟踪毫秒=100151, 失联毫秒=100148, 失效毫秒=100148, 静置面板='仍可点允许', 重读前申请='已失效',
                  失效原因='步骤或授权已变化', 自然到期=False, 重开=0, 提议待核实=True, 开发结算='未收到', 旧入口='已失效',
                  旧拒绝意图='REVISION_CONFLICT', 外发意图='INVALID_REQUEST', 直接执行意图='INVALID_REQUEST',
                  未决尝试=1, 保留占用=1, 批准=0, 拒绝=0, 领取=0, 回执=0, 写入=0, 命令=0, 复核=0, 补发=0)
    images = ['T07-发送前时限-1280.png', 'T07-原授权有效期-1280.png', 'T07-超时后原面板-1280.png',
              'T07-重读原申请-1280.png', 'T07-提议待核实-1280.png']
    row = dict(index=0, attempts=1, status=200, verified=True, requestBytes=785, responseBytes=2020, elapsedMs=149)
    return (dict(timeout=result, frames=2, bytes=113, images=images, extra=0),
            dict(attempts=1, completed=1, http=[row]), dict(total_tokens=203))


class TimeoutTest(TestCase):
    def test_no_entry(self):
        """传入非本轮目标时，连窗口控制器也不能触及。"""
        seen = []
        self.assertRaises(ValueError, run, seen.append, None)
        self.assertEqual(seen, [])

    def test_proof(self):
        """只记录页面实际值。原页仍可点与自动撤下须有各自账本事实，时间不计入第三方响应耗时。"""
        for patch in ({}, dict(静置面板='待批已锁定', 原页提示秒=100), dict(静置面板='已失效', 重读前申请='已失效')):
            window, transport, usage = _sample()
            window['timeout'].update(patch)
            result = _checked(window, transport, usage)
            self.assertEqual(result, dict(操作='脚本代点', 来源='真实第三方 Codex', 范围='虚构双仓固定表头', 请求=1,
                                         开发用量=203, 进度次数=2, 请求字节=785, 响应字节=2020, 耗时毫秒=149, 费用=None,
                                         额外窗口=0, 结果=window['timeout'], 截图=window['images']))

    def test_mismatch(self):
        """一次只变一项，分别拒绝提前断线、重开、旧决定写入、十分钟过期和重复投递等伪阳性。"""
        changes = [
            dict(extra=1, frames=True, images=_sample()[0]['images'][::-1], bytes=2021),
            dict(跟踪毫秒=105000, 失联毫秒=99999, 失效毫秒=600000, 原页提示秒=False, 发送前提示秒=0, 原申请有效毫秒=100000,
                 自然到期=0, 重开=1, 静置面板='其他', 重读前申请='待授权', 旧拒绝意图='OFFLINE', 保留占用=0, 回执=1, 命令=1, 写入=1, 补发=True),
            dict(attempts=True, completed=0, http=_sample()[1]['http'] * 2),
            dict(index=False, attempts=2, status=201, verified=1, requestBytes=65537, responseBytes=4194305, elapsedMs=148),
            dict(total_tokens=False)]
        for i, fields in enumerate(changes):
            for key, invalid in fields.items():
                window, transport, usage = _sample()
                target = (window, window['timeout'], transport, transport['http'][0], usage)[i]
                target[key] = invalid
                self.assertRaises(ValueError, _checked, window, transport, usage)
                del target[key]
                self.assertRaises(ValueError, _checked, window, transport, usage)
