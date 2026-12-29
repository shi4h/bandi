"""无调试启动的离线反例。只造临时空库，不读取用户登记或使用窗口接口。"""
from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from . import w20_desk_native as native


class EighthCandidate(unittest.TestCase):
    """用虚构的脱敏回执隔离查询器和预算，不读取实际包或工作区。"""

    def test_workspace(self):
        """在独立临时根模拟同机并存与二次进入。旧目录保留原标记，只有本版父目录可被新建或复用。"""
        with TemporaryDirectory(prefix='bandi-desk-test-') as directory:
            parent = Path(directory).resolve(strict=True)
            # 同机留有第六、第七版工作区时，本轮启动也只能选择全新父根。
            old = {parent / f'BandiW20Workspace{i}' for i in (6, 7)}
            for folder in old:
                folder.mkdir()
                (folder / '虚构标记').write_bytes(b'old')
            with patch.object(native.w20_desk.os, 'environ', {'LOCALAPPDATA': str(parent)}):
                current = native.w20_desk._parent()
                self.assertEqual(current, parent / 'BandiW20Workspace8')
                self.assertEqual(native.w20_desk._parent(), current)
            self.assertEqual(set(parent.iterdir()), old | {current})
            self.assertEqual(list(current.iterdir()), [])
            for folder in old:
                self.assertEqual((folder / '虚构标记').read_bytes(), b'old')

    def test_occupied(self):
        """第八候选父目录名称被文件占用时只报错，不删除替代件，也不改用旧候选或另建其他根。"""
        with TemporaryDirectory(prefix='bandi-desk-test-') as directory:
            parent = Path(directory).resolve(strict=True)
            occupied = parent / 'BandiW20Workspace8'
            occupied.write_bytes(b'occupied')
            with patch.object(native.w20_desk.os, 'environ', {'LOCALAPPDATA': str(parent)}):
                self.assertRaises(FileExistsError, native.w20_desk._parent)
            self.assertEqual(list(parent.iterdir()), [occupied])
            self.assertEqual(occupied.read_bytes(), b'occupied')

    def test_registration(self):
        """隔离查询及摘要读取，验证固定角色、最低环境和第八包专用预算。旧根或同版冒名均不能签发。"""
        lookup = self.enterContext(patch.object(native.subprocess, 'run'))
        registry = self.enterContext(patch.object(native.w20_budget, '_registered', return_value=('a', 'b')))
        self.enterContext(patch.object(native, '_identity'))
        env = {'BANDI_CODEX_RUNTIME': '虚构', 'PATH': '虚构系统目录'}
        # 内存假数据不指向实际工作区，也没有账户、授权或真实登记标识。
        sample = dict(产品='Bandi W20 Candidate 8', 版本='0.1.0', 安装位置='LocalAppDataFolder/BandiW20Candidate8',
                      当前用户=True, 产品状态=5, 本地功能状态=3, 组件标记=107, 文件数=107, 总字节=100)
        lookup.return_value = SimpleNamespace(returncode=0, stdout=json.dumps(sample).encode())
        self.assertEqual(native._candidate('node', env), (('a', 'b'), sample))
        # 不调用系统登记器，通过替身调用参数核对固定用途和最少环境。
        self.assertEqual(lookup.call_args.args[0], ['node', native.STATE, '--w20-r8'])
        self.assertEqual(lookup.call_args.kwargs['env'], {'PATH': env['PATH']})
        registry.assert_called_once_with(eighth=True)
        registry.reset_mock()
        # 单项变化应在取预算摘要之前拒绝，避免误将不同产品的摘要与本次登记混用。
        older = ['', *map(str, range(2, 8))]
        wrong = [dict(产品='Bandi W20 Candidate' + (' ' + number if number else '')) for number in older]
        wrong.extend(dict(安装位置='LocalAppDataFolder/BandiW20Candidate' + number) for number in older)
        for change in [*wrong, dict(版本='0.1.1'), dict(当前用户=1), dict(组件标记=True, 文件数=True), dict(附加项='虚构')]:
            lookup.return_value.stdout = json.dumps({**sample, **change}).encode()
            with self.assertRaisesRegex(ValueError, '^REGISTRATION$'):
                native._candidate('node', env)
        registry.assert_not_called()


class GitCondition(unittest.TestCase):
    """只让替身处理子进程与安装检查。不得打开窗口，也不接触真实工作区、Git 或控制器。"""

    def setUp(self):
        """固定假系统目录与客户端占位值，用来验证正式参数保留且探测不接收问答配置。"""
        self.env = {'SystemRoot': r'C:\虚构系统', 'PATH': r'C:\虚构系统\System32;D:\Git\cmd',
                    'BANDI_CODEX_RUNTIME': '虚构运行时'}
        self.system = r'C:\虚构系统\System32'

    def test_switch(self):
        """开关不可叠加或指定环境，拒绝发生在批次生成之前。"""
        self.assertIs(native._without_git([]), False)
        self.assertIs(native._without_git(['--without-git']), True)
        for args in [['--without-git'] * 2, ['--without-git', '虚构'], ['--r6'], ['--r7'], ['--r8'], ['--without-git=true']]:
            self.assertRaisesRegex(ValueError, '^DESK_ARGS$', native._without_git, args)

    def test_private_path(self):
        """仅修改本批进程副本的搜索路径。拒绝同名冲突、路径分隔符插入和开关类型混淆。"""
        expected = dict(self.env)
        self.assertEqual(native._process_env(self.env, False), expected)
        self.assertEqual(native._process_env(self.env, True), dict(expected, PATH=self.system))
        self.assertEqual(self.env, expected)
        for change in [dict(Path='虚构'), dict(SystemRoot='虚构'), dict(SystemRoot=r'C:\虚构;D:\Git\cmd')]:
            self.assertRaisesRegex(ValueError, '^DESK_PATH$', native._process_env, dict(expected, **change), True)
        self.assertRaisesRegex(ValueError, '^DESK_PATH$', native._process_env, expected, 1)

    def test_probe(self):
        """两组分别核对同一程序和搜索路径，拒绝相反、失败和夹带输出的探测结果。"""
        run = self.enterContext(patch.object(native.subprocess, 'run'))
        identity = self.enterContext(patch.object(native, '_identity'))
        for missing in [True, False]:
            batch = SimpleNamespace(env=native._process_env(self.env, missing), check=Mock(), node='测试节点')
            run.return_value = SimpleNamespace(returncode=0, stdout=b'0' if missing else b'1')
            self.assertIs(native._git_detected(batch, missing), not missing)
            # 启动器必须用同一函数判定工具，额外运行时配置不得进入独立观察环境。
            identity.assert_called_with(native.GIT_TOOLS, True)
            batch.check.assert_called_once()
            args = run.call_args.args[0]
            self.assertEqual(args[:3], [batch.node, '--input-type=module', '--eval'])
            self.assertIn('localGitTool()', args[3])
            self.assertEqual(run.call_args.kwargs['cwd'], native.ROOT)
            self.assertEqual(run.call_args.kwargs['env'], {'SystemRoot': self.env['SystemRoot'], 'PATH': batch.env['PATH']})
            # 核验不能仅按退出码判定，尤其不能将无输出写成未检出。
            for code, data in [(0, b'1' if missing else b'0'), (1, run.return_value.stdout), (0, b''), (0, b'0\n')]:
                run.return_value = SimpleNamespace(returncode=code, stdout=data)
                self.assertRaisesRegex(ValueError, '^GIT_', native._git_detected, batch, missing)
        run.reset_mock()
        self.assertRaisesRegex(ValueError, '^DESK_PATH$', native._git_detected, batch, True)
        run.assert_not_called()

    def test_unused(self):
        """无 Git 也必须明确消费手动握手。只收一次完整的未用帧，不把提前退出、空回包或追加帧写成零传输。"""
        frame = b'{"unused":true}\n'
        native._unused(SimpleNamespace(returncode=0, stdin=BytesIO(), stdout=BytesIO(frame)))
        for code, data in [(0, b''), (0, frame * 2), (0, b'{"unused":1}\n'), (1, frame)]:
            with BytesIO() as incoming, BytesIO(data) as response:
                child = SimpleNamespace(returncode=code, stdin=incoming, stdout=response)
                self.assertRaises(ValueError, native._unused, child)

    def test_two_rounds(self):
        """隔离启动与登记后核对两组都走原有一库两启，不因缺 Git 省略第二次核验或容许工具中途变化。"""
        batch = SimpleNamespace(env=self.env, node='测试节点', check=Mock())
        self.enterContext(patch.object(native, '_prepare', return_value=batch))
        probe = self.enterContext(patch.object(native, '_git_detected'))
        before = (('虚构包', '虚构清单'), {'文件数': 99})
        candidate = self.enterContext(patch.object(native, '_candidate', return_value=before))
        rounds = self.enterContext(patch.object(native, '_round', return_value='本批原件'))
        # 仅测试控制流，不把替身输出当作真实启动记录。
        for missing in [True, False]:
            candidate.reset_mock()
            rounds.reset_mock()
            probe.side_effect = [not missing, not missing]
            result = native._exercise('本批', missing)
            self.assertIs(result['检出Git'], not missing)
            self.assertEqual(candidate.call_args_list, [call(batch.node, batch.env)] * 2)
            self.assertEqual(rounds.call_args_list, [call(batch), call(batch, '本批原件')])
        probe.side_effect = [False, True]
        self.assertRaisesRegex(ValueError, '^GIT_CHANGED$', native._exercise, '本批', True)


class FreshWorkspace(unittest.TestCase):
    """每例仅造本次目录下的最小文件样本。测试用身份与空表不进入运行入口，也不能签发真实许可。"""

    def setUp(self):
        """用全新临时父根提供当前测试独占的登记与 SQLite 空库，禁止通过参数指向现有目录。"""
        folder = self.enterContext(TemporaryDirectory(prefix='bandi-native-test-'))
        self.parent = Path(folder).resolve(strict=True)
        self.root = self.parent / 'bandi-org-AbC987'
        self.root.mkdir()
        (self.parent / native.MARKER).mkdir()
        for name in ('profile', '商城研发', '虚构资料', '文档导出'):
            (self.root / name).mkdir()
        self.record = self.parent / native.INDEX
        self.record.write_text(json.dumps(dict(version=1, folder=self.root.name, seal='1' * 64)), encoding='utf8')
        self.database = self.root / 'profile' / native.FILE
        self.database.touch(exist_ok=False)
        # 只用空表检验计数与头部约束，不创建员工、消息、认证或任何执行能力。
        with closing(sqlite3.connect(self.database)) as db:
            db.execute('PRAGMA application_id=0x42445233')
            db.execute('PRAGMA user_version=1')
            for table in ('chats', 'attempts', 'organization_answers', 'local_tasks', 'task_runs', 'queue_items',
                          'queue_attempts', 'queue_calls', 'plan_versions', 'lead_tasks', 'auth_actions',
                          'review_tasks', 'org_resources'):
                db.execute('CREATE TABLE ' + table + '(example INTEGER)')
            db.executemany('INSERT INTO chats VALUES(?)', [(1,), (2,)])
            db.commit()

    def test_database(self):
        """正常空库可核，出现任职问答即拒绝。核对过程不能改写文件。"""
        before = self.database.read_bytes()
        native._empty(self.database)
        self.assertTrue(self.database.read_bytes() == before)
        with closing(sqlite3.connect(self.database)) as db:
            db.execute('INSERT INTO organization_answers VALUES(1)')
            db.commit()
        with self.assertRaisesRegex(ValueError, '^ACTIVITY$'):
            native._empty(self.database)

    def test_replaced(self):
        """同名同内容复制仍是另一物理件。重开必须比对完整登记，不能只比较程序名或头部。"""
        previous = native._registration(self.parent)
        prior = self.database.with_suffix('.prior')
        self.database.rename(prior)
        self.database.write_bytes(prior.read_bytes())
        self.assertTrue(previous != native._registration(self.parent))

    def test_sidecar(self):
        """即便日志为空也不是可直接只读的关闭状态。拒绝由 SQLite 恢复或删除任何临时日志。"""
        log = Path(str(self.database) + '-journal')
        log.touch(exist_ok=False)
        with self.assertRaisesRegex(ValueError, '^DB_SIDECAR$'):
            native._empty(self.database)
        self.assertTrue(log.exists())

    def test_transmission(self):
        """任何计量文件都应让纯启动核对中止，不因没有业务行或文件为空推断零调用。"""
        (self.database.parent / 'meter.jsonl').touch(exist_ok=False)
        with self.assertRaisesRegex(ValueError, '^TRANSPORT$'):
            native._empty(self.database)

    def test_other_workspace(self):
        """同类根多于一份时不能按顺序挑选现成目录，拒绝另一个空样本。"""
        (self.parent / 'bandi-org-XyZ789').mkdir()
        with self.assertRaisesRegex(ValueError, '^ROOT_COUNT$'):
            native._registration(self.parent)

    def test_other_version(self):
        """拒绝交付库以外的同名审批库，头部变化必须在打开 SQLite 之前被识别。"""
        with closing(sqlite3.connect(self.database)) as db:
            db.execute('PRAGMA application_id=0x42445033')
        with self.assertRaisesRegex(ValueError, '^DB_HEADER$'):
            native._empty(self.database)

    def test_ticket(self):
        """重复启动必须实际消费新许可。只生成未消费的临时标记不算成功退出。"""
        marker = self.root / ('.w19-' + 'a' * 64)
        marker.mkdir()
        with self.assertRaisesRegex(ValueError, '^TICKETS$'):
            native._used(self.parent, 1)
        marker.rename(Path(str(marker) + '.used'))
        native._used(self.parent, 1)

    def test_wrong_window(self):
        """离线只核对关闭前守卫。作业内窗口已变化时绝不向任何窗口发消息，不调用系统窗口接口。"""
        job = SimpleNamespace(bind=Mock(return_value=123), close=Mock(), windows=Mock(return_value=(2, 12)), post=Mock())
        with self.assertRaisesRegex(ValueError, '^CLOSE_TARGET$'):
            native._Job.close_window(job, (1, 11))
        job.close.assert_called_once_with(123)
        job.post.assert_not_called()
