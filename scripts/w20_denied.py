"""T08 本轮隔离反例。只向独占回环配置执行拒绝检查；不允许实际模型回包、个人目录或第二个接收方。"""
from contextlib import contextmanager
from hashlib import file_digest
import os
from pathlib import Path
from select import select
import shutil
import subprocess

from . import codex_probe as c
from . import project_codex
from . import win_accept_drift as drift
from .codex_trial import _strict


def _stamp(path):
    """只核对文件身份、长度与时间。后续检查沿用原件，桌面和报告均不携带路径或内容。"""
    identity = drift._identity(path)
    stat = path.lstat()
    return identity, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def _digest(path):
    """流式核对已指定的程序原件，读前和读后必须同一文件。仅对公开客户端做摘要比对。"""
    before = _stamp(path)
    with path.open('rb') as reader:
        value = file_digest(reader, 'sha256').hexdigest()
    c.require(before == _stamp(path), 'PROGRAM_CHANGED')
    return value


def _copy_program(home, original):
    """只拷贝已有 W17 专用程序的固定版本。问答宿主在启动之前按自己的摘要拒绝，不能改装原件。"""
    other = project_codex.CLIENT
    c.require(other.version == '0.180.0-alpha.5.1' and c.AGENT == '0.180.0', 'DENIED_VERSION')
    c.require(original.name.lower() == 'codex.exe' and other.digest != c.BINARY and _digest(original) == other.digest,
              'DENIED_BINARY')
    # 只建隔离 npm 定位所需的固定形状。空入口供 question_binary 定位，不执行任何脚本，也不复制个人包装器。
    cli = home / 'fixture-cli'
    cli.mkdir()
    (cli / 'codex.cmd').touch(exist_ok=False)
    vendor = cli / 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor'
    binary = vendor / 'x86_64-pc-windows-msvc/bin/codex.exe'
    binary.parent.mkdir(parents=True)
    with original.open('rb') as source, binary.open('xb') as target:
        shutil.copyfileobj(source, target)
    # 不用硬链接或重定向。即使副本有误也不允许用实际全局版本兜底。
    c.require(drift._identity(binary) != drift._identity(original) and _digest(binary) == other.digest,
              'DENIED_COPY')
    return cli, binary


def _copy_node(runtime, cli):
    """在本批隔离入口复用同一 Node 字节。答复前的取样器必需此程序，不允许回退到全局命令目录。"""
    source = (Path(runtime['node']) / 'node.exe').resolve(strict=True)
    replica = cli / 'node.exe'
    c.require(source.name.lower() == 'node.exe' and cli == Path(runtime['home']) / 'fixture-cli' and
              cli == cli.resolve() and cli.is_dir(), 'DENIED_NODE')
    # 只带入已选取样器程序。缺失它会在检查 Codex 摘要前就异常，不能归因为程序版本已被拒绝。
    digest = _digest(source)
    with source.open('rb') as reader, replica.open('xb') as writer:
        shutil.copyfileobj(reader, writer)
    c.require(_digest(replica) == digest == _digest(source) and _stamp(source) != _stamp(replica), 'DENIED_NODE')
    return [source, replica]


def _isolate(local):
    """只用 A06 本批运行时。独立进程先确认 HOME 与桌面问答解析的目标都是本次指定项，不读取调用者配置。"""
    runtime = local.runtime
    home = Path(runtime['home'])
    scratch = Path(runtime['scratch'])
    c.require(home.resolve() == home and home == local.path.parents[1] and home.name.startswith('bandi-drift-'),
              'DENIED_HOME')
    c.require(scratch.resolve() == scratch and scratch.name.startswith('bandi-questions-') and scratch != home,
              'DENIED_HOME')
    env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR')}
    env.update(USERPROFILE=str(home), TEMP=str(scratch), TMP=str(scratch), PYTHONNOUSERSITE='1',
               PATH=';'.join((runtime['node'], runtime['cli'])))
    return dict(cwd=runtime['repo'], env=env, stderr=subprocess.DEVNULL, stdout=subprocess.PIPE, timeout=40)


def _verify_locator(local):
    """仅在受控有效配置上做对照，确认所选文件和唯一回环目标确实可解析。程序、地址和认证不进入输出。"""
    code = """import sys,json
from pathlib import Path
from scripts import codex_selected as s
data=json.loads(sys.stdin.buffer.readline())
if Path.home()!=Path(data['home']) or s.question_binary()!=Path(data['binary']):
    raise SystemExit(1)
x=s.selected()
if x.model!='gpt-6.3-astra' or x.base_url!=data['target']:
    raise SystemExit(1)
"""
    runtime = local.runtime
    fields = dict(home=runtime['home'], binary=runtime['binary'], target=local.target.base_url)
    result = subprocess.run([runtime['python'], '-B', '-X', 'utf8', '-c', code],
                            input=c.encode(fields), **_isolate(local))
    c.require(result.returncode == 0 and not result.stdout, 'DENIED_LOCATOR')


def _deny_provider(local):
    """把刚核对过的虚构目标改为已知串用配置标识。保持型号、回环端口和一次性认证原样，不修改任何真实设置。"""
    c.require(drift._identity(local.path) == local.before and drift._identity(local.spare) == local.after,
              'DENIED_FILE')
    valid = local.path.read_bytes()
    c.require(valid == local.spare.read_bytes() and valid.count(b'drift') == 2, 'DENIED_FILE')
    # 只向新文件写出这一处区别，避免未验证的配置语法错误也被算作跨范围拒绝。
    changed = local.path.with_name('forbidden.toml')
    with changed.open('xb') as stream:
        stream.write(valid.replace(b'drift', b'shared-memory-on'))
    new_id = drift._identity(changed)
    changed.replace(local.path)
    c.require(drift._identity(local.path) == new_id and new_id != local.before, 'DENIED_FILE')


def _blocked(local, reason):
    """独立启动同一问答宿主，只写一次核验意图，不答复任何出站挑战。只接受一帧精确拒绝码。"""
    argv = [local.runtime['python'], '-B', '-X', 'utf8', '-m', 'scripts.codex_host']
    result = subprocess.run(argv, input=b'{"op":"verify"}\n', **_isolate(local))
    rows = result.stdout.splitlines()
    c.require(result.returncode == 0 and len(rows) == 1 and
              _strict(c.decode_object(rows[0]), dict(op='blocked', reason=reason)), 'DENIED_REASON')


def _window(version):
    """与同版驱动约定完整的阻断回执。桌面未把摘要错误纳入细分白名单，实际拒绝原因只由独立宿主核对。"""
    return dict(操作='脚本代点', 来源='本机隔离反例', 场景='T08', 原窗拒绝码='UNVERIFIED' if version else 'CONFIG',
                核验点击=1, 原窗阻断=True, 同库重开=1, 原稿逐字相同=True, 受理=0, 新增主窗=0,
                截图=['T08-原窗阻断-1280.png', 'T08-阻断后重开-1024.png'])


class _Denied:
    """仅在一套 A06 本机隔离根建一组反例。禁止用场景参数指定文件、客户端或目标，不开放重试。"""

    def __init__(self, local, mode):
        """使用原临时配置，版本组另以本机已有的项目程序副本构成另一版本。保留所有原件身份供收尾。"""
        c.require(mode in ('qdenied', 'qversion'), 'DENIED_MODE')
        self.local, self.runtime, self.mode = local, local.runtime, mode
        self.used, self.version = False, mode == 'qversion'
        self.original = Path(self.runtime['binary'])
        nodes = []
        if self.version:
            source = shutil.which('codex.exe')
            c.require(source, 'DENIED_SOURCE')
            self.original = Path(source).resolve(strict=True)
            cli, binary = _copy_program(Path(self.runtime['home']), self.original)
            # Node 与原 npm 客户端可能共目录，管道会先搜该目录，导致实窗取回原版而非隔离副本。
            # 独立复制必要的取样器，不运行 npm 包装器。两项搜索路径都限定在本批，定位和拒绝码须分别通过。
            nodes = _copy_node(self.runtime, cli)
            self.runtime.update(node=str(cli), cli=str(cli), binary=str(binary))
        self.paths = [self.original, Path(self.runtime['binary']), local.spare, *nodes]
        self.stamps = [_stamp(path) for path in self.paths]

    def check(self):
        """独占本机端口不作答。任何排队连接、配置或程序身份变化都使本轮无效，不能记为没有收件。"""
        c.require(not select([self.local.server], [], [], 0)[0], 'DENIED_RECEIVED')
        c.require([_stamp(path) for path in self.paths] == self.stamps, 'DENIED_CHANGED')
        if self.version:
            c.require(_digest(self.original) == project_codex.CLIENT.digest and
                      _digest(Path(self.runtime['binary'])) == project_codex.CLIENT.digest, 'DENIED_BINARY')

    def verify(self, exchange):
        """先用可解析配置确认定位，再核对单一变更下的独立宿主与桌面阻断，关窗后才交付不可重放的统计。"""
        c.require(not self.used, 'DENIED_USED')
        self.used = True
        self.check()
        _verify_locator(self.local)
        if not self.version:
            _deny_provider(self.local)
        self.paths.append(self.local.path)
        self.stamps.append(_stamp(self.local.path))
        reason = 'BINARY_CHANGED' if self.version else 'CONFIG'
        _blocked(self.local, reason)
        self.check()
        # 本批不返回验证码、模拟四证或外部答复。桌面阻断与重开必须由真实窗口独立检查。
        result = exchange(dict(scenario='w20', mode=self.mode))
        c.require(_strict(result, _window(self.version)), 'DENIED_WINDOW')
        self.check()
        return dict(result, 边界='客户端版本不匹配' if self.version else '已知串用配置', 独立宿主拒绝码=reason,
                    本机收件=0, 外部请求=0, 原配置未变=True, 原程序未变=True,
                    版本对照=[c.AGENT, project_codex.CLIENT.version] if self.version else [])


@contextmanager
def session(mode):
    """只允许两个明确反例。复用本轮临时 HOME 和独占回环地址，窗口控制器退出后再核实无额外连接。"""
    c.require(mode in ('qdenied', 'qversion'), 'DENIED_MODE')
    with drift.session() as local:
        example = _Denied(local, mode)
        yield example
        c.require(example.used, 'DENIED_UNUSED')
        example.check()
