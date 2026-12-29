"""A09 离线结构与区间计算测试。所有对象都是本例在内存生成的虚构数值，不打开实装程序或已有证据。"""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from . import win_accept_report as report


def _receipt():
    """构造只用于校验同版比较的虚构登记。三个摘要无对应真实文件，测试不写任何交付目录。"""
    installed = dict(产品='Bandi W19 Acceptance', 版本='0.1.0', 当前用户=True, 产品状态=5,
                     本地功能状态=3, 组件标记=8, 文件数=8, 总字节=12345, 安装位置='LocalAppDataFolder/BandiW19Acceptance')
    return dict(来源='当前用户实装', 安装=installed, 构建='a' * 64, 包='b' * 64, 清单='c' * 64,
                profiles=1, starts=1, 原件复核=True)


def _lane(index):
    """每路单独核权后等齐，故意打乱服务收件顺序，确保汇总只能按原索引匹配。"""
    permitted, answer = 140 + index * 5, 1240 - index * 30
    lane = dict(index=index, startedMs=45 + index, requestMs=permitted - 10, permittedMs=permitted,
                releasedMs=157, barrierMs=157 - permitted, sentMs=160 + index, firstByteMs=930 + index,
                receivedMs=answer - 20, endedMs=answer + 10, tokens=30, requestBytes=500, responseBytes=1200)
    timing = dict(index=index, queueMs=5 + index * 5, reservedMs=9 + index * 5, startedMs=permitted - 1,
                  answerMs=answer, shownMs=answer + 9, visibleMs=9)
    return lane, timing


def _samples(lanes):
    """以每路每百毫秒消耗二十毫秒 CPU 生成原始差值；四逻辑核时归一化为百分之五。"""
    samples, coverage = [], []
    for lane in lanes:
        i = lane['index']
        times = list(range(54, lane['endedMs'], 100))
        for idx, at in enumerate(times):
            samples.append(dict(index=i, atMs=at, workingSetKiB=2048, peakKiB=4096,
                                cpuMs=20 if idx else None, cpuPercent=5 if idx else None, intervalMs=100 if idx else None))
        # 按已知送达边界计算实际路次和共同窗口的点数，末块之后的读数不能纳入 CPU 统计。
        active = sum(lane['sentMs'] < t < lane['receivedMs'] for t in times)
        common = sum(lanes[-1]['sentMs'] < t < lanes[-1]['receivedMs'] for t in times)
        coverage.append(dict(index=i, samples=len(times), intervals=len(times) - 1, activeSamples=active,
                             activeIntervals=active - 1, sharedSamples=common, sharedIntervals=common - 1, failures=[]))
    return dict(source='live' if lanes else 'idle', cores=4, intervalMs=100, coverage=coverage,
                samples=sorted(samples, key=lambda pt: (pt['atMs'], pt['index'])), complete=True if lanes else None)


def _window(n, seq, timings):
    """生成指定档位的五角色样本与输入证据。空载同样需要先见未保存状态，再核实原稿落库。"""
    running = dict(tasks=n, capacity=n, occupied=n, matching=True, started=n, done=0, simulated=0)
    work = dict(startMs=280 if n else 2, firstMs=12, keysMs=[12, 2, 3, 4, 5, 6], readMs=32,
                savedMs=590, retained=True, focused=True, unsent=True, synthetic=True, dirty=True, persisted=True)
    samples = []
    for at in range(100, 1400 if n else 3600, 100):
        processes = [dict(role=k, cpuPercent=1, workingSetKiB=1024, peakKiB=2048) for k in report.ROLES]
        samples.append(dict(atMs=at, intervalMs=100, valid=True, processes=processes))
    return dict(launchMs=1500 + seq, extraWindows=0, running=running, complete=dict(running, occupied=0, done=n),
                input=work, samples=samples, timing=timings)


def _row(seq, n):
    """只在测试内组装一档独立回执。零档没有合成请求，四路共同等待首块为 767 毫秒。"""
    tasks = [_lane(i) for i in range(n)]
    lanes, timings = [t[0] for t in tasks], [t[1] for t in reversed(tasks)]
    run = dict(source='live' if n else 'idle', count=n, requests=n, peak=n, overlapMs=767 if n == 4 else 0,
               inFlightMs=lanes[-1]['receivedMs'] - lanes[-1]['sentMs'] if n else 0, lanes=lanes)
    data = dict(window=_window(n, seq, timings), transmission=run, clients=_samples(lanes), clockBoundMs=1)
    return dict(时间=f'2026-12-28T00:0{seq}:00+00:00', 场景='load', 实际外发模式=bool(n), 原件=_receipt(), 结果=data)


def _nine():
    """固定三轮换序，避免直接读取被测模块的顺序常量而漏掉实现错误。"""
    return [_row(i, n) for i, n in enumerate((0, 1, 4, 1, 4, 0, 4, 0, 1))]


class ReportTests(unittest.TestCase):
    """逐项破坏关键证据。任何一项无效都必须阻止整批生成性能汇总。"""

    def denied(self, rows):
        """错误只返回固定说明，不能带出原始字符串或输出剩余组的统计。"""
        actual = report.summarize(rows)
        self.assertIs(actual['有效'], False)
        self.assertTrue(actual['原因'])
        self.assertNotIn('档位', actual)
        self.assertNotIn('机密示例', json.dumps(actual, ensure_ascii=False))

    def test_stats(self):
        """核实每档参与者、近时点工作集与整机 CPU 合计，空载不得出现客户端或传输耗时。"""
        result = report.summarize(_nine())
        self.assertTrue(result['有效'], result)
        idle, single, four = result['档位']
        self.assertEqual([g['外发次数'] for g in result['档位']], [0, 3, 12])
        self.assertNotIn('发完至首块毫秒', idle['交互与执行'])
        self.assertNotIn('客户端合计', idle['进程'])
        # 每个进程独立计量。相加时均使用当前工作集，若误用了累计峰值，下列数值将增倍。
        self.assertEqual(idle['进程']['应用合计']['工作集MiB']['中位'], 5)
        self.assertEqual(single['进程']['近时点合计']['工作集MiB']['中位'], 7)
        self.assertEqual(four['进程']['近时点合计']['工作集MiB']['中位'], 13)
        self.assertEqual(four['进程']['近时点合计']['CPU百分比']['中位'], 25)
        # 最后一路发完和最早收完均落在第四路，握手与取整会进一步缩窄可证实的输入区间。
        self.assertEqual(four['三轮'][0]['共同在途区间毫秒'], [163, 1130])
        self.assertEqual(four['三轮'][0]['可核实输入区间毫秒'], [165, 1127])
        self.assertEqual(four['交互与执行']['提议到卡片显示毫秒']['样本'], 12)
        self.assertEqual(single['交互与执行']['排队至预留毫秒']['中位'], 4)
        self.assertEqual(single['交互与执行']['后五字逐字毫秒']['样本'], 15)

    def test_installation(self):
        """同一版本名、件数或自报成功均不能替代原件、包、构建和清单的一致性。"""
        for key, value in [('来源', '安装输入树'), ('构建', 'd' * 64), ('清单', 'e' * 64), ('包', 'f' * 64),
                           ('原件复核', 1), ('profiles', True), ('starts', 2)]:
            rows = _nine()
            rows[2]['原件'][key] = value
            self.denied(rows)
        rows = _nine()
        for row in rows:
            row['原件']['安装']['文件数'] += 1
        self.denied(rows)

    def test_candidate_identity(self):
        """以同一份虚构安装回执验证所有版本的身份隔离。旧开关和新对象只能证明自己的产品及对应安装根。"""
        registrations = [
            (False, 'Bandi W19 Acceptance', 'BandiW19Acceptance'),
            (True, 'Bandi W20 Candidate', 'BandiW20Candidate'),
            (report.W20_R2, 'Bandi W20 Candidate 2', 'BandiW20Candidate2'),
            (report.W20_R3, 'Bandi W20 Candidate 3', 'BandiW20Candidate3'),
            (report.W20_R4, 'Bandi W20 Candidate 4', 'BandiW20Candidate4'),
            (report.W20_R5, 'Bandi W20 Candidate 5', 'BandiW20Candidate5'),
            (report.W20_R6, 'Bandi W20 Candidate 6', 'BandiW20Candidate6'),
            (report.W20_R7, 'Bandi W20 Candidate 7', 'BandiW20Candidate7'),
            (report.W20_R8, 'Bandi W20 Candidate 8', 'BandiW20Candidate8'),
        ]
        for selected, product, folder in registrations:
            proof = _receipt()
            proof['安装'].update(产品=product, 安装位置='LocalAppDataFolder/' + folder)
            report._proof(proof, candidate=selected)
            # 整体错选、数字冒充布尔开关及字符串冒充身份对象都应拒绝，不能由安装回执反推调用方的版本。
            others = [marker for marker, _, _ in registrations if marker is not selected]
            for wrong in [*others, 0, 1, 6, 7, 8, product, folder, '--r6', '--r7', '--r8', None]:
                self.assertRaises(report.Invalid, report._proof, proof, candidate=wrong)

    def test_order_and_copy(self):
        """时间与内容分别防重，连同顺序核对，不能只检查九个文件名互不相同。"""
        rows = _nine()
        self.denied(rows[:-1])
        self.denied(rows[3:] + rows[:3])
        rows[3]['结果'] = rows[1]['结果']
        self.denied(rows)
        rows = _nine()
        rows[5]['时间'] = rows[4]['时间']
        self.denied(rows)

    def test_idle(self):
        """零组不能泄露任何真实进程、请求次数、名额占用或伪客户端证据。"""
        for part, key, value in [('clients', 'complete', True), ('transmission', 'overlapMs', 1),
                                 ('transmission', 'requests', 1), ('clients', 'samples', [{}])]:
            rows = _nine()
            rows[0]['结果'][part][key] = value
            self.denied(rows)
        rows = _nine()
        rows[0]['结果']['window']['running']['occupied'] = 1
        self.denied(rows)

    def test_identity_and_clocks(self):
        """错路、屏障前发出、服务早于宿主事实或窗口时点矛盾均不可通过。"""
        for key, value in [('index', True), ('releasedMs', 125), ('barrierMs', 200), ('firstByteMs', 1400),
                           ('responseBytes', 0), ('endedMs', 1240)]:
            rows = _nine()
            rows[2]['结果']['transmission']['lanes'][0][key] = value
            self.denied(rows)
        for key, value in [('index', 1), ('startedMs', 100), ('visibleMs', 1), ('answerMs', 600)]:
            rows = _nine()
            rows[2]['结果']['window']['timing'][-1][key] = value
            self.denied(rows)

    def test_overlap_and_source(self):
        """模拟来源不能冒充在途。共同等待、峰值、末块与各路原时点必须相符。"""
        for key, value in [('source', 'offline'), ('inFlightMs', 0), ('overlapMs', 800), ('peak', 3)]:
            rows = _nine()
            rows[2]['结果']['transmission'][key] = value
            self.denied(rows)
        rows = _nine()
        rows[2]['结果']['window']['complete']['simulated'] = 1
        self.denied(rows)

    def test_input(self):
        """只要逐键回读越过共同区间或保稿证明缺失，该档不能用于确认阈值。"""
        for key, value in [('startMs', 1096), ('readMs', 31), ('firstMs', 11), ('keysMs', [1] * 5),
                           ('retained', False), ('focused', 1), ('unsent', False), ('synthetic', False)]:
            rows = _nine()
            rows[2]['结果']['window']['input'][key] = value
            self.denied(rows)
        rows = _nine()
        rows[2]['结果']['clockBoundMs'] = 1200
        self.denied(rows)

    def test_draft_proof(self):
        """各档均不得沿用缺失状态的旧报告，数字真值、假值或空值都不能替代宿主的明确观察。"""
        for index in range(3):
            for key in ('dirty', 'persisted'):
                for value in ('缺失', False, None, 1):
                    with self.subTest(index=index, key=key, value=value):
                        rows = _nine()
                        # 其余回读、焦点与未发标记保持为真，逐项证明不能借另一项补足所缺凭证。
                        work = rows[index]['结果']['window']['input']
                        if value == '缺失':
                            del work[key]
                        else:
                            work[key] = value
                        self.denied(rows)

    def test_app(self):
        """即使上游 valid 为真，进程角色、CPU、工作集和时间轴仍需复算。"""
        for key, value in [('role', 'Tab'), ('role', '机密示例'), ('cpuPercent', -0.1), ('cpuPercent', float('nan')),
                           ('cpuPercent', False), ('peakKiB', 2047), ('workingSetKiB', 2049)]:
            rows = _nine()
            rows[1]['结果']['window']['samples'][4]['processes'][0][key] = value
            self.denied(rows)
        rows = _nine()
        rows[2]['结果']['window']['samples'].pop(3)
        self.denied(rows)

    def test_client(self):
        """核数变化、首读填零、覆盖失效、间隔和 CPU 不自洽都必须拒绝。"""
        for key, value in [('intervalMs', 98), ('cpuMs', 10), ('cpuPercent', 5.001), ('atMs', 351)]:
            rows = _nine()
            rows[2]['结果']['clients']['samples'][12][key] = value
            self.denied(rows)
        for key, value in [('sharedIntervals', 1), ('activeSamples', 19), ('failures', [600]), ('index', 2)]:
            rows = _nine()
            rows[2]['结果']['clients']['coverage'][0][key] = value
            self.denied(rows)
        rows = _nine()
        rows[2]['结果']['clients']['samples'][0]['cpuPercent'] = 0
        self.denied(rows)

    def test_coverage_and_bounds(self):
        """即使时点各自有效，也不能拿不同时间段凑合计。相同读数只能贡献一个相近时点。"""
        app = [(100, 210, {'应用': {}})]
        # 末端与下一个起点恰好相接不能证明重叠；握手最坏偏移足以抹掉交集时也不能通过。
        for other in [(210, 320), (2, 103)]:
            with self.assertRaises(report.Invalid):
                report._aligned([app, [(*other, {'原生': {}})]], 3)
        pairs = report._aligned([app, [(80, 150, {'原生': {}}), (150, 220, {'原生': {}})]], 3)
        self.assertEqual(len(pairs), 1)
        self.assertEqual(pairs[0][0], 64)
        # 删除空载末尾一段后，前段时间仍然连续，但不覆盖本轮约定的整段观察。
        rows = _nine()
        del rows[0]['结果']['window']['samples'][-5:]
        self.denied(rows)

    def test_save_after_shared(self):
        """实传期间已完成逐键回读，防抖稍后同步仍按实测标出，不把等待保存当成 HTTP 持续时间。"""
        rows = _nine()
        rows[2]['结果']['window']['input']['savedMs'] = 920
        summary = report.summarize(rows)
        self.assertTrue(summary['有效'])
        first = summary['档位'][2]['三轮'][0]
        self.assertIs(first['窗口内同步'], False)
        self.assertEqual(first['共同在途毫秒'], 967)
        self.assertEqual(first['逐字回读毫秒'], [12, 2, 3, 4, 5, 6])

    def test_cli(self):
        """仅新建九个临时结果，校验命令行不泄漏带有隐私标记的路径、重复键或额外字段。"""
        with TemporaryDirectory(prefix='机密示例') as location:
            paths = []
            for i, row in enumerate(_nine()):
                path = Path(location) / str(i) / 'result.json'
                path.parent.mkdir()
                path.write_text(json.dumps(row), encoding='utf-8')
                paths.append(str(path))
            # 显式给出全部文件才会处理。后续反例均只修改本例在临时目录内创建的第一份样本。
            for invalid in [None, '{"x":1,"x":2}', '{"机密示例":true}', 'NaN']:
                if invalid:
                    Path(paths[0]).write_text(invalid, encoding='utf-8')
                with redirect_stdout(StringIO()) as out:
                    code = report.main(paths)
                self.assertEqual(code, int(bool(invalid)))
                self.assertIs(json.loads(out.getvalue())['有效'], not invalid)
                self.assertNotIn('机密示例', out.getvalue())


if __name__ == '__main__':
    unittest.main()
