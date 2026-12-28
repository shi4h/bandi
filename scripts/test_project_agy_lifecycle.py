"""W17 取消与失联的纯内存反例。复用实际会话握手和管道编码，不定位或启动客户端。"""
from contextlib import contextmanager
from queue import SimpleQueue
from time import monotonic
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from . import project_agy_lifecycle as life
from .codex_probe import decode_object, encode
from .project_acp import Conversation
from .project_agy_host import CHALLENGES
from .project_agy_pipe import Pipe
from .test_project_acp import reply, sequence, update


class Input:
    """只在内存中记录出站帧，允许注入取消时断管、短写或迟到终态。"""

    def __init__(self):
        """每组独占一个输入端，关闭后发送必须失败。"""
        self.frames, self.closed, self.short = [], False, False
        self.pending, self.answers = [], SimpleQueue()
        self.before_control, self.ended = 1, False

    def emit(self, count):
        """只在收到相应请求后交出其回包。已关闭或收到取消时才揭示剩余尾帧。"""
        for row in self.pending[:count]:
            self.answers.put(encode(row) + b'\n')
        del self.pending[:count]

    def finish(self):
        """完整显示所有尾帧并仅报告一次输出终止，防止关闭输入与取消通知各自补入 EOF。"""
        if not self.ended:
            self.ended = True
            self.emit(len(self.pending))
            self.answers.put(None)

    def write(self, frame):
        """校验单行格式并解码成独立对象，只有指定的取消帧可以模拟短写。"""
        if self.closed or frame.count(b'\n') != 1 or not frame.endswith(b'\n'):
            raise BrokenPipeError
        row = decode_object(frame)
        self.frames.append(row)
        # 前三步沿用握手顺序。提问后的首个更新可与已经到达的终态同批展示，测试取消前的竞态。
        counts = {'initialize': 1, 'session/new': 1, 'session/set_mode': 5, 'session/prompt': self.before_control}
        if row['method'] == 'session/cancel':
            self.finish()
        else:
            self.emit(counts[row['method']])
        return len(frame) - int(self.short and row['method'] == 'session/cancel')

    def flush(self):
        """内存文件即时可见，关闭后的刷新仍须按断管处理。"""
        if self.closed:
            raise BrokenPipeError

    def close(self):
        """记录专用管道关闭。二次调用仿照二进制文件保持幂等。"""
        self.finish()
        self.closed = True


class LocalPipe(Pipe):
    """用内存队列模拟分阶段到达，发送、接收、尾帧检查仍使用正式管道逻辑。"""

    def __init__(self, stream, deadline, current):
        """完全替换子进程和读取线程，防止未到达的终态被误作尚未投递前已排队的消息。"""
        self.current, self.deadline, self.rows = current, deadline, stream.answers
        self.process = SimpleNamespace(stdin=stream, returncode=0, wait=lambda timeout: 0, poll=lambda: 0)
        self.reader = SimpleNamespace(is_alive=lambda: False, join=lambda timeout: None)


class LifecycleTests(unittest.TestCase):
    """对每项反例复用 1.6.4 的建会话夹具，另用各自的逐帧应答核对启动、请求和收尾。"""

    def setUp(self):
        """在任何探针运行前替换完整启动入口，不让占位程序名抵达文件系统。"""
        self.stream, self.starts, self.checks = Input(), 0, 0
        self.rows = sequence()[:8] + [reply(4, stopReason='cancelled')]
        self.enterContext(patch.object(life, 'launch', self.launch))

    @contextmanager
    def launch(self, binary, current, deadline):
        """内存管道驱动真实初始化和收尾。带尾帧或异常退出时不允许承认已取消。"""
        self.starts += 1
        self.assertEqual(binary, '虚构客户端')
        self.stream.pending = list(self.rows)
        pipe = LocalPipe(self.stream, min(deadline, monotonic() + 1), current)
        try:
            peer = Conversation(pipe, '本例空目录')
            yield None, peer
        finally:
            # 复用正式管道对尾帧及关闭的检查，不能借助虚构进程的退出码把错误终态当成成功。
            clean = pipe.close()
            self.checks += 1
        if not clean:
            raise RuntimeError('虚构路径与额外帧')

    def run_case(self, scenario='cancel'):
        """限定一次调用并复查所有出站帧，严禁历史、权限、重发和启动第二个会话。"""
        observed = life.probe('虚构客户端', scenario, enabled=True)
        self.assertEqual((self.starts, self.checks, self.stream.closed), (1, 1, True))
        frames = self.stream.frames
        kinds = ['initialize', 'session/new', 'session/set_mode', 'session/prompt']
        self.assertEqual([row['method'] for row in frames[:4]], kinds)
        expected = dict(sessionId='new', prompt=[dict(type='text', text=CHALLENGES[0])])
        self.assertEqual(frames[3], dict(jsonrpc='2.0', id=4, method='session/prompt', params=expected))
        # 仅有原会话号，取消通知不得带 id 或其他参数，失联时绝不能顺手再发取消。
        if len(frames) > 4:
            self.assertEqual(scenario, 'cancel')
            cancel = dict(jsonrpc='2.0', method='session/cancel', params=dict(sessionId='new'))
            self.assertEqual(frames[4:], [cancel])
        for marker in ('new', '虚构', '本例空目录', '不转存标题', '仅本次', '忽略', CHALLENGES[0]):
            self.assertNotIn(marker, encode(observed).decode())
        return observed

    def test_no_implicit_authorization(self):
        """省略许可、伪真值或非法场景必须在创建作业前拒绝。"""
        for options in ({}, dict(enabled=1), dict(enabled='true'), dict(enabled=True, scenario='resume')):
            with self.assertRaises(ValueError):
                life.probe('虚构客户端', **options)
        self.assertEqual(self.starts, 0)

    def test_cancelled_without_usage(self):
        """本次只有同会话标题更新，取消终态没有用量，不能补造计量或推断已产生正文。"""
        report = self.run_case()
        self.assertEqual((report['status'], report['action']), ('cancelled', 'cancel_sent'))
        self.assertEqual((report['firstUpdate'], report['cleanup']), ('session_info_update', 'verified'))
        self.assertIsNone(report['usage'])
        self.assertEqual(len(self.stream.frames), 5)

    def test_cancelled_with_updates(self):
        """取消后允许同会话继续给出更新，原 prompt 的取消终态及计量必须同时核实。"""
        self.rows = sequence()
        self.rows[-1]['result']['stopReason'] = 'cancelled'
        report = self.run_case()
        self.assertEqual(report['status'], 'cancelled')
        self.assertEqual(report['usage']['totalTokens'], 15)

    def test_explicit_zero_usage(self):
        """取消时客户端明确给出六个零，保留原报数值，和未报告用量分开。"""
        counts = dict.fromkeys(sequence()[-1]['result']['usage'], 0)
        self.rows[-1] = reply(4, stopReason='cancelled', usage=counts)
        report = self.run_case()
        self.assertEqual((report['status'], report['usage']), ('cancelled', counts))

    def test_lost_ignores_late_cancelled(self):
        """主动丢管以后即使有迟到的取消回包，也只能记录失联且不得再发送任何请求。"""
        report = self.run_case('lost')
        self.assertEqual((report['status'], report['action']), ('unknown', 'pipe_closed'))
        self.assertEqual((report['terminal'], report['cleanup']), ('none', 'unknown'))
        self.assertEqual(len(self.stream.frames), 4)

    def test_lost_without_reply(self):
        """本机关闭成功和对端完成分开，正常退出不能证明云端已停止。"""
        self.rows.pop()
        report = self.run_case('lost')
        self.assertEqual((report['status'], report['cleanup']), ('unknown', 'verified'))

    def test_early_terminal(self):
        """没有活动通知的取消回执不能归因于宿主，也不应对已经结束的回合再发取消。"""
        self.rows.pop(7)
        self.assertEqual(self.run_case()['status'], 'unknown')
        self.assertEqual(len(self.stream.frames), 4)

    def test_already_queued_terminal(self):
        """首个标题与取消终态一同到达时，不能把终态归因于还未发送的通知。"""
        self.stream.before_control = 2
        report = self.run_case()
        self.assertEqual((report['status'], report['action'], report['terminal']), ('unknown', 'none', 'cancelled'))
        self.assertEqual(len(self.stream.frames), 4)

    def test_non_cancelled(self):
        """正常回答抢先结束只记录实际终态，取消请求本身不是取消成功。"""
        self.rows = sequence()
        report = self.run_case()
        self.assertEqual((report['status'], report['terminal']), ('unknown', 'end_turn'))

    def test_cancel_short_write(self):
        """取消通知短写后是否送达未知，即使已有终态也不得再发或补计。"""
        self.stream.short = True
        report = self.run_case()
        self.assertEqual((report['status'], report['action']), ('unknown', 'unknown'))
        self.assertEqual(len(self.stream.frames), 5)

    def test_open_failure_private(self):
        """宿主提供的程序不可用时只保留失败阶段，异常中的用户路径和配置不得进入证据。"""
        with patch.object(life, 'launch', side_effect=OSError('虚构路径与配置')) as launch:
            report = life.probe('虚构客户端', enabled=True)
        launch.assert_called_once()
        self.assertEqual((report['status'], report['phase'], report['action']), ('unknown', 'open', 'none'))
        self.assertNotIn('虚构', encode(report).decode())

    def test_reject_untrusted_inputs(self):
        """错会话、工具、反向审批、伪终态、错计量和尾帧必须逐一被拒绝。"""
        other = update('session_info_update', title='虚构')
        other['params']['sessionId'] = 'other'
        first, terminal = self.rows[7:]
        action = update('tool_call')
        approve = dict(jsonrpc='2.0', id=4, method='session/request_permission', params={})
        wrong_counts = {**sequence()[-1]['result']['usage'], 'inputTokens': True}
        bad_count = reply(4, stopReason='cancelled', usage=wrong_counts)
        for tail in ([other], [action], [approve], [first], [first, other], [first, approve],
                     [first, action], [first, reply(3, stopReason='cancelled')], [first, bad_count],
                     [first, reply(4, stopReason='cancelled', approved=True)], [first, terminal, terminal]):
            with self.subTest(tail=tail):
                self.stream, self.starts, self.checks = Input(), 0, 0
                self.rows = sequence()[:7] + tail
                self.assertEqual(self.run_case()['status'], 'unknown')
                self.assertEqual(len(self.stream.frames), 5 if tail[0] == first else 4)
