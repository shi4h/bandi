"""所有样本指向新建虚构目录，不探测本机用户、不启动工具或网络。"""
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from . import codex_selected as selection


class SelectionTest(unittest.TestCase):
    """只允许一个明确、可重验的第三方目标，不能把其他账号或认证原文拼进诊断。"""

    def setUp(self):
        """以新临时根替代用户目录，同时准备未选的第二提供方，防止读错目标仍通过。"""
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.enterContext(patch.object(Path, 'home', return_value=root))
        self.file = root / '.codex/config.toml'
        self.file.parent.mkdir()
        self.config = '''model = "sample"
model_provider = "chosen"
[model_providers.other]
base_url = "https://wrong.invalid"
experimental_bearer_token = "other"
[model_providers.chosen]
wire_api = "responses"
base_url = "http://fiction.invalid/v1"
experimental_bearer_token = "fiction-only"
'''

    def test_selected(self):
        """只读指定目标，原配置保持原样且限制一次请求。替换账号时重查立即失配。"""
        self.file.write_text(self.config, 'utf-8')
        cfg = selection.selected()
        self.assertEqual((cfg.base_url, cfg.model, cfg.token), ('http://fiction.invalid/v1', 'sample', 'fiction-only'))
        self.assertEqual(cfg.limit, 1)
        self.assertNotIn('fiction-only', repr(cfg))
        self.assertEqual(self.file.read_text('utf-8'), self.config)
        self.file.write_text(self.config.replace('fiction-only', 'changed'), 'utf-8')
        self.assertNotEqual(selection.selected(), cfg)

    @unittest.skipUnless(sys.platform == 'darwin', '仅在 Mac 核对 npm 链接布局')
    def test_mac_entry(self):
        """用临时 npm 布局核对 Mac 链接寻址。拒绝同名桌面程序，即使该程序位于 PATH 首位。"""
        root = self.file.parent.parent
        package = root / 'node_modules/@openai/codex'
        wrapper = package / 'bin/codex.js'
        wrapper.parent.mkdir(parents=True)
        wrapper.touch()
        entry = root / 'codex'
        entry.symlink_to(wrapper)
        self.enterContext(patch.object(selection.shutil, 'which', return_value=str(entry)))
        with self.assertRaisesRegex(ValueError, '^CLIENT$'):
            selection.question_binary()
        for parent in (root, package):
            binary = parent / 'node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex'
            binary.parent.mkdir(parents=True)
            binary.touch()
            self.assertEqual(selection.question_binary(), binary)
        entry.unlink()
        entry.touch()
        with self.assertRaisesRegex(ValueError, '^CLIENT$'):
            selection.question_binary()

    def test_namespaced_model(self):
        """只接受一个提供方前缀，核对原名逐字保留。空段、跳级、查询和过长名称不得触发传输。"""
        for model in ('group/sample', '/sample', 'group/', 'a/b/c', '../sample', 'group/..', 'a/b?c', 'a/' + 'b' * 79):
            with self.subTest(model=model):
                self.file.write_text(self.config.replace('"sample"', '"' + model + '"'), 'utf-8')
                if model == 'group/sample':
                    self.assertEqual(selection.selected().model, model)
                else:
                    with self.assertRaisesRegex(ValueError, '^CONFIG$'):
                        selection.selected()

    def test_ambiguous(self):
        """未选、受禁目标、非法主机和多重身份都不能查其他文件或泄露 TOML 原文。"""
        for config in ('', 'profile = "alt"\n'+self.config, self.config.replace('chosen', 'shared-memory-on'),
                       self.config.replace('responses', 'chat'), self.config.replace('chosen', 'missing', 1),
                       self.config.replace('fiction.invalid', 'fiction.invalid?token'),
                       self.config+'env_key = "OTHER"\n', self.config+'malformed = "fiction-only'):
            self.file.write_text(config, 'utf-8')
            with self.assertRaisesRegex(ValueError, '^CONFIG$') as exc:
                selection.selected()
            self.assertIsNone(exc.exception.__context__)
