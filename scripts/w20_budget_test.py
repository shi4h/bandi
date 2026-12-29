"""W20 预算离线正反例。只在临时目录内写虚构登记及读数，禁用实际程序、安装和引擎。"""
from contextlib import redirect_stdout
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from . import w20_budget as subject
from . import win_accept_report as report
from .test_win_accept_report import _nine


def _save(path, data):
    """以临时文件模拟本轮脱敏归档，返回实际写入字节的摘要，连末尾换行都计入清单。"""
    raw = (json.dumps(data, ensure_ascii=False) + '\n').encode()
    path.write_bytes(raw)
    return sha256(raw).hexdigest()


def _inputs(folder):
    """复用九组时序夹具，明确构造虚构的候选与达标样本，所有外部凭据和正式登记均不参与。"""
    rows = _nine()
    files = [dict(path=f'虚构文件{i}', size=1000) for i in range(8)]
    digest = _save(folder / 'manifest.json', dict(version='0.1.0', files=files))
    pin = "export const w20Package=Object.freeze({package:'" + 'b' * 64 + "',manifest:'" + digest + "'})"
    (folder / 'w20-first.mjs').write_text('// 虚构独立登记\n' + pin, encoding='utf8')
    # 上游测试的五个应用角色各 1%，另将每个客户端调整为 1%。必须保留无差值的起始帧。
    for index, row in enumerate(rows):
        row['结果']['window']['launchMs'] = 900 + index
        for sample in row['结果']['clients']['samples']:
            if sample['cpuMs'] is not None:
                sample.update(cpuMs=4, cpuPercent=1)
        # 两个产品同版本号，借此验证登记和安装目录也必须逐项匹配。
        row['原件']['清单'] = digest
        row['原件']['安装'].update(产品='Bandi W20 Candidate', 安装位置='LocalAppDataFolder/BandiW20Candidate', 总字节=8000)
    proof = rows[0]['原件']
    static = dict(ok=True, msiSha256=proof['包'], version='0.1.0', arch='x64', scope='per-user',
                  files=8, verified=8, bytes=8000, root=proof['安装']['安装位置'])
    # 登记单独写，避免虚构样本的内存别名导致修改实装值时连同核对件一起变化。
    _save(folder / '安装核对.json', proof['安装'])
    _save(folder / '静态核验.json', dict(构建=dict(sha256=proof['构建'], version='0.1.0'), 清单摘要=digest, 校验=static))
    return rows


class CandidateBudgetTests(unittest.TestCase):
    """按命令行入口验证同版实装、按轮判定和脱敏失败，所有读取均隔离到本例新建目录。"""

    def setUp(self):
        """建立当前反例专用的新归档与九个互异路径，解析器仍读取真实文件并按摘要复核。"""
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.pin = self.folder / 'w20-first.mjs'
        self.enterContext(patch.object(subject, 'PIN', self.pin))
        self.enterContext(patch.object(subject, 'ARCHIVE', self.folder))
        # 旧版重算不能碰新版尚未生成的登记、静态报告或真实预算。每版均指向不同的临时位置，按用例显式生成。
        for ordinal, key in enumerate(('SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH', 'EIGHTH'), 2):
            self.enterContext(patch.object(subject, key + '_PIN', self.folder / getattr(subject, key + '_PIN').name))
            self.enterContext(patch.object(subject, key + '_ARCHIVE', self.folder / f'r{ordinal}'))
        # 不覆盖生产模块或已保存实测。用相同文件名检验不同目录下重复主体的识别能力。
        self.rows = _inputs(self.folder)
        self.registration = self.folder / '安装核对.json'
        self.paths = [self.folder / str(i) / 'result.json' for i in range(9)]
        for path in self.paths:
            path.parent.mkdir()

    def _run(self, status=2, *, paths=None, saved=None, flags=()):
        """重写本例的虚构结果，回读脱敏标准输出，检查错误不会泄露字符串或局部达标。"""
        for path, row in zip(self.paths, self.rows, strict=True):
            _save(path, row)
        args = [self.registration, *(self.paths if paths is None else paths)]
        if saved:
            args = ['--check', saved, *args]
        args = [*flags, *args]
        # 程序无权从出错路径推断新一轮测量。状态码单独区分实测超线与证据无效。
        with redirect_stdout(StringIO()) as out:
            code = subject.main(list(map(str, args)))
        raw = out.getvalue()
        self.assertNotIn(str(self.folder), raw)
        self.assertNotIn('私密示例', raw)
        result = json.loads(raw)
        # 缺证时不得显示可误作通过的子集或实发为零的消耗结论。
        self.assertEqual(code, status, result.get('原因'))
        self.assertIs(result['有效'], status != 2)
        if status == 2:
            self.assertEqual(set(result), {'有效', '原因'})
        else:
            self.assertIs(result['本机达标'], status == 0)
        return result

    def _fourth(self):
        """新建完整第四套虚构原件。前三套只需固定摘要，绝不尝试从已发布目录取得旧版或尚未产出的本版预算。"""
        self.assertEqual(subject.FOURTH_PIN.name, 'w20-fourth.mjs')
        self.assertEqual(subject.THIRD_PIN.name, 'w20-third.mjs')
        original = self.pin.read_text('utf8')
        for path, pack, listing in [(subject.SECOND_PIN, '2', '3'), (subject.THIRD_PIN, '4', '5')]:
            text = original.replace('b' * 64, pack * 64).replace(self.rows[0]['原件']['清单'], listing * 64)
            path.write_text(text, encoding='utf8')
        return self._edition(4)

    def _edition(self, number):
        """只在本例下按轮次创建完整虚构原件。件数、字节及版本刻意相同，产品、包、构建和清单均独立。"""
        self.assertEqual(subject.FIFTH_PIN.name, 'w20-fifth.mjs')
        self.assertEqual(subject.SIXTH_PIN.name, 'w20-sixth.mjs')
        self.assertEqual(subject.SEVENTH_PIN.name, 'w20-candidate.mjs')
        self.assertEqual(subject.EIGHTH_PIN, subject.SEVENTH_PIN)
        # 轮次映射独立列出，不复用被测方法的结果，确保跨轮选错即报错。
        archive, pin, package, build = {
            4: (subject.FOURTH_ARCHIVE, subject.FOURTH_PIN, 'e', 'f'),
            5: (subject.FIFTH_ARCHIVE, subject.FIFTH_PIN, '8', '9'),
            6: (subject.SIXTH_ARCHIVE, subject.SIXTH_PIN, '6', '7'),
            7: (subject.SEVENTH_ARCHIVE, subject.SEVENTH_PIN, 'c', 'd'),
            8: (subject.EIGHTH_ARCHIVE, subject.EIGHTH_PIN, 'a', 'b'),
        }[number]
        archive.mkdir()
        manifest = dict(version='0.1.0', files=[dict(path=f'第{number}版虚构文件{i}', size=1000) for i in range(8)])
        digest = _save(archive / 'manifest.json', manifest)
        # 所有摘要仅供当前临时根，不能导入或改写仓内真实登记。
        text = "export const w20Package=Object.freeze({package:'" + package * 64 + "',manifest:'" + digest + "'})"
        # 同一文件冻结七版、新增八版。只在虚构根封入八版数据，保留原始七版声明不做替换。
        if number == 7:
            pending = text.replace(package * 64, '0' * 64).replace(digest, '1' * 64)
            text = text.replace('w20Package', 'seventhPackage') + '\n' + pending
        if number == 8:
            text = pin.read_text('utf8').splitlines()[0] + '\n' + text
        pin.write_text(text, encoding='utf8')
        # 九次测量、安装记录和静态核对必须同时就绪。未生成前的路径检查不能充当跨版本拒绝的理由。
        for row in self.rows:
            row['原件'].update(构建=build * 64, 包=package * 64, 清单=digest)
            row['原件']['安装'].update(产品=f'Bandi W20 Candidate {number}', 安装位置=f'LocalAppDataFolder/BandiW20Candidate{number}')
        state = self.rows[0]['原件']['安装']
        _save(self.registration, state)
        static = dict(ok=True, msiSha256=package * 64, version='0.1.0', arch='x64', scope='per-user',
                      files=8, verified=8, bytes=8000, root=state['安装位置'])
        _save(archive / '静态核验.json', dict(构建=dict(sha256=build * 64, version='0.1.0'), 清单摘要=digest, 校验=static))
        return self._run(0, flags=[f'--r{number}'])

    def test_recompute(self):
        """24 项本机指标共用本人确认的上限，三轮原始值、15 次实传和空档无计量均可追溯。"""
        result = self._run(0)
        groups = result['档位']
        self.assertEqual((result['逻辑核数'], result['实传请求数'], result['Token'], result['费用']), (4, 15, 450, None))
        self.assertEqual([g['外发次数'] for g in groups], [0, 3, 12])
        self.assertEqual([g['Token'] for g in groups], [None, 90, 360])
        # 每轮合成六字草稿都需保留，空档无传输，非空档的中转等待不得计入本机判定。
        self.assertEqual(result['合成输入保稿次数'], 9)
        self.assertEqual([g['指标']['工作集MiB']['上限'] for g in groups], [700, 850, 1300])
        self.assertEqual([g['指标']['CPU百分比']['最大'] for g in groups], [5, 6, 9])
        self.assertEqual([len(g['指标']) for g in groups], [6, 9, 9])
        self.assertNotIn('单列观察', groups[0])
        # 4 路等齐时间和 1000 毫秒以上中转时间不属于提议交给窗口后的可见延迟。
        self.assertEqual(groups[2]['指标']['提议到卡片显示毫秒']['最大'], 9)
        self.assertGreater(groups[2]['交互与执行']['发完至末块毫秒']['最大'], 1000)
        self.assertEqual([r['Token'] for r in groups[2]['三轮']], [120] * 3)
        self.assertEqual(groups[2]['指标']['启动至草稿可见毫秒']['三轮最大值'], [902, 904, 906])

    def test_strict_identity(self):
        """双向拒绝 W19 与 W20 互用；单项换包、换登记与安装前目录均不能算本轮。"""
        self.assertFalse(report.summarize(self.rows)['有效'])
        self.assertFalse(report.summarize(_nine(), candidate=True)['有效'])
        proof = self.rows[3]['原件']
        for key, value in [('来源', '安装输入树'), ('原件复核', 1), ('构建', 'e' * 64), ('清单', 'd' * 64), ('包', 'a' * 64)]:
            with self.subTest(key=key), patch.dict(proof, {key: value}):
                self._run()
        # 九份都换同一个摘要时，仍须由独立登记阻断，不能只看样本之间一致。
        for row in self.rows:
            row['原件']['包'] = 'e' * 64
        self._run()

    def test_registration(self):
        """登记中的重复字段、额外载荷和伪造当前用户状态必须被拒绝，核对文件不允许再包一层。"""
        state = self.rows[0]['原件']['安装']
        for payload in (dict(实装=state), dict(state, 当前用户=1), dict(state, 备注='私密示例')):
            _save(self.registration, payload)
            self._run()
        self.registration.write_text('{"状态":1,"状态":1}', encoding='utf8')
        self._run()

    def test_windows_utf8(self):
        """Windows 导出的两份核对件允许 UTF-8 标记；仍要求解析后每个字段与本次重算一致。"""
        result = self._run(0)
        saved = self.folder / '本机核对.json'
        saved.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8-sig')
        self.registration.write_text(json.dumps(self.rows[0]['原件']['安装'], ensure_ascii=False), encoding='utf-8-sig')
        self._run(0, saved=saved)

    def test_repaired_is_not_first(self):
        """安装号和清单即便相同，产品和目录仍须匹配所选用途。跨用九组中的任意一份均整体失败。"""
        self.enterContext(patch.object(subject, 'SECOND_PIN', self.pin))
        self.enterContext(patch.object(subject, 'SECOND_ARCHIVE', self.folder))
        self._run(0)
        self.assertFalse(subject.evaluate(self.registration, self.paths, second=True)['有效'])
        for index, row in enumerate(self.rows):
            row['原件']['安装'].update(产品='Bandi W20 Candidate 2', 安装位置='LocalAppDataFolder/BandiW20Candidate2')
            _save(self.paths[index], row)
        # 仍按原始字节核实安装和清单，不能只篡改九份测量的显示名称。
        _save(self.registration, self.rows[0]['原件']['安装'])
        original = self.folder / '静态核验.json'
        receipt = json.loads(original.read_text('utf8'))
        receipt['校验']['root'] = self.rows[0]['原件']['安装']['安装位置']
        _save(original, receipt)
        self.assertTrue(subject.evaluate(self.registration, self.paths, second=True)['本机达标'])
        self.assertFalse(subject.evaluate(self.registration, self.paths)['有效'])
        self.rows[5]['原件']['安装']['产品'] = 'Bandi W20 Candidate'
        _save(self.paths[5], self.rows[5])
        self.assertFalse(subject.evaluate(self.registration, self.paths, second=True)['有效'])

    def test_third_product(self):
        """三套产品同号。第三套仅能显式选择，任一份换成二版、或同时请求两个版本，都应拒绝汇总。"""
        self.enterContext(patch.object(subject, 'THIRD_PIN', self.pin))
        self.enterContext(patch.object(subject, 'THIRD_ARCHIVE', self.folder))
        # 先运行首版正控，确保下方拒绝来自版本差异，不能把尚未生成结果文件的缺件当成版本拦截。
        self._run(0)
        self.assertFalse(subject.evaluate(self.registration, self.paths, third=True)['有效'])
        for path, row in zip(self.paths, self.rows, strict=True):
            row['原件']['安装'].update(产品='Bandi W20 Candidate 3', 安装位置='LocalAppDataFolder/BandiW20Candidate3')
            _save(path, row)
        # 安装核对和静态核验必须跟九份原始记录一并重建，不能只更换命令行参数。
        _save(self.registration, self.rows[0]['原件']['安装'])
        original = self.folder / '静态核验.json'
        receipt = json.loads(original.read_text('utf8'))
        receipt['校验']['root'] = self.rows[0]['原件']['安装']['安装位置']
        _save(original, receipt)
        self.assertTrue(subject.evaluate(self.registration, self.paths, third=True)['本机达标'])
        self._run(0, flags=['--r3'])
        self.assertFalse(subject.evaluate(self.registration, self.paths, second=True)['有效'])
        # 非布尔值不会因看起来为真就成为一次有效选择。
        for values in (dict(second=True, third=True), dict(third=1), dict(third='r3')):
            with self.assertRaises(report.Invalid):
                subject._registered(**values)
            with self.assertRaises(report.Invalid):
                subject.evaluate(self.registration, self.paths, **values)
        self.rows[7]['原件']['安装']['产品'] = 'Bandi W20 Candidate 2'
        _save(self.paths[7], self.rows[7])
        self.assertFalse(subject.evaluate(self.registration, self.paths, third=True)['有效'])

    def test_fourth(self):
        """第四包命令复算原预算；计量和费用保持原口径，同版输入多一毫秒也不能复用先前通过结论。"""
        first = self._run(0)
        result = self._fourth()
        self.assertEqual(subject._registered(fourth=True), (result['包'], result['清单']))
        self.assertEqual(first['档位'], result['档位'])
        self.assertEqual([g['Token'] for g in result['档位']], [None, 90, 360])
        self.assertEqual((result['费用'], result['实传请求数'], result['Token']), (None, 15, 450))
        # 缺少已核预算时只能明确失败。随后实际写入本例汇总，重算值须逐字段匹配。
        saved = self.folder / '第四套三轮预算.json'
        self._run(saved=saved, flags=['--r4'])
        _save(saved, result)
        self._run(0, saved=saved, flags=['--r4'])
        _save(saved, first)
        self._run(saved=saved, flags=['--r4'])
        # 达到上限与超过上限分开，不得为第四包调宽本人已确认的 24 项判断。
        self.rows[4]['结果']['window']['launchMs'] = 1000
        self._run(0, flags=['--r4'])
        self.rows[4]['结果']['window']['launchMs'] = 1001
        self._run(1, flags=['--r4'])
        self.rows[1]['结果']['transmission']['lanes'][0]['tokens'] = None
        self._run(flags=['--r4'])

    def test_fourth_mixed(self):
        """跨版、同时选择、产品与路径部分借用及伪造版号均不能参与预算，拒绝发生在读取无关原件之前。"""
        self._fourth()
        for flags in [[], ['--r2'], ['--r3'], ['--r4', '--r4'], ['--r3', '--r4'], ['--r4', '--r2'], ['--r5']]:
            with self.subTest(flags=flags):
                self._run(flags=flags)
        for kwargs in [dict(fourth=1), dict(fourth='--r4'), dict(second=True, fourth=True), dict(third=True, fourth=True)]:
            with self.assertRaises(report.Invalid):
                subject._registered(**kwargs)
            with self.assertRaises(report.Invalid):
                subject.evaluate(self.registration, self.paths, **kwargs)
        # 每次只改一项，其他八份与第四包完整匹配。安装字段的假值不可借同一版本或安装件数蒙混。
        for key, value in [('产品', 'Bandi W20 Candidate 3'), ('安装位置', 'LocalAppDataFolder/BandiW20Candidate3')]:
            with patch.dict(self.rows[7]['原件']['安装'], {key: value}):
                self._run(flags=['--r4'])
        for candidate in [1, 4, '--r4', 'Bandi W20 Candidate 4', report.W20_R2, report.W20_R3]:
            with self.assertRaises(report.Invalid):
                report._proof(self.rows[0]['原件'], candidate=candidate)

    def test_fourth_registration(self):
        """封版期间即使第四包的其他字段全部匹配，也禁止借用前三版中的任一包或清单摘要。"""
        self._fourth()
        current = subject._registered(fourth=True)
        for previous in (subject.PIN, subject.SECOND_PIN, subject.THIRD_PIN):
            saved = previous.read_text('utf8')
            pair = subject._digest_pair(previous)
            for original, borrowed in zip(pair, current, strict=True):
                previous.write_text(saved.replace(original, borrowed), encoding='utf8')
                with self.assertRaises(report.Invalid):
                    subject._registered(fourth=True)
            previous.write_text(saved, encoding='utf8')
        # 复核第四版时不得借用首版的有效静态记录。即便只调换清单目录，也必须拒绝。
        with patch.object(subject, 'FOURTH_ARCHIVE', self.folder):
            self._run(flags=['--r4'])
        self._run(0, flags=['--r4'])

    def test_fifth(self):
        """第五包必须单独登记并按原三轮预算复算。新包尚未生成时，第四包也能使用原来的核对单。"""
        fourth = self._fourth()
        saved = self.folder / '本轮预算.json'
        _save(saved, fourth)
        subject.FIFTH_PIN.write_text('export const w20Package=null', encoding='utf8')
        self.assertRaises(report.Invalid, subject._registered, fifth=True)
        self._run(0, saved=saved, flags=['--r4'])
        # 同一组读数配另一套完整原件，指标相同，前版汇总仍不得代替新版核对件。
        fifth = self._edition(5)
        self.assertEqual(subject._registered(fifth=True), (fifth['包'], fifth['清单']))
        self.assertEqual(fourth['档位'], fifth['档位'])
        self.assertEqual((fifth['费用'], fifth['实传请求数'], fifth['Token']), (None, 15, 450))
        self._run(saved=saved, flags=['--r5'])
        _save(saved, fifth)
        self._run(0, saved=saved, flags=['--r5'])
        # 超线与缺证各自保留原状态码。不能在迁移版别时更换本人已确认的阈值。
        self.rows[4]['结果']['window']['launchMs'] = 1001
        self._run(1, flags=['--r5'])
        self.rows[1]['结果']['transmission']['lanes'][0]['tokens'] = None
        self._run(flags=['--r5'])

    def test_fifth_mixed(self):
        """禁止第五批与之前任一批混用。错开关、带额外标志或把普通数字当版别对象均不得核实。"""
        self._fourth()
        self._edition(5)
        for flags in [[], ['--r2'], ['--r3'], ['--r4'], ['--r4', '--r5'], ['--r5', '--r5'], ['--r5', '--r4'], ['--r6']]:
            self._run(flags=flags)
        for kwargs in [dict(fifth=1), dict(fifth='--r5'), dict(fifth=True, fourth=True), dict(fifth=True, second=True)]:
            self.assertRaises(report.Invalid, subject._registered, **kwargs)
            self.assertRaises(report.Invalid, subject.evaluate, self.registration, self.paths, **kwargs)
        # 核对器必须同时拒绝同版号冒名和装错目录，任一份原件不符均不得计入。
        for key, value in [('产品', 'Bandi W20 Candidate 4'), ('安装位置', 'LocalAppDataFolder/BandiW20Candidate4')]:
            with patch.dict(self.rows[7]['原件']['安装'], {key: value}):
                self._run(flags=['--r5'])
        for candidate in [True, 5, '--r5', 'Bandi W20 Candidate 5', report.W20_R2, report.W20_R3, report.W20_R4]:
            self.assertRaises(report.Invalid, report._proof, self.rows[0]['原件'], candidate=candidate)

    def test_fifth_registration(self):
        """新登记即使仅借旧包或清单的一个摘要也拒绝。保留旧登记，只在本例伪造第五批文件。"""
        self._fourth()
        self._edition(5)
        current = subject._registered(fifth=True)
        saved = subject.FIFTH_PIN.read_text('utf8')
        for previous in (subject.PIN, subject.SECOND_PIN, subject.THIRD_PIN, subject.FOURTH_PIN):
            for borrowed in subject._digest_pair(previous):
                for original in current:
                    subject.FIFTH_PIN.write_text(saved.replace(original, borrowed), encoding='utf8')
                    self.assertRaises(report.Invalid, subject._registered, fifth=True)
        # 指错静态核对目录同样不能通过，恢复正确的本轮目录后应能再次计算。
        subject.FIFTH_PIN.write_text(saved, encoding='utf8')
        with patch.object(subject, 'FIFTH_ARCHIVE', subject.FOURTH_ARCHIVE):
            self._run(flags=['--r5'])
        self._run(0, flags=['--r5'])

    def test_sixth(self):
        """第六候选未登记时拒收本版，仍能只读复算第五版。生成虚构登记后两套汇总互不替换。"""
        self._fourth()
        fifth = self._edition(5)
        saved = self.folder / '旧版预算.json'
        _save(saved, fifth)
        subject.SIXTH_PIN.write_text('export const w20Package=null', encoding='utf8')
        self.assertRaises(report.Invalid, subject._registered, sixth=True)
        self._run(0, saved=saved, flags=['--r5'])
        # 相同读数也必须绑定原候选的包、清单与九份记录，不能借用旧汇总。
        sixth = self._edition(6)
        self.assertEqual(subject._registered(sixth=True), (sixth['包'], sixth['清单']))
        self.assertEqual(sixth['档位'], fifth['档位'])
        self._run(saved=saved, flags=['--r6'])
        _save(saved, sixth)
        self._run(0, saved=saved, flags=['--r6'])
        # 旧版已确认的阈值保持不动。超线仍保留指标，少一笔计量则不得出局部报告。
        self.rows[4]['结果']['window']['launchMs'] = 1001
        self._run(1, flags=['--r6'])
        self.rows[1]['结果']['transmission']['lanes'][0]['tokens'] = None
        self._run(flags=['--r6'])

    def test_sixth_mixed(self):
        """禁止借用同版号登记或跨批选择。检查九份中的单一异件、非布尔开关与重复参数。"""
        self._fourth()
        self._edition(5)
        self._edition(6)
        for flags in [[], ['--r2'], ['--r3'], ['--r4'], ['--r5'], ['--r5', '--r6'], ['--r6', '--r6'], ['--r7']]:
            self._run(flags=flags)
        # API 不能因参数为真值就选择本轮，命令行与函数均须拒绝同时指定两个批次。
        for kwargs in [dict(sixth=1), dict(sixth='--r6'), dict(sixth=True, fifth=True), dict(sixth=True, second=True)]:
            self.assertRaises(report.Invalid, subject._registered, **kwargs)
            self.assertRaises(report.Invalid, subject.evaluate, self.registration, self.paths, **kwargs)
        for key, value in [('产品', 'Bandi W20 Candidate 5'), ('安装位置', 'LocalAppDataFolder/BandiW20Candidate5')]:
            with patch.dict(self.rows[7]['原件']['安装'], {key: value}):
                self._run(flags=['--r6'])
        # 拒绝把同名字符串或另一批正式选择器当作本批产品。
        for candidate in [True, 6, '--r6', 'Bandi W20 Candidate 6', report.W20_R5]:
            self.assertRaises(report.Invalid, report._proof, self.rows[0]['原件'], candidate=candidate)

    def test_sixth_registration(self):
        """即使原包名称、大小均匹配，任何历史包与清单的摘要或指针混用也必须失败。"""
        self._fourth()
        self._edition(5)
        self._edition(6)
        current = subject._registered(sixth=True)
        saved = subject.SIXTH_PIN.read_text('utf8')
        # 包冒用清单和清单冒用包也要检查，不能只排除同名字段相等。
        for previous in (subject.PIN, subject.SECOND_PIN, subject.THIRD_PIN, subject.FOURTH_PIN, subject.FIFTH_PIN):
            for borrowed in subject._digest_pair(previous):
                for original in current:
                    subject.SIXTH_PIN.write_text(saved.replace(original, borrowed), encoding='utf8')
                    self.assertRaises(report.Invalid, subject._registered, sixth=True)
        # 同一路径不能让新版本越过前置登记比对。错指静态归档时同样不能重算。
        subject.SIXTH_PIN.write_text(saved, encoding='utf8')
        with patch.object(subject, 'SIXTH_PIN', subject.FIFTH_PIN):
            self.assertRaises(report.Invalid, subject._registered, sixth=True)
        with patch.object(subject, 'SIXTH_ARCHIVE', subject.FIFTH_ARCHIVE):
            self._run(flags=['--r6'])
        self._run(0, flags=['--r6'])

    def _through_sixth(self):
        """用前版已核实的同一虚构夹具逐轮生成登记，返回第六版汇总。绝不读取真实预算或当前安装。"""
        self._fourth()
        self._edition(5)
        return self._edition(6)

    def test_seventh(self):
        """核实第七包未登记及误用旧汇总时均停用。原第六包不依赖新包，九份读数重算时仍沿用旧阈值。"""
        sixth = self._through_sixth()
        saved = self.folder / '复算.json'
        _save(saved, sixth)
        subject.SEVENTH_PIN.write_text('export const w20Package=Object.freeze({package:null,manifest:null})', encoding='utf8')
        self.assertRaises(report.Invalid, subject._registered, seventh=True)
        self._run(0, saved=saved, flags=['--r6'])
        # 同号程序、相同采样读数仍不足以通过，必须有第七版自己的登记及汇总。
        seventh = self._edition(7)
        self.assertEqual(subject._registered(seventh=True), (seventh['包'], seventh['清单']))
        self.assertEqual(seventh['档位'], sixth['档位'])
        self._run(saved=saved, flags=['--r7'])
        _save(saved, seventh)
        self._run(0, saved=saved, flags=['--r7'])
        # 维持原预算状态码，超线和缺证不是同一种结论。
        self.rows[4]['结果']['window']['launchMs'] = 1001
        self._run(1, flags=['--r7'])
        self.rows[1]['结果']['transmission']['lanes'][0]['tokens'] = None
        self._run(flags=['--r7'])

    def test_seventh_mixed(self):
        """第七版回执只接受显式本轮开关；未知、重复、非布尔和跨版选择都须拦在读取结果之前。"""
        self._through_sixth()
        self._edition(7)
        for flags in [[], ['--r6'], ['--r6', '--r7'], ['--r7', '--r7'], ['--r7', '--r6'], ['--r8']]:
            self._run(flags=flags)
        # 版别现在用关键字集合传入。即使未知开关值为假，也不允许漏选后意外按首版读取。
        with patch.object(report, '_read', side_effect=AssertionError('不应开始读原始报告')):
            for values in [dict(seventh=1), dict(seventh='--r7'), dict(seventh=True, sixth=True),
                           dict(seventh=True, second=True), dict(ninth=False), dict(seventh=True, extra=False)]:
                self.assertRaises(report.Invalid, subject._registered, **values)
                self.assertRaises(report.Invalid, subject.evaluate, self.registration, self.paths, **values)
        # 第九份结果中只换产品或只换目录，依然整组拒绝。
        for key, value in [('产品', 'Bandi W20 Candidate 6'), ('安装位置', 'LocalAppDataFolder/BandiW20Candidate6')]:
            with patch.dict(self.rows[8]['原件']['安装'], {key: value}):
                self._run(flags=['--r7'])

    def test_seventh_registration(self):
        """历史原件逐项保持只读。第七包与任意历史包交叉使用单个摘要、指向旧文件或旧静态目录均拒绝。"""
        self._through_sixth()
        self._edition(7)
        current = subject._registered(seventh=True)
        saved = subject.SEVENTH_PIN.read_text('utf8')
        old = (subject.PIN, subject.SECOND_PIN, subject.THIRD_PIN, subject.FOURTH_PIN, subject.FIFTH_PIN, subject.SIXTH_PIN)
        # 还要拒绝把历史清单冒充包，或历史包冒充清单。这里只更换本例临时位置的最新登记。
        for previous in old:
            for borrowed in subject._digest_pair(previous):
                for original in current:
                    subject.SEVENTH_PIN.write_text(saved.replace(original, borrowed), encoding='utf8')
                    self.assertRaises(report.Invalid, subject._registered, seventh=True)
        # 原件身份取自选择器，不应因为版本指针错位而跳过对照。
        subject.SEVENTH_PIN.write_text(saved, encoding='utf8')
        with patch.object(subject, 'SEVENTH_PIN', subject.SIXTH_PIN):
            self.assertRaises(report.Invalid, subject._registered, seventh=True)
        with patch.object(subject, 'SEVENTH_ARCHIVE', subject.SIXTH_ARCHIVE):
            self._run(flags=['--r7'])
        self._run(0, flags=['--r7'])

    def test_eighth(self):
        """在两个具名声明共存时检查历史可读、占位未授权以及八版独立核对。不得套用旧汇总或更改预算。"""
        self._through_sixth()
        seventh = self._edition(7)
        saved = self.folder / '复算.json'
        _save(saved, seventh)
        # 当前版未登记时七版保持可读。即使两个字段互不相同，全零包和全一清单仍是未封版的占位。
        self.assertRaises(report.Invalid, subject._registered, eighth=True)
        self._run(0, saved=saved, flags=['--r7'])
        eighth = self._edition(8)
        self.assertEqual(subject._registered(seventh=True), (seventh['包'], seventh['清单']))
        self.assertEqual(subject._registered(eighth=True), (eighth['包'], eighth['清单']))
        # 仍是三轮 24 项，原始观测相同也不能跨批查验。额外未知开关不能触发另一批重算。
        self.assertEqual(eighth['档位'], seventh['档位'])
        self._run(saved=saved, flags=['--r8'])
        for flags in [[], ['--r7'], ['--r8', '--r7'], ['--r8', '--r8'], ['--r9']]:
            self._run(flags=flags)
        _save(saved, eighth)
        self._run(0, saved=saved, flags=['--r8'])
        # 旧身份和目录均不能借用。超预算与缺少实传用量继续区分为两种失败。
        for key, value in [('产品', 'Bandi W20 Candidate 7'), ('安装位置', 'LocalAppDataFolder/BandiW20Candidate7')]:
            with patch.dict(self.rows[8]['原件']['安装'], {key: value}):
                self._run(flags=['--r8'])
        self.rows[4]['结果']['window']['launchMs'] = 1001
        self._run(1, flags=['--r8'])
        self.rows[1]['结果']['transmission']['lanes'][0]['tokens'] = None
        self._run(flags=['--r8'])

    def test_eighth_registration(self):
        """同一份双声明只读一次，按身份选取，跨七批借用任一包或清单、额外声明和部分占位都必须拒绝。"""
        self._through_sixth()
        self._edition(7)
        self._edition(8)
        current = subject._registered(eighth=True)
        saved = subject.EIGHTH_PIN.read_text('utf8')
        # 使用七套完整登记反查，不依赖磁盘真实候选。冻结版引用通过声明取得，不能由最后一行反推。
        old = (subject.PIN, subject.SECOND_PIN, subject.THIRD_PIN, subject.FOURTH_PIN, subject.FIFTH_PIN, subject.SIXTH_PIN)
        borrowed = [*subject._registered(seventh=True), '0' * 64, '1' * 64]
        for path in old:
            borrowed.extend(subject._digest_pair(path))
        for replacement in borrowed:
            for original in current:
                subject.EIGHTH_PIN.write_text(saved.replace(original, replacement), encoding='utf8')
                self.assertRaises(report.Invalid, subject._registered, eighth=True)
        frozen, live = saved.splitlines()
        # 缺行、双声明互换或注释伪装一律拒绝。拒绝后不走首版或任意旧候选。
        for wrong in [live, frozen, live + '\n' + frozen, saved + '\n' + live, '// ' + saved, saved.replace('seventhPackage', 'w20Package')]:
            subject.EIGHTH_PIN.write_text(wrong, encoding='utf8')
            self.assertRaises(report.Invalid, subject._registered, eighth=True)
        subject.EIGHTH_PIN.write_text(saved, encoding='utf8')
        with patch.object(subject, 'EIGHTH_ARCHIVE', subject.SEVENTH_ARCHIVE):
            self._run(flags=['--r8'])
        with patch.object(report, '_read', side_effect=AssertionError('不应开始读原始报告')):
            for args in [dict(eighth=True, seventh=True), dict(eighth=1), dict(eighth='--r8'), dict(eighth=True, ninth=False)]:
                self.assertRaises(report.Invalid, subject.evaluate, self.registration, self.paths, **args)
        self._run(0, flags=['--r8'])

    def test_candidate(self):
        """未登记、注释中的假登记、清单字节变化和部分静态核验均须使整个预算无效。"""
        pin = self.pin.read_text(encoding='utf8')
        for replaced in ('// ' + pin.splitlines()[-1], pin + '\n' + pin, pin.replace("'" + 'b' * 64 + "'", 'null')):
            self.pin.write_text(replaced, encoding='utf8')
            self._run()
        self.pin.write_text(pin, encoding='utf8')
        # 即使 JSON 内容仍然相同，也不能更换受控原始清单。
        manifest = self.folder / 'manifest.json'
        original = manifest.read_bytes()
        manifest.write_bytes(original + b'\n')
        self._run()
        manifest.write_bytes(original)
        # 保留安装件数而减少已验证件数，不允许用自报 ok 抵消差异。
        path = self.folder / '静态核验.json'
        obj = json.loads(path.read_text(encoding='utf8'))
        obj['校验']['verified'] -= 1
        _save(path, obj)
        self._run()

    def test_duplicate_and_rotation(self):
        """缺轮、顺序错误、多个路径复制同一组并修改时间均须拒绝，不能补缺。"""
        self._run(paths=self.paths[:-1])
        self._run(paths=self.paths[3:] + self.paths[:3])
        self._run(paths=self.paths[:3] + [self.paths[1]] + self.paths[4:])
        self.rows[3]['结果'] = self.rows[1]['结果']
        self._run()

    def test_sources_and_nulls(self):
        """空载无客户基线，实传有且仅有一次实际请求与有效计量，不能借环回、占用、假值或缺帧冒充。"""
        idle, single, four = [row['结果'] for row in self.rows[:3]]
        mutations = [(self.rows[1], '实际外发模式', False), (idle['clients'], 'complete', False),
                     (idle['transmission'], 'requests', 1), (idle['window']['running'], 'occupied', 1),
                     (single['transmission'], 'source', 'loopback'), (single['transmission'], 'requests', 2),
                     (single['transmission']['lanes'][0], 'tokens', None), (single['transmission']['lanes'][0], 'tokens', True),
                     (four['clients']['samples'][0], 'cpuPercent', 0), (four['clients']['samples'][4], 'cpuMs', None),
                     (four['window']['input'], 'persisted', False), (four['window']['input'], 'savedMs', 900),
                     (four['transmission'], 'inFlightMs', 0), (four['window']['complete'], 'simulated', 1)]
        # 每次只改一处，避免某条错误被另一条防线挡住后误算通过。
        for obj, key, value in mutations:
            with self.subTest(key=key, value=value), patch.dict(obj, {key: value}):
                self._run()

    def test_max_and_archive(self):
        """原始某一轮达到上限可通过，多一毫秒即超线，修改归档达标结论无法通过再次重算。"""
        window = self.rows[4]['结果']['window']
        window['launchMs'] = 1000
        self._run(0)
        window['launchMs'] += 1
        result = self._run(1)
        # 一项超线仍保留其余轮的真实测量和明细；篡改结果才拒绝整份证据。
        self.assertEqual([g['达标'] for g in result['档位']], [True, True, False])
        saved = self.folder / '预算.json'
        _save(saved, result)
        self._run(1, saved=saved)
        _save(saved, dict(result, 本机达标=True))
        self._run(saved=saved)


if __name__ == '__main__':
    unittest.main()
