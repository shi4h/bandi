"""仅用新建临时根、合成七项模板和内存 HTTP 对端核对同版并发控制，不读取用户配置、启动程序或外发。"""
from dataclasses import replace
from email.message import Message
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Lock
from time import monotonic, sleep
import unittest
from unittest.mock import MagicMock, Mock, patch
from uuid import uuid4

from . import codex_probe as c
from . import project_codex as codex
from . import project_relay as relay
from . import win_parallel as parallel
from .test_codex_trial import MODEL, native, response, wire
from .test_project_relay import CONFIG


class ParallelTests(unittest.TestCase):
    """保存每路新题与许可，仅通过原业务端检查核准的提议。故障不补发，不泄漏配置和临时身份。"""

    def setUp(self):
        """阻断系统进程及网络，程序定位和中转配置均为本例模拟对象。七项原生结构仍走正式验证。"""
        self.enterContext(patch('subprocess.Popen', side_effect=AssertionError('禁止启动程序')))
        self.enterContext(patch('socket.create_connection', side_effect=AssertionError('禁止外发')))
        self.config = replace(CONFIG, limit=1)
        self.selected = self.enterContext(patch.object(parallel.project, 'selected', return_value=self.config))
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        # 只用于已选程序绝对路径比较，启动、进程及 HTTP 都由本次内存对象接管。
        binary = self.root / 'codex.exe'
        binary.touch()
        self.enterContext(patch.object(parallel.project.shutil, 'which', return_value=str(binary)))
        self.probe = self.enterContext(patch.object(c, 'native_probe', side_effect=self.native))
        self.enterContext(patch.object(c.ProjectClient, 'launch', side_effect=self.launch))
        # 只替换前六项模板摘要；原生身份、规则、选区、请求结构和流事件均使用正式函数核验。
        self.enterContext(patch.object(c, 'context_items', side_effect=lambda items, _: [items[i] for i in (1, 2, 5, 6)]))
        self.connect = self.enterContext(patch.object(relay, '_connection', side_effect=self.connection))
        self.fault = ''
        self.lock = Lock()
        self.procs, self.cases, self.attempts, self.links = {}, {}, {}, {}
        self.writes, self.completed = [], []

    def launch(self, binary, root):
        """只提供本批次独立启动身份。模拟预检和提议分别取得不同对象，回收前 poll 均为空。"""
        self.assertEqual((binary.parent, root.parent), (self.root, self.root))
        return MagicMock(pid=uuid4().int, poll=Mock(return_value=None))

    def native(self, program, model, prompt, inspect):
        """每次新建空根，模拟原生客户端回调。真实提议经过原进程观察器和受控 HTTP 响应。"""
        client, binary = program
        self.assertEqual(model, MODEL)
        with TemporaryDirectory(dir=self.root) as directory:
            root = Path(directory)
            proc = client.launch(binary, root)
            try:
                raw = inspect(native(prompt), root, 'PRESET_123456789ABC')
                frame = c.decode_object(raw.splitlines()[-2].removeprefix(b'data: '))
                return frame['response']['output'][0]['content'][0]['text']
            finally:
                proc.poll.return_value = 0

    def observed(self, index, proc):
        """只记录本路实际提议进程供检查，不按 PID 查找系统资源。"""
        with self.lock:
            self.assertNotIn(index, self.procs)
            self.assertIsNone(proc.poll())
            self.procs[index] = proc

    def exchange(self, message):
        """模拟上级的逐笔互斥管道，严格检查三种允许的请求和当前 index 对应的原尝试。"""
        index, case = message['index'], message['case']
        with self.lock:
            if index not in self.cases:
                self.assertEqual(message, dict(index=index, case=case))
                self.assertNotIn(case, self.cases.values())
                self.cases[index] = case
                self.attempts[index] = str(uuid4()) if self.fault != '重复预留' else '00000000-0000-4000-8000-000000000001'
                return dict(index=index, reserved=self.attempts[index])
            owner = dict(index=index, case=self.cases[index], attemptId=self.attempts[index])
            if index not in self.links:
                # 三种原生关联均须为已投影的摘要，不得串用同批其他路的身份。
                links = message['links']
                self.assertEqual(message, dict(owner, links=links))
                self.assertEqual(set(links), {'thread', 'turn', 'installation'})
                for value in links.values():
                    self.assertRegex(value, '^[0-9a-f]{64}$')
                self.links[index] = links
                if self.fault == '换目标':
                    self.selected.return_value = replace(self.config, token='changed')
                if self.fault == '错路':
                    return dict(index=True, permitted=True)
                return dict(index=index, permitted=1 if self.fault == '假许可' else True)
            # 候选到达时所有许可必须齐全，模拟和真实观察模式都必须原样携带对应关联值。
            self.assertEqual(len(self.links), self.count)
            self.assertEqual(message, dict(owner, links=self.links[index], answer=codex.expected(case)))
            self.completed.append(index)
            return dict(index=index, settled='unknown' if self.fault == '失联' else 'done')

    def connection(self, target):
        """使用标准请求和接收函数，只把网络对象替换为独立内存连接。模拟对端等所有请求写完再响应。"""
        client = MagicMock()

        def post(method, path, *, body, headers):
            """模拟 socket 成功发送，记录本次题号。即使迟到，未等齐所有许可也不允许任何路写出。"""
            self.assertEqual(method, 'POST')
            self.assertEqual(len(self.links), self.count)
            question = c.decode_object(c.decode_object(body)['input'][1]['content'][0]['text'])
            client.case = question['case']
            with self.lock:
                self.assertNotIn(client.case, self.writes)
                self.writes.append(client.case)

        def receive():
            """在同一批写完后按路号逆序延迟，生成不同响应标识以核实乱序结算和共同在途区间。"""
            self.arrived.wait(timeout=5)
            index = next(i for i, name in self.cases.items() if name == client.case)
            sleep(.01 * (self.count - index))
            answer = c.encode(codex.expected(client.case)).decode()
            # 同一响应号即使嵌入匹配本题的候选也不得重复结算。回包分成两个可观察的净载荷。
            raw = wire(response(answer, 'replay' if self.fault == '重放' else str(uuid4())))
            headers = Message()
            headers['Content-Type'] = 'text/event-stream'
            headers['Content-Length'] = str(len(raw))
            peer = MagicMock(status=200, headers=headers)
            peer.read1.side_effect = [raw[:128], raw[128:], b'']
            peer.__enter__.return_value = peer
            return peer

        client.request.side_effect = post
        client.getresponse.side_effect = receive
        return client

    def measure(self, count, *, live=True):
        """指定单调起点并以同一份交换器检查回执，真实路径也只有内存传输，避免验证时误触实际中转。"""
        self.count = count
        self.arrived = Barrier(max(1, count))
        return parallel.run(count, self.exchange, live=live, started=monotonic(), on_process=self.observed)

    def test_idle_and_options(self):
        """零任务与非法选项不查目标、不建库、不启动原生线程。数字不能替代显式实测许可。"""
        self.assertEqual(self.measure(0), dict(count=0, source='idle', requests=0, overlapMs=0,
                                                inFlightMs=0, peak=0, lanes=[]))
        for count, live in ((True, True), (3, True), (5, True), (0, 1)):
            with self.assertRaises(ValueError):
                parallel.run(count, self.exchange, live=live)
        self.selected.assert_not_called()
        self.probe.assert_not_called()

    def test_offline(self):
        """模拟只完成同形握手，不使用实际配置、进程、网络或用量。"""
        result = self.measure(4, live=False)
        self.assertEqual((result['source'], result['requests'], result['peak']), ('offline', 0, 0))
        self.assertEqual(sorted(self.completed), list(range(4)))
        for row in result['lanes']:
            self.assertIsNone(row['tokens'])
            self.assertIsNone(row['sentMs'])
        self.selected.assert_not_called()
        self.probe.assert_not_called()
        self.assertFalse(self.procs)

    def check_lanes(self, count):
        """核对实测分支的计量、关联、等齐、实际重叠区间及各路有序计时，报告不包含任何原始身份。"""
        result = self.measure(count)
        self.assertEqual((result['source'], result['requests'], result['peak']), ('live', count, count))
        self.assertEqual(self.probe.call_count, 2 * count)
        self.assertEqual((len(self.writes), len(self.procs), len(self.completed)), (count, count, count))
        self.assertEqual(result['overlapMs'] > 0, count > 1)
        self.assertGreaterEqual(result['inFlightMs'], result['overlapMs'])
        # 不能以程序存活判断响应重叠，释放屏障应晚于最后一个归属有效的许可。
        last = max(row['permittedMs'] for row in result['lanes'])
        for i, row in enumerate(result['lanes']):
            self.assertEqual((row['index'], row['tokens']), (i, 20))
            self.assertLessEqual(last, row['releasedMs'])
            times = [row[k+'Ms'] for k in ('started', 'request', 'permitted', 'released', 'sent',
                                           'firstByte', 'received', 'ended')]
            self.assertEqual(times, sorted(times))
            for value in (self.cases[i], self.attempts[i], str(self.procs[i].pid), MODEL, self.config.token):
                self.assertNotIn(value, str(result))

    def test_one(self):
        """单路验证同样领取唯一额度，不能将自身时长误计为多路交集。"""
        self.check_lanes(1)

    def test_two(self):
        """双回报分支在两个许可前不得提前发送任一路。"""
        self.check_lanes(2)

    def test_four(self):
        """四次独立核准收到不同响应，分别回到本路受理号。"""
        self.check_lanes(4)

    def test_before_release(self):
        """任何错路、假许可、换配置及重复预留都必须在第一笔外发前终止。"""
        for fault in ('错路', '假许可', '换目标', '重复预留'):
            with self.subTest(fault=fault):
                self.fault = fault
                self.procs, self.links, self.cases = {}, {}, {}
                self.selected.return_value = self.config
                with self.assertRaises(ValueError):
                    self.measure(2)
                self.connect.assert_not_called()

    def test_reuse(self):
        """两路相同响应标识不能交付第二份成功候选。"""
        self.fault = '重放'
        with self.assertRaisesRegex(ValueError, 'RESPONSE_REUSE'):
            self.measure(2)
        self.assertEqual((len(self.writes), len(self.completed)), (2, 1))

    def test_unknown_without_retry(self):
        """中转完成后未核实原窗口结算，也不得再尝试发送第二题。"""
        self.fault = '失联'
        with self.assertRaisesRegex(ValueError, 'SETTLEMENT'):
            self.measure(1)
        self.assertEqual(len(self.writes), 1)
