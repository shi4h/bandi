"""只在受控宿主内存读取当前第三方目标，不查认证文件、线程、环境密钥或其他提供方。"""
from pathlib import Path
import shutil
import sys
import tomllib

from . import codex_probe as c
from . import project_relay as relay


def selected():
    """读取本人选定的 Responses 入口，构建一次 POST 的配置。只接受明确的第三方内联认证，不猜测备选。"""
    source = Path.home() / '.codex' / 'config.toml'
    try:
        c.require(source.is_file() and not source.is_symlink() and source.stat().st_size <= 4_194_304, 'CONFIG')
        with source.open('rb') as stream:
            settings = tomllib.load(stream)
        # 不解析覆盖层或合并多个账号。调用方只取得模型、基址与唯一 Bearer，不继承客户端自定义请求头。
        key = settings['model_provider']
        c.require(not settings.get('profile') and key not in ('openai', 'shared-memory-on'), 'CONFIG')
        provider = settings['model_providers'][key]
        c.require(provider['wire_api'] == 'responses' and not provider.get('env_key'), 'CONFIG')
        # 明文仅限本人已同意的虚构材料。正文、头和固定路径由同一个受控传输再次核对。
        value = relay.RelayConfig(provider['base_url'], settings['model'], provider['experimental_bearer_token'],
                                  allow_http=True, limit=1)
        relay._check_config(value)
        relay._target(value)
        return value
    except Exception:
        # TOML、路径、URL 等异常可能含配置原文，离开异常上下文后只交固定码。
        pass
    raise ValueError('CONFIG')


def question_entry():
    """返回当前 PATH 中的个人问答 CLI 入口（Path）。保留 npm 链接所在目录供隔离宿主再次查找。"""
    entry = shutil.which('codex' if sys.platform == 'darwin' else 'codex.cmd')
    c.require(entry is not None, 'CLIENT')
    return Path(entry).absolute()


def question_binary():
    """返回 npm 安装的个人问答程序（Path），缺失时拒绝。启动前仍需按平台核对版本及文件摘要。"""
    entry = question_entry()
    if sys.platform == 'darwin':
        # npm 的 bin/codex 指向 @openai/codex/bin/codex.js，不能误用桌面应用的同名命令。
        wrapper = entry.resolve(strict=True)
        c.require(wrapper.parts[-4:] == ('@openai', 'codex', 'bin', 'codex.js'), 'CLIENT')
        package = wrapper.parents[1]
        relative = Path('@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex')
        for modules in (package / 'node_modules', package.parents[1]):
            candidate = modules / relative
            if candidate.is_file():
                return candidate.resolve(strict=True)
        raise ValueError('CLIENT')
    # 同名桌面程序属于项目验证批次，不能在个人客户端缺失时替换。
    vendor = 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor'
    return (entry.parent / vendor / 'x86_64-pc-windows-msvc/bin/codex.exe').resolve(strict=True)
