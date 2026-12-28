"""W19 纯内存负载协调测试。替换原生探针、程序启动和 Windows 读数，不接触程序、文件、凭据或网络。"""
from pathlib import Path
from threading import Event, Lock, get_ident
import unittest
from unittest.mock import patch

from . import codex_probe as c
from . import win_client_load as load
from .test_codex_trial import MODEL, native


class _Process:
    """每条虚构进程只暴露原句柄及退出操作，故意没有 PID，防止测试依赖按进程号重开。"""

    def __init__(self, handle):
        """每路初始均存活，未采过样。"""
        self._handle, self.code, self.reads = handle, None, 0

    def poll(self):
        """退出前返回空值，退出后不允许再被计为活跃。"""
        return self.code

    def kill(self):
        """仅结束本例当前对象，模拟异常兜底。"""
        self.code = 1

    def wait(self, timeout):
        """清理必须有界且发生在异常终止之后。"""
        if timeout <= 0 or self.code is None:
            raise AssertionError('虚构进程未清理')
        return self.code


@unittest.skipUnless(load.os.name == 'nt', '仅核实 Windows 的句柄及路径规则')
class ClientLoadTests(unittest.TestCase):
    """原协作线程和身份校验照常运行，只有真实进程、固定系统模板摘要和计数器被内存夹具替代。"""

    def setUp(self):
        """先封住所有真实入口，缩短四个取样间隔，保留先预热后取三组增量的原时序。"""
        self.binary = Path('C:/虚构/codex.exe')
        self.owner, self.lock = get_ident(), Lock()
        self.procs, self.window, self.observed = [], [], Event()
        self.fault, self.identity = '', native('虚构')
        self.native = self.enterContext(patch.object(c, 'native_probe', side_effect=self.probe))
        self.start = self.enterContext(patch.object(c.ProjectClient, 'launch', side_effect=self.launch))
        # 不复制真实模板或程序。除前六项固定模板摘要外，仍走原策略、元数据与正文核对。
        self.enterContext(patch.object(c, 'context_items', side_effect=lambda rows, _: [rows[k] for k in (1, 2, 5, 6)]))
        self.enterContext(patch.object(load, '_read', side_effect=self.read))
        self.enterContext(patch.object(load, '_INTERVAL', .01))
        self.enterContext(patch.object(load, '_LIMIT', 2))

    def launch(self, binary, root):
        """只接受本例约定的程序和独立虚构根，按启动顺序分配不同的内存句柄。"""
        self.assertEqual(binary, self.binary)
        self.assertEqual(root.parent, Path('虚构根'))
        with self.lock:
            process = _Process(7 if self.fault == '重用句柄' else 100 + len(self.procs))
            self.procs.append(process)
        return process

    def read(self, proc):
        """基线和三次后续工作集固定，CPU 每次增加一毫秒。观察到全体已采完才能释放测试窗口。"""
        self.assertIn(proc, self.procs)
        self.assertIsNone(proc.code)
        proc.reads += 1
        if self.fault == '读取失败':
            raise OSError('路径和其他身份')
        if all(item.reads == 4 for item in self.procs):
            self.observed.set()
        return 8192, 16384, proc.reads * 10000

    def probe(self, program, model, prompt, inspect):
        """从固定虚构题号构造一次七项请求，所有收件和放行都发生在对应的原工作线程。"""
        client, binary = program
        self.assertIsInstance(client, c.ProjectClient)
        self.assertEqual((model, client.digest), (MODEL, load.project.CLIENT.digest))
        case = c.decode_object(prompt)['question']['case']
        root = Path('虚构根') / case
        proc = client.launch(binary, root)
        # 反例只替换一项归属或状态。其余各路仍用原夹具，检验单路失败是否能解除整组等待。
        body = native(prompt)
        if self.fault == '重用身份':
            for key in ('client_metadata', 'prompt_cache_key'):
                body[key] = self.identity[key]
        if self.fault == '缺失一项' and client.lane.number == 1:
            raise ValueError('虚构客户端内部路径')
        raw = inspect(body, root, 'PRESET_123')
        self.assertTrue(self.window)
        self.assertEqual(proc.reads, 4)
        # 只在回调放行后才能取得本机合成流，不能把同一次请求重试成另一个原生回合。
        answer = c.encode(load.project.expected(case)).decode()
        self.assertIn(c.encode(answer), raw)
        if self.fault == '重发':
            inspect(body, root, 'PRESET_123')
        proc.code = 1 if self.fault == '退出异常' else 0
        return '非本题' if self.fault == '错答案' else answer

    def sample(self):
        """窗口回调须在调用线程且只执行一次，整个取样期间客户端不能提前得到结果。"""
        self.assertEqual(get_ident(), self.owner)
        self.window.append(len(self.procs))
        self.assertTrue(all(item.code is None for item in self.procs))
        if self.fault == '窗口异常':
            raise RuntimeError('不应泄漏的虚构路径')
        if self.fault == '提前退出':
            self.procs[0].code = 0
        if not self.fault:
            self.assertTrue(self.observed.wait(1))
            self.assertTrue(all(item.code is None for item in self.procs))
        return '不得收录窗口返回值'

    def test_authorization(self):
        """不能自动发现程序，未授权和非一或四路不得触发原生探针。"""
        for binary, count, enabled in [(self.binary, 1, False), (self.binary, 1, 1), (self.binary, True, True),
                                       (self.binary, 3, True), (Path('codex.exe'), 1, True),
                                       (Path('//虚构/共享/codex.exe'), 4, True), (Path('C:/other.exe'), 1, True)]:
            with self.assertRaises(ValueError):
                load.measure(binary, count, self.sample, enabled=enabled, model=MODEL)
        # 配置只允许已由宿主核过的单个模型标识。地址、配置段和空串不能成为请求目标。
        for name in ('', 'http://example.invalid', 'a\nmodel_provider=bad', False):
            with self.assertRaises(ValueError):
                load.measure(self.binary, 1, self.sample, enabled=True, model=name)
        self.native.assert_not_called()
        self.start.assert_not_called()

    def check_success(self, count):
        """核对每路启动、实收、同步取样、完成和脱敏口径，样本总数不得随线程时序变化。"""
        result = load.measure(self.binary, count, self.sample, enabled=True, model=MODEL)
        self.assertEqual((self.window, self.native.call_count, self.start.call_count), ([count], count, count))
        self.assertEqual(result['同时活跃数'], count)
        self.assertEqual(len(result['各路']), count)
        self.assertEqual(len(result['抽样']), 3)
        # 单调时间戳先实收后采样，释放后才可完成；记录中不能带入模型、题号、路径或正文。
        self.assertLessEqual(result['末路实收毫秒'], result['采样起点毫秒'])
        self.assertLessEqual(result['末路完成毫秒'], result['总毫秒'])
        self.assertEqual(min(lane['等齐毫秒'] for lane in result['各路']), 0)
        for forbidden in ('虚构', 'W17-', MODEL, '路径', '窗口返回值', '姓名', 'prompt', 'PID', 'codex.exe'):
            self.assertNotIn(forbidden, str(result))
        for row in result['抽样']:
            self.assertEqual([item['路次'] for item in row['进程']], list(range(1, count + 1)))
            for item in row['进程']:
                self.assertEqual((item['工作集KiB'], item['峰值工作集KiB'], item['CPU毫秒']), (8, 16, 1))
                self.assertGreater(item['CPU百分比'], 0)

    def test_single(self):
        """单路也要走全部汇合点，不能退化成空闲窗口读数。"""
        self.check_success(1)

    def test_four(self):
        """四路独立请求同时停在模拟回包前，仅运行一次窗口测量。"""
        self.check_success(4)

    def test_no_launch_after_abort(self):
        """首路已失败时，随后才得到执行机会的其他路不能再准备原生回合或创建客户端。"""
        group = load._Group(self.binary, 4, MODEL)
        group.abort('START')
        with self.assertRaises(ValueError):
            group.run(group.lanes[-1])
        self.native.assert_not_called()
        self.start.assert_not_called()

    def test_abort_before_process(self):
        """即使本路已取得原生探针入口，准备环回期间别路失败也须阻止实际程序启动。"""
        group = load._Group(self.binary, 4, MODEL)

        def delayed(program, model, prompt, inspect):
            """模拟启动前尚在配置临时根时，已收到同批失败信号。"""
            group.abort('START')
            return self.probe(program, model, prompt, inspect)

        self.native.side_effect = delayed
        with self.assertRaises(ValueError):
            group.run(group.lanes[0])
        self.native.assert_called_once()
        self.start.assert_not_called()

    def test_abort(self):
        """首末两侧的异常都不能产生成功记录，现场进程限本组回收，失败后无重发。"""
        for fault in ('缺失一项', '重用身份', '重用句柄', '窗口异常', '提前退出', '读取失败', '重发', '退出异常', '错答案'):
            with self.subTest(fault=fault):
                self.procs, self.window, self.fault = [], [], fault
                self.start.reset_mock()
                with self.assertRaisesRegex(ValueError, '^[A-Z_]+$'):
                    load.measure(self.binary, 4, self.sample, enabled=True, model=MODEL)
                self.assertLessEqual(self.start.call_count, 4)
                self.assertTrue(all(proc.code is not None for proc in self.procs))
                self.assertEqual(self.window, [] if fault in ('缺失一项', '重用身份', '重用句柄') else [4])


@unittest.skipUnless(load.os.name == 'nt', '仅核实 Windows 计数器布局')
class CountersTests(unittest.TestCase):
    """只用虚构调用检查系统函数参数、读数单位和 CPU 算法。"""

    def test_handles_and_units(self):
        """按传入的原始句柄填充四个 FILETIME，确保没有拿创建、退出时刻冒充 CPU 时间。"""
        def memory(handle, info, size):
            """模拟工作集结构，确认调用者提供了匹配的大小。"""
            self.assertEqual((handle, size), (41, info._obj.size))
            info._obj.current, info._obj.peak = 4096, 8192
            return True

        def times(handle, created, ended, kernel, user):
            """模拟本次进程的内核和用户计数，其他时间不得计入分子。"""
            self.assertEqual(handle, 41)
            created._obj.value, ended._obj.value = 12345, 54321
            kernel._obj.value, user._obj.value = 6000000, 5000000
            return True

        with patch.object(load, '_memory', memory), patch.object(load, '_times', times):
            counters = load._read(_Process(41))
        self.assertEqual(counters, (4096, 8192, 11000000))
        self.assertEqual(load._metric(0, counters, 1000000, 2, 4)['CPU百分比'], 12.5)
        with self.assertRaises(ValueError):
            load._metric(0, counters, 11000001, 2, 4)
