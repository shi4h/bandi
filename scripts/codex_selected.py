"""只在受控宿主内存读取当前第三方目标，不查认证文件、线程、环境密钥或其他提供方。"""
from pathlib import Path
import shutil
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


def question_binary():
    """沿本机安装的 CLI 查找 P1 程序，链接只用于定位，启动仍须复核真实文件摘要。"""
    entry = shutil.which('codex.cmd')
    c.require(entry is not None, 'CLIENT')
    # 同名桌面程序属于项目验证批次，不能在个人客户端缺失时替换。
    vendor = 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor'
    return (Path(entry).parent / vendor / 'x86_64-pc-windows-msvc/bin/codex.exe').resolve(strict=True)
