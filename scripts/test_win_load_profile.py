"""W19 本机负载实证和安装入口的内存反例。不创建窗口、客户端或测试库。"""
from contextlib import nullcontext
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from queue import Queue
import unittest
from unittest.mock import Mock, patch

from . import win_load_profile as profile
from .codex_probe import _unique, require
from .test_project_evidence import exact, pictures, read


# 前两轮的原生组序同为一、四，图片也同名同尺寸。将报告与对应的三张图一起固定，拒绝跨轮拼接。
ARCHIVES = {
    '014': '633801cf3cf40e21004811f707f4d7b60a1a412846d91a2bb4f0191d56696154',
    '140': '246bcd8ff11446b931770849025d9c1a11b8654b758786168d2fe0fb51badd79',
    '401': 'da6ee0e42cc948a8c1106b53ed7ceaacf08c65e60793b59da9671555fc51a1f5',
}
# 对同一台机器的已安装实窗原件另建索引，复用相同的 JSON 规范化与按实测顺序追加 PNG 的规则。
INSTALLED_ARCHIVES = {
    '014': '2cf59b56f3beb2cf2d03eabae477c8fe37642ac78675892aa8fdc6f9e40934bd',
    '140': 'c3d19116692bb9d908425c4d2f52b9411376e40cf2a8eabd8399a6c1139f5641',
    '401': 'fe8c90085600b806254e44a9377b89e97cfedbedb98f0da6f05557fc2303439f',
}
# 单窗包沿用相同的档位和截图名，必须使用新三轮 JSON 及各自三张原始图片的组合摘要。
SINGLE_ARCHIVES = {
    '014': 'b9cf46a246978de5766559a5b900e3a74aa9887b4daebff2f59951fdc7039f83',
    '140': 'fcf18361a277d0dc67f3e9548e2576e04fd611676f97008af93608995eed1674',
    '401': 'c262ee3bb7bd5b5a89c2f0ac5ab23de067c49045abfce86efc543740fcc4e70a',
}
# 历史实装只认本轮之前的原件，单窗实机入口不再持有这份许可。合成数据使用另两份独立的摘要。
OLD_TRIAL = dict(安装包摘要='a73ebe41a41a983457fa21484d6031a3309861ea2208d8d0024c64b4d4ef6c76',
                 清单摘要='afc0514d8d5701615ad1742aa4609b5fa7089ae0d172780a3491e4cae56dce24',
                 逐件一致=104, 新建配置=2, 启动次数=2)
SAMPLE_TRIAL = dict(安装包摘要=sha256(b'sample-msi').hexdigest(), 清单摘要=sha256(b'sample-manifest').hexdigest(),
                    逐件一致=104, 新建配置=2, 启动次数=2)
ROLES = {'Browser': 'Browser', 'GPU': 'GPU', '网络服务': 'Utility', 'Tab': 'Tab', '本地服务': 'Utility'}
VERSIONS = dict(electron='45.8.2', node='24.24.0', chrome='156.0.8078.159', application='0.1.0')


# 离线索引与实机开关分开。切换到单窗包后，上一版只能按这个固定名称单独回看。
PREVIEW = 'p4-win-load'
LEGACY = 'p4-win-installed-load'
SINGLE = 'p4-win-single-load'
CATALOG = {
    PREVIEW: ('未安装的普通预览目录树', ARCHIVES),
    LEGACY: ('已安装的独立实窗测试包', INSTALLED_ARCHIVES),
    SINGLE: ('已安装的单窗实窗测试包', SINGLE_ARCHIVES),
}


def group(order, *, source=PREVIEW):
    """仅接受已固定图文摘要的组，归档目录由索引独立指定。尚未完成实测的目录不能参与验收。"""
    require(source in CATALOG and order in CATALOG[source][1], 'ORDER')
    return source + ('' if order == '014' else '-' + order)


def evidence(order, *, source=PREVIEW):
    """用既有普通文件检查和重复键保护读取固定报告。CPU 为小数，不能套用问答端的纯整数解析。"""
    raw = read(group(order, source=source), '本机三档负载.json')
    data = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
    require(type(data) is dict, 'REPORT')
    return data


def preview_measurements(data, order):
    """只对预览记录复用既有异常定位。前置已核对产品来源，安装版一律走独立实测判断。"""
    # 只有旧预览 401 第一档的网络服务首采已核实为异常。按原对象核对该值，严禁套用到安装读数。
    archived = None
    if order == '401':
        entries = data['窗口']['实测'][0]['应用抽样'][0]['进程']
        archived = next((item for item in entries if item['角色'] == '网络服务'), None)

    def check_cpu(item):
        """仅保留旧档原异常，其他项均按与安装现场相同的非负规则逐点核实。"""
        if item is archived:
            exact(item['CPU百分比'], -0.14338596836628056)
        else:
            profile._cpu(item)

    profile._measurements(data, order, check_cpu)


def verify(data, order, *, source=PREVIEW):
    """先核实产品和客户端边界，再按指定产品的测量规则校验资源与时间，仅返回本轮开始时刻。"""
    require(source in CATALOG and order in CATALOG[source][1], 'ORDER')
    origin, _ = CATALOG[source]
    fields = '时间 范围 客户端 程序摘要 第三方请求 重开使用新库 窗口 客户端读数'
    profile._fields(data, fields + ('' if source == PREVIEW else ' 安装核对'))
    exact(data['范围'], origin + '，独立原生 Codex 本机环回，固定虚构响应，非业务调度或远端负载')
    exact([data['客户端'], data['程序摘要'], data['第三方请求']], [profile.CLIENT.version, profile.CLIENT.digest, 0])
    # 新单窗复用实机存图前的整套核验。旧版身份仅留在离线索引，预览历史异常不得影响两代安装包。
    if source == SINGLE:
        screen = {key: data[key] for key in ('安装核对', '重开使用新库', '窗口')}
        profile._installed(screen, data['客户端读数'], order)
    elif source == LEGACY:
        exact(data['安装核对'], OLD_TRIAL)
        profile._measurements(data, order, profile._cpu)
    else:
        preview_measurements(data, order)
    # 固定 UTC 时间格式，禁止将其他身份信息放进时间字段。
    start = datetime.fromisoformat(data['时间'])
    exact(data['时间'], start.strftime('%Y-%m-%dT%H:%M:%S+00:00'))
    return start


def archive(data, order, *, source=PREVIEW):
    """按指定产品与换序核实报告和三张原图。去掉 JSON 排版差异再核对整组摘要，返回本轮开始时刻。"""
    folder = group(order, source=source)
    start = verify(data, order, source=source)
    raw = json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)
    digest = sha256(raw.encode('utf-8'))
    for obs in data['窗口']['实测']:
        # 驱动已核对文件名，公共检查再核实原生尺寸、文件归属和末尾完整性。
        pictures(folder, obs['输入'])
        digest.update(read(folder, obs['输入']['截图'][0]))
    exact(digest.hexdigest(), CATALOG[source][1][order])
    return start


def trial_input(n):
    """用固定五角色合成同一窗口的三次抽样。每次都新建对象，便于识别只污染一点的异常。"""
    def point():
        """返回一次资源读数。五类进程同时出现，避免测试把主进程当成完整应用。"""
        rows = [dict(角色=role, 类型=kind, CPU百分比=0, 工作集KiB=20, 峰值工作集KiB=30)
                for role, kind in ROLES.items()]
        return dict(间隔毫秒=1000, 进程=rows)

    # 使用与预览相同的输入动作、宽度和图名，安装身份必须由独立来源给出。
    work = dict(宽度=1440, 高度=900, 详情='三栏收放', 合成至读回毫秒=20, 末次输入至显示已同步毫秒=250,
                键盘往返和会话草稿隔离=True, 截图=[f'中文草稿-{n}.png'])
    return dict(并发=n, 采样毫秒=4050, 应用抽样=[point() for _ in range(3)], 输入=work)


def trial_batch(count):
    """合成一组同机等待。全部路次在 200 毫秒前到达，窗口和三次抽样均在 4300 毫秒放行前完成。"""
    routes = range(1, count + 1)
    lanes = [dict(路次=i, 启动毫秒=50, 实收毫秒=200, 等齐毫秒=0, 环回等待毫秒=4100,
                  放行后收尾毫秒=100, 总毫秒=4400) for i in routes]
    # 32 核下每秒 32 毫秒折为 0.1%，用于发现漏除逻辑核或把累计 CPU 时间当采样差的错误。
    points = [dict(相对毫秒=at, 间隔毫秒=1000, 进程=[
        dict(路次=i, 工作集KiB=10, 峰值工作集KiB=20, CPU毫秒=32, CPU百分比=.1) for i in routes])
        for at in (2000, 3000, 4000)]
    return dict(同时活跃数=count, 逻辑核数=32, 首路实收毫秒=200, 末路实收毫秒=200, 采样起点毫秒=210,
                窗口测量毫秒=4060, 首路完成毫秒=4400, 末路完成毫秒=4400, 各路=lanes, 抽样=points, 总毫秒=4500)


def trial_result(order):
    """返回无本机依赖的合成单窗协议样本。每次单独复制身份，防止变更污染其他反例。"""
    proof = SAMPLE_TRIAL.copy()
    # 只为实际有客户端的两档提供并发回执，空闲档不得占用其中一批。
    window = dict(运行版本=VERSIONS, 打包入口和隔离目录已核实=True, 主窗数量=1, 启动至可编辑毫秒=810,
                  实测=[trial_input(n) for n in map(int, order)])
    return dict(安装核对=proof, 重开使用新库=True, 窗口=window), [trial_batch(n) for n in map(int, order) if n]


class InstalledLoadTests(unittest.TestCase):
    """纯内存核对安装版入口与计量，不查注册表、机器环境或实际安装位置。"""

    def setUp(self):
        """以新建内存材料代替静态验包文件。只替换固定身份与原始字节，解析和拒收规则使用正式逻辑。"""
        self.proof = dict(清单摘要=SAMPLE_TRIAL['清单摘要'], 构建=dict(version='0.1.0', engine='45.8.2'),
                          校验=dict(ok=True, arch='x64', scope='per-user', version='0.1.0', files=104,
                                  verified=104, msiSha256=SAMPLE_TRIAL['安装包摘要']))
        self.manifest = b'sample-manifest'

        def sample(name):
            """只认静态核验与清单这两件。严禁回退到旧包，也不能因文件不在而自造已通过的记录。"""
            if name == 'manifest.json':
                return self.manifest
            self.assertEqual(name, '静态核验.json')
            return json.dumps(self.proof).encode('utf-8')

        self.enterContext(patch.object(profile, 'SINGLE_TRIAL', SAMPLE_TRIAL.copy()))
        self.enterContext(patch.object(profile, '_single_bytes', side_effect=sample))

    def test_static_evidence_does_not_accept_legacy(self):
        """即使版本、文件数量和档位相同，旧实装回执、换过的清单与未核实状态都不能进入新单窗采样。"""
        self.assertEqual(profile._single_proof(), SAMPLE_TRIAL)
        screen, batches = trial_result('014')
        with patch.dict(screen, 安装核对=OLD_TRIAL), self.assertRaises(ValueError):
            profile._installed(screen, batches, '014')
        # 替换一项后都必须拒绝，不以读取了两次同一份错误的静态记录作为验收依据。
        for change in [dict(msiSha256=OLD_TRIAL['安装包摘要']), dict(ok=False), dict(verified=103), dict(files=103)]:
            with self.subTest(fields=list(change)), patch.dict(self.proof['校验'], change), self.assertRaises(ValueError):
                profile._single_proof()
        with patch.dict(self.proof, 清单摘要=OLD_TRIAL['清单摘要']), self.assertRaises(ValueError):
            profile._single_proof()
        self.manifest = b'changed'
        with self.assertRaises(ValueError):
            profile._single_proof()

    def test_incomplete_static_proof(self):
        """重复字段、缺少核验结果或只有空的构建记录都不能替代单窗静态验包，拒绝时不回显内容。"""
        for raw in (b'{}', b'{"v":1,"v":2}', b'[]', '{"构建":{},"校验":{}}'.encode('utf-8')):
            with self.subTest(size=len(raw)), patch.object(profile, '_single_bytes', return_value=raw), \
                    self.assertRaises(ValueError):
                profile._single_proof()

    def test_trials_have_independent_groups(self):
        """同一换序下的安装版只能写新组。预览和安装回执不得互换，次序只接受已约定的三种。"""
        for order in ARCHIVES:
            with self.subTest(order=order):
                screen, batches = trial_result(order)
                profile._installed(screen, batches, order)
                suffix = '' if order == '014' else '-' + order
                self.assertEqual(profile._group(order, False), group(order))
                self.assertEqual(group(order, source=LEGACY), 'p4-win-installed-load' + suffix)
                self.assertEqual(profile._group(order, True), 'p4-win-single-load' + suffix)
                with self.assertRaises(ValueError):
                    profile._installed(screen, batches, next(candidate for candidate in ARCHIVES if candidate != order))
        with self.assertRaises(ValueError):
            profile._group('../140', True)

    def test_preview_measurement_rules(self):
        """只在内存重建预览报告。旧 401 必须精确识别原值；其余轮与安装版不能借用同一个异常。"""
        for order in ARCHIVES:
            screen, batches = trial_result(order)
            del screen['安装核对']
            # 测试替身有意使用相同窗口、版本和客户端，避免仅凭版本字段误判原件来源。
            data = dict(**screen, 时间='2026-12-01T00:00:00+00:00', 客户端读数=batches, 第三方请求=0,
                        客户端=profile.CLIENT.version, 程序摘要=profile.CLIENT.digest,
                        范围='未安装的普通预览目录树，独立原生 Codex 本机环回，固定虚构响应，非业务调度或远端负载')
            entries = screen['窗口']['实测'][0]['应用抽样'][0]['进程']
            network = next(row for row in entries if row['角色'] == '网络服务')
            if order == '401':
                network['CPU百分比'] = -0.14338596836628056
            self.assertEqual(verify(data, order).year, 2026)
            with patch.dict(network, CPU百分比=-.25), self.assertRaises(ValueError):
                verify(data, order)
            with self.assertRaises(ValueError):
                profile._installed(screen, batches, order)

    def test_installation_identity_and_metrics(self):
        """即使恰好处于旧 401 轮负值的同一采样点，安装版也要独立核实 CPU、工作集和活跃时长。"""
        screen, batches = trial_result('401')
        proof, batch = screen['安装核对'], batches[0]
        sample = screen['窗口']['实测'][0]
        network = next(row for row in sample['应用抽样'][0]['进程'] if row['角色'] == '网络服务')
        # 未核原件、只启动一次、漏进程、未覆盖整个窗口和携带路径都不允许进入存图阶段。
        for row, change in [(proof, dict(安装包摘要='0' * 64)), (proof, dict(清单摘要='f' * 64)),
                            (proof, dict(逐件一致=103)), (proof, dict(新建配置=1)), (proof, dict(启动次数=1)),
                            (screen, dict(重开使用新库=False)), (screen, dict(目录='其他')),
                            (network, dict(CPU百分比=-0.14338596836628056)), (network, dict(峰值工作集KiB=1)),
                            (sample['输入'], dict(合成至读回毫秒=5000)), (sample['输入'], dict(截图=['中文草稿-1.png'])),
                            (batch['各路'][1], dict(环回等待毫秒=900)), (batch['抽样'][0]['进程'][1], dict(CPU百分比=3))]:
            with self.subTest(fields=list(change)), patch.dict(row, change), self.assertRaises(ValueError):
                profile._installed(screen, batches, '401')

    @unittest.skipUnless(profile.os.name == 'nt', '只在 Windows 核对系统路径拼接')
    def test_controller_environment(self):
        """只向安装核验的父驱动提供受控路径。不得透传用户目录、搜索路径、认证或客户端配置。"""
        source = dict(SystemRoot=r'C:\Windows', WINDIR=r'C:\Windows', ProgramFiles=r'C:\Program Files',
                      LOCALAPPDATA=r'C:\虚构\本地', USERPROFILE=r'C:\虚构', PATH='外部', API_KEY='不可继承')
        root = Path(r'C:\虚构\本地\Temp\bandi-load-本轮')
        with patch.object(profile.os, 'environ', source):
            preview = profile._environment(root, installed=False)
            actual = profile._environment(root, installed=True)
        self.assertEqual(preview['LOCALAPPDATA'], str(root))
        self.assertNotIn('ProgramFiles', preview)
        # 核实登记由 Node 直接选取系统自带的 PowerShell，控制器不得搜索额外程序目录或继承宿主路径。
        self.assertEqual(preview['USERPROFILE'], str(root))
        # 指向虚构目录的 USERPROFILE 会影响系统对已登记目录的解析，连真实值也不应传递给安装核验器。
        self.assertNotIn('USERPROFILE', actual)
        self.assertEqual(set(actual), {'TEMP', 'TMP', 'HOME', 'APPDATA', 'LOCALAPPDATA',
                                       'ProgramFiles', 'SystemRoot', 'WINDIR', 'PATH', 'ComSpec', 'PATHEXT'})
        self.assertEqual(actual['LOCALAPPDATA'], source['LOCALAPPDATA'])
        self.assertEqual(actual['ProgramFiles'], source['ProgramFiles'])
        self.assertEqual(actual['PATH'], r'C:\Windows\System32')
        for key in ('TEMP', 'TMP', 'HOME', 'APPDATA'):
            self.assertEqual(actual[key], str(root))
        # 对网络目录、相对位置、越级路径和搜索路径拼接一律拒收，不触碰这些虚构位置。
        for value in (r'\\测试\共享', r'.\外部', r'C:\虚构\..\其他', r'C:\程序;C:\其他'):
            with self.subTest(value=value), patch.object(profile.os, 'environ', {**source, 'ProgramFiles': value}), \
                    self.assertRaises(ValueError):
                profile._environment(root, installed=True)

    @unittest.skipUnless(profile.os.name == 'nt', '实装入口限定 Windows 与仓库工作目录')
    def test_run_without_archive(self):
        """仅在内存构造二进制、摘要和场景边界，复核公开入口选择的读数范围及拒绝隐式降级。"""
        binary = Mock()
        binary.name = 'codex.exe'
        binary.resolve.return_value = binary
        binary.is_absolute.return_value = True
        binary.read_bytes.return_value = b'fixture'
        # 用合成摘要匹配虚构程序，禁用任何临时目录和实际采样入口。不开归档也必须保持相同的身份字段。
        with patch.object(profile, 'CLIENT', version=profile.CLIENT.version, digest=sha256(b'fixture').hexdigest()), \
                patch.object(profile, '_collect', return_value=trial_result('140')) as collect:
            report = profile.run(binary, model='虚构', installed=True, order='140')
            collect.assert_called_once_with(binary, '虚构', '140', True, False)
            self.assertEqual(report['安装核对'], SAMPLE_TRIAL)
            self.assertTrue(report['范围'].startswith('已安装的单窗实窗测试包，'))
            self.assertEqual(report['第三方请求'], 0)
            # 缺清单时必须在动用窗口与客户端之前终止，不能等到存图才发现核验缺失。
            self.manifest = b''
            with self.assertRaises(ValueError):
                profile.run(binary, model='虚构', installed=True, order='140')
            # 字符串和整数不能充当批准开关，也不能退回到普通包。
            for mode in ('false', 1):
                with self.assertRaises(ValueError):
                    profile.run(binary, model='虚构', installed=mode)
            collect.assert_called_once()

    def collect(self, order, *, installed=True, corrupt=False):
        """代替临时目录、客户端和实窗，模拟六帧回执。只记录实际握手标签，保证未通过检查时不给存图许可。"""
        screen, _ = trial_result(order)
        if corrupt:
            screen['安装核对']['新建配置'] = 1
        # 预览与实装的关窗时序有别，旧预览先接收存图指令；实装关窗时先提供待核事实。
        frames = [dict(ready=True), *(dict(done=n) for n in map(int, order))]
        if installed:
            frames.extend([dict(closed=True, receipt=screen), dict(archived=True)])
        else:
            del screen['安装核对']
            frames.extend([dict(closed=True), screen])
        self.port = Mock(side_effect=frames)

        def fake_measure(binary, n, observe, *, enabled, model):
            """只允许虚构参数和有实际客户端的一、四档，触发窗口读数后返回同一批的合成时间轴。"""
            self.assertEqual((binary, enabled, model), ('本轮', True, '虚构'))
            self.assertIn(n, (1, 4))
            observe()
            return trial_batch(n)

        # 全部替身都停留在内存里，连根路径也使用仓库常量，不能创建实际目录或窗口。
        with patch.object(profile, 'TemporaryDirectory', return_value=nullcontext(profile.ROOT)), \
                patch.object(profile, '_window', return_value=nullcontext(self.port)) as window, \
                patch.object(profile, 'measure', side_effect=fake_measure):
            result = profile._collect('本轮', '虚构', order, installed, True)
        window.assert_called_once_with(profile.ROOT, installed=installed)
        return result

    def test_installed_gate(self):
        """三轮都在关闭窗口并校核后才存图。预览沿用原约定，安装失败时不出现任何写入指令。"""
        for order in ARCHIVES:
            screen, batches = self.collect(order)
            self.assertEqual((screen, batches), trial_result(order))
            self.assertEqual([c.args[0] for c in self.port.call_args_list if c.args], [*order, 'archive'])
        preview, _ = self.collect('014', installed=False)
        self.assertNotIn('安装核对', preview)
        with self.assertRaises(ValueError):
            self.collect('401', corrupt=True)
        self.assertEqual([c.args[0] for c in self.port.call_args_list if c.args], list('401'))


class InstalledArchiveTests(unittest.TestCase):
    """只读核对两版实装六轮的报告和十八张原图。所有反例只改内存，绝不重开窗口或测试库。"""

    def test_single_window_rotations(self):
        """三轮新实装均须绑定本轮静态核验原件和三张截图，时间独立晚于上一版的最后一轮。"""
        starts = []
        for order in profile.ORDERS:
            self.assertEqual(group(order, source=SINGLE), profile._group(order, True))
            starts.append(archive(evidence(order, source=SINGLE), order, source=SINGLE))
        self.assertEqual(starts, sorted(set(starts)))
        self.assertGreater(starts[0], verify(evidence('401', source=LEGACY), '401', source=LEGACY))

    def test_single_window_cannot_borrow_old_receipts(self):
        """两代实装版本号相同，拒绝互换范围、身份及原生读数。即使时间恰好相容，整组摘要仍须拒绝拼接。"""
        current = evidence('140', source=SINGLE)
        previous = evidence('140', source=LEGACY)
        for data, expected in ((current, LEGACY), (previous, SINGLE)):
            with self.subTest(expected=expected), self.assertRaises(ValueError):
                verify(data, '140', source=expected)
        # 单改安装凭据不能借用新版范围。两次校验均须在计算图片摘要之前失败。
        for source, target in ((previous, current), (current, previous)):
            expected = SINGLE if target is current else LEGACY
            with patch.dict(target, 安装核对=source['安装核对']), self.assertRaisesRegex(ValueError, '^EVIDENCE$'):
                verify(target, '140', source=expected)
        # 旧实装 140 的活跃时间恰能覆盖新版的两个窗口测量。先验证时间兼容，防止错把时序拒绝当成摘要生效。
        with patch.dict(current, 客户端读数=previous['客户端读数']):
            verify(current, '140', source=SINGLE)
            with self.assertRaisesRegex(ValueError, '^EVIDENCE$'):
                archive(current, '140', source=SINGLE)

    def test_single_window_rejects_negative_cpu(self):
        """把旧预览的负 CPU 复制到新实装同名角色和原生单路，三轮均应在数值核验时拒绝。"""
        for order in profile.ORDERS:
            data = evidence(order, source=SINGLE)
            apps = next(row for row in data['窗口']['实测'] if row['并发'] == 4)
            network = next(row for row in apps['应用抽样'][0]['进程'] if row['角色'] == '网络服务')
            # 应用和客户端分别使用各自的取数源，均不得沿用预览第一点的历史例外。
            client = data['客户端读数'][0]['抽样'][0]['进程'][0]
            for row in (network, client):
                with self.subTest(order=order), patch.dict(row, CPU百分比=-0.14338596836628056), \
                        self.assertRaisesRegex(ValueError, '^COUNTER$'):
                    verify(data, order, source=SINGLE)

    def test_single_window_static_identity(self):
        """只核对单窗静态原件和清单字节；静态通过不代表已实装或完成三轮负载。旧版任何读数均不得补位。"""
        verified = profile._single_proof()
        exact(verified, dict(安装包摘要='c0580c103a9f1dbdc8ce8879f1d95c710ac72c763a7538b005476190309acc4f',
                             清单摘要='c66b785e8195ba143e81284cfee582843357fe0905787b2a7bcdcca7651ca5d9',
                             逐件一致=104, 新建配置=2, 启动次数=2))
        # 保留旧版本的真实窗口、进程和时间，仅核实新入口在完整有效的历史记录面前也会拒绝错误身份。
        for order in INSTALLED_ARCHIVES:
            old = evidence(order, source=LEGACY)
            screen = {key: old[key] for key in ('安装核对', '重开使用新库', '窗口')}
            with self.subTest(order=order), self.assertRaisesRegex(ValueError, '^EVIDENCE$'):
                profile._installed(screen, old['客户端读数'], order)

    def test_installed_rotations(self):
        """三轮独立固定摘要，每档各占过首、中、末位。两个版本的采样不能共用一次测量。"""
        exact(profile.ORDERS, list(INSTALLED_ARCHIVES))
        starts = [archive(evidence(order, source=LEGACY), order, source=LEGACY) for order in INSTALLED_ARCHIVES]
        self.assertEqual(starts, sorted(set(starts)))
        self.assertGreater(starts[0], verify(evidence('401'), '401'))

    def test_reports_cannot_cross_products_or_rounds(self):
        """两个版本使用相同客户端、分辨率和档位，仍必须逐项核实来源，且不能整批挪用同版另一轮的数据。"""
        current = evidence('014', source=LEGACY)
        with self.assertRaises(ValueError):
            verify(current, '014')
        with self.assertRaises(ValueError):
            verify(evidence('014'), '014', source=LEGACY)
        with self.assertRaises(ValueError):
            verify(current, '140', source=LEGACY)
        # 安装版 140 的活跃区间覆盖 014 的窗口。先证实语义上兼容，再验证摘要能发现拼接。
        other = evidence('140', source=LEGACY)
        with patch.dict(current, 客户端读数=other['客户端读数']):
            verify(current, '014', source=LEGACY)
            with self.assertRaisesRegex(ValueError, '^EVIDENCE$'):
                archive(current, '014', source=LEGACY)

    def test_images_cannot_cross_products_or_rounds(self):
        """两版实装互换、借普通版或同版另一轮的空闲截图，均须拒绝同名同尺寸的有效原图。"""
        for version, other in ((LEGACY, SINGLE), (SINGLE, LEGACY)):
            data = evidence('014', source=version)
            target = group('014', source=version)
            for source in (group('014'), group('014', source=other), group('140', source=version)):
                # 只替换参与整组摘要的第一张图，保留真实文件、安全归属、PNG 尺寸和尾块等独立检查。
                images = [read(source if n == '0' else target, '中文草稿-' + n + '.png') for n in '014']
                with self.subTest(source=source, target=target), patch(__name__ + '.read', side_effect=images), \
                        self.assertRaisesRegex(ValueError, '^EVIDENCE$'):
                    archive(data, '014', source=version)

    def test_installed_roles_and_identity(self):
        """安装版 401 第一档不享受旧预览负 CPU 例外。测试严格按身份、角色、并发及时间语义拒绝篡改。"""
        data = evidence('401', source=LEGACY)
        proof = data['安装核对']
        batch = data['客户端读数'][0]
        rows = data['窗口']['实测'][0]['应用抽样'][0]['进程']
        roles = {item['角色']: item for item in rows}
        # 两个 Utility 必须独立在场。只改内存，不依赖重新计算整组摘要兜底。
        for row, change in [(proof, dict(逐件一致=103)), (proof, dict(新建配置=1)),
                            (data, dict(第三方请求=1)), (data, dict(重开使用新库=False)),
                            (roles['网络服务'], dict(CPU百分比=-0.14338596836628056)),
                            (roles['本地服务'], dict(角色='网络服务')), (roles['Tab'], dict(类型='Browser')),
                            (batch, dict(同时活跃数=3)), (batch['各路'][1], dict(环回等待毫秒=500))]:
            with self.subTest(fields=list(change)), patch.dict(row, change), self.assertRaises(ValueError):
                verify(data, '401', source=LEGACY)


class LoadEvidenceTests(unittest.TestCase):
    """只复验同一候选目录树的既有观测。反例逐项改内存副本，不覆盖原报告或产生新测量。"""

    def test_rotations(self):
        """三轮每档恰好各占一次首、中、末位，原件按受控顺序读入，九张截图不得跨轮挪用。"""
        exact(profile.ORDERS, list(ARCHIVES))
        starts = [archive(evidence(order), order) for order in ARCHIVES]
        self.assertEqual(starts, sorted(set(starts)))

    def test_rotation_cannot_borrow_another_group(self):
        """调换整批、原生组序或借一张外部截图，都不得凭相同机器和同名文件通过。"""
        with self.assertRaises(ValueError):
            verify(evidence('014'), '140')
        data = evidence('014')
        other = evidence('140')
        # 014 和 140 两轮的客户端数、组序与测量窗口兼容，仍应识别替换。
        with patch.dict(data, {'客户端读数': other['客户端读数']}), self.assertRaisesRegex(ValueError, '^EVIDENCE$'):
            archive(data, '014')
        # 保留本组真实清单和文件类型检查，只替换参与归档摘要的第一张图。
        images = [read(group('140' if n == '0' else '014'), '中文草稿-' + n + '.png') for n in '014']
        with patch(__name__ + '.read', side_effect=images), self.assertRaisesRegex(ValueError, '^EVIDENCE$'):
            archive(data, '014')

    def reject_changes(self, data, cases):
        """每次只破坏一项业务事实并自动还原，单验语义，不依赖归档摘要兜底。"""
        for record, changes in cases:
            with self.subTest(fields=list(changes)), patch.dict(record, changes), self.assertRaises(ValueError):
                verify(data, '014')

    def test_process_and_timing(self):
        """并发声称、实收、存活和 CPU 必须分别可核，不能把单路的多次读数充作四路。"""
        data = evidence('014')
        batch = data['客户端读数'][-1]
        lane, samples = batch['各路'][0], batch['抽样']
        point = samples[1]['进程'][0]
        # 缩短环回等待，补长收尾，保持总时长正确，检验能否识别中途提前放行。
        early = dict(环回等待毫秒=lane['环回等待毫秒'] - 200, 放行后收尾毫秒=lane['放行后收尾毫秒'] + 200)
        self.reject_changes(data, [
            (lane, early), (lane, dict(等齐毫秒=lane['等齐毫秒'] + 10)),
            (batch, dict(采样起点毫秒=batch['末路实收毫秒'] - 1)), (batch, dict(同时活跃数=3)),
            (batch, dict(抽样=samples[:-1])), (samples[-1], dict(进程=samples[-1]['进程'][:-1])),
            (samples[1], dict(相对毫秒=samples[0]['相对毫秒'])),
            # 同一路次重复、工作集穿过峰值、CPU 脱离时间基准或变成非数值都无效。
            (point, dict(路次=2)), (point, dict(峰值工作集KiB=1)), (point, dict(CPU百分比=1.0)),
            (point, dict(CPU毫秒=float('inf'))), (point, dict(CPU毫秒=False)),
        ])

    def test_window_and_privacy(self):
        """无法识别的字段、进程标识、同类服务顶替、重开旧库及虚构原件路径都应被拒。"""
        data = evidence('014')
        obs = data['窗口']['实测'][0]
        item = next(p for p in obs['应用抽样'][0]['进程'] if p['角色'] == '本地服务')
        self.reject_changes(data, [
            (data, dict(第三方请求=1)), (data, dict(重开使用新库=False)), (obs, dict(并发=False)),
            (item, dict(pid=1)), (item, dict(角色='网络服务')), (item, dict(CPU百分比=-0.14338596836628056)),
            (obs['输入'], dict(截图=['../虚构.png'])), (obs, dict(应用抽样=obs['应用抽样'][:-1])),
        ])

    def test_duplicate_or_partial_frames(self):
        """管道若在关窗前截断、重复键或超限，拒绝当前帧且仅补结束标记，不读取后续伪造终态。"""
        for invalid in (b'{"done":1,"done":4}\n{"closed":true}\n', b'{"done":1}', b' ' * 32768 + b'{}\n'):
            incoming = Queue()
            profile._lines(BytesIO(invalid), incoming)
            self.assertIs(incoming.get_nowait(), False)
            # 出错以后即使紧跟形式正确的关闭帧，也必须以单个结束标记收尾。
            self.assertIsNone(incoming.get_nowait())
            self.assertTrue(incoming.empty())
