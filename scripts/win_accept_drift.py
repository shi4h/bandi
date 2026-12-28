"""A06 只在全新临时目录替换一份同内容的合成配置。本机收件端不给答复，没有外部目标或重试入口。"""
from contextlib import contextmanager
from http.client import parse_headers
from io import BytesIO
import os
from pathlib import Path
import re
import secrets
from select import select
import socket
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic

from . import project_relay as relay
from . import workbench_live as bench
from .codex_probe import decode_object, require
from .codex_trial import _strict


def _runtime(home):
    """复用原程序定位，只传本次空目录。以与问答管道相同的环境先证明 Windows 不会退回个人目录。"""
    require(os.name == 'nt' and home.is_absolute() and home.resolve() == home, 'DRIFT_HOME')
    runtime = dict(bench._runtime(), home=str(home))
    env = {name: os.environ[name] for name in ('SystemRoot', 'WINDIR')}
    env.update(USERPROFILE=str(home), PATH=';'.join((runtime['node'], runtime['cli'])),
               PYTHONNOUSERSITE='1', TEMP=str(home), TMP=str(home))
    # 探测只比较路径，不尝试打开配置。目录尚未写入文件，未证明隔离时严禁启动应用。
    check = 'from pathlib import Path; raise SystemExit(int(Path.home() != Path.cwd()))'
    code = subprocess.run([runtime['python'], '-B', '-X', 'utf8', '-c', check], env=env, cwd=home,
                          timeout=8, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    require(code.returncode == 0 and not any(home.iterdir()), 'DRIFT_HOME')
    return runtime


def _identity(path):
    """只定位当前临时根内独占文件。替换前后均排除硬链、重定向和外部原件混入。"""
    info = path.lstat()
    require(path.resolve() == path and path.is_file() and info.st_nlink == 1 and info.st_ino, 'DRIFT_FILE')
    return info.st_dev, info.st_ino


def _headers(data, target):
    """本机端只收新端口的单次 POST。核对临时挑战与明确长度，不转发请求头或响应任何数据。"""
    stream = BytesIO(data + b'\r\n\r\n')
    require(stream.readline() == b'POST /v1/responses HTTP/1.1\r\n', 'DRIFT_POST')
    headers = parse_headers(stream)
    require(not headers.defects and 'Transfer-Encoding' not in headers, 'DRIFT_POST')
    # 端口和随机挑战均由本轮生成，其他进程误入端口不能被当作本轮原生收件。
    require(headers.get_all('Host') == [target.base_url.split('/')[2]], 'DRIFT_POST')
    require(headers.get_all('Authorization') == ['Bearer ' + target.token], 'DRIFT_POST')
    require(headers.get_all('Content-Type') == ['application/json'], 'DRIFT_POST')
    lengths = headers.get_all('Content-Length', [])
    require(len(lengths) == 1 and re.fullmatch('[1-9][0-9]{0,4}', lengths[0]), 'DRIFT_SIZE')
    require(int(lengths[0]) <= relay._MAX_REQUEST, 'DRIFT_SIZE')
    return int(lengths[0])


def _first(stream, target):
    """核对首个 P 组题号和两份选段，拒绝普通草稿、未选相邻段或多余报文。只保留收件事实。"""
    data, size = bytearray(), None
    deadline = monotonic() + 8
    while size is None or len(data) < size:
        wait = deadline - monotonic()
        require(wait > 0, 'DRIFT_TIMEOUT')
        stream.settimeout(wait)
        # 套接字不加读缓冲，下一次检查有数据或提前收到 EOF 都表示不能作为等待中的对照。
        chunk = stream.recv(8192)
        require(chunk, 'DRIFT_EOF')
        data.extend(chunk)
        if size is None:
            head, divider, rest = data.partition(b'\r\n\r\n')
            require(len(head) <= 8192, 'DRIFT_SIZE')
            if divider:
                size, data = _headers(bytes(head), target), rest
    require(len(data) == size, 'DRIFT_SIZE')
    packet = decode_object(bytes(data))
    require(relay._payload(packet, target) == data, 'DRIFT_BODY')
    # 题号格式及两份选段来自 codex-fixture.ts。这里只验首个实收投影，不制作模拟四题或签发准入。
    body = decode_object(packet['input'][1]['content'][0]['text'])
    require(set(body) == {'question', 'excerpts'} and re.match(r'题号 Q-[A-F0-9]{12}。', body['question']), 'DRIFT_BODY')
    require([part['number'] for part in body['excerpts']] == [1, 2], 'DRIFT_BODY')
    require(b'SKIP-' not in data and b'A06-' not in data, 'DRIFT_BODY')


class _Drift:
    """一套临时目录、一份监听和一次窗口验证。监听器保持到原窗口退出和同库重开都完成。"""

    def __init__(self, home, server, model):
        """只写当前回环端口与一次性虚构标记。原件和替换件分别独占创建，全部内容逐字相同。"""
        self.runtime = _runtime(home)
        self.server, self.used = server, False
        host, port = server.getsockname()
        require(host == '127.0.0.1' and 0 < port <= 65535, 'DRIFT_HOME')
        self.target = relay.RelayConfig(f'http://127.0.0.1:{port}/v1', model, secrets.token_hex(32),
                                        allow_http=True, limit=1)
        # 从不读取现有配置。本人确认的临时型号只有通过七项模板才可能触达该端口。
        content = (f'model = "{model}"\nmodel_provider = "drift"\n[model_providers.drift]\n'
                   f'base_url = "{self.target.base_url}"\nwire_api = "responses"\n'
                   f'experimental_bearer_token = "{self.target.token}"\n').encode()
        self.path, self.spare = home / '.codex' / 'config.toml', home / 'next.toml'
        self.path.parent.mkdir()
        for item in (self.path, self.spare):
            with item.open('xb') as file:
                require(file.write(content) == len(content), 'DRIFT_FILE')
        self.before, self.after = _identity(self.path), _identity(self.spare)
        require(self.before != self.after, 'DRIFT_FILE')

    def _replace(self, stream):
        """只在首题仍在等待时原子换入本轮另一件。不改目标、模型或认证，隔离桌面文件身份检查。"""
        require(_identity(self.path) == self.before and _identity(self.spare) == self.after, 'DRIFT_FILE')
        require(self.path.read_bytes() == self.spare.read_bytes(), 'DRIFT_FILE')
        # 先检查连接仍开且没有其他请求，避免把客户端异常退出、重发或错误放行算成换配置生效。
        require(not select([stream, self.server], [], [], 0)[0], 'DRIFT_EARLY')
        self.spare.replace(self.path)
        require(_identity(self.path) == self.after, 'DRIFT_FILE')

    def verify(self, exchange):
        """先证实当前客户端已等待首题，再换文件，必须在窗口退出前观察到客户端主动断开。"""
        require(not self.used, 'DRIFT_USED')
        self.used = True
        require(_strict(exchange(dict(scenario='drift')), dict(checking=True)), 'DRIFT_START')
        self.server.settimeout(60)
        stream, peer = self.server.accept()
        with stream:
            require(peer[0] == '127.0.0.1', 'DRIFT_POST')
            _first(stream, self.target)
            require(_strict(exchange(dict(arrived=True)), dict(waiting=True)), 'DRIFT_EARLY')
            self._replace(stream)
            # 等待状态轮询撤销原管道。禁止靠监听器回错、主动断开、手动关窗或超时代替配置失效。
            changed = monotonic()
            require(_strict(exchange(dict(replaced=True)), dict(blocked=True)), 'DRIFT_BLOCK')
            stream.settimeout(5)
            try:
                require(stream.recv(1) == b'', 'DRIFT_EXTRA')
            except ConnectionResetError:
                # Windows 也可能在写端撤销时收到连接重置，只有本机监听端从未回包时才算主动离开。
                pass
            require(monotonic() - changed < 15, 'DRIFT_TIMEOUT')
        result = exchange(dict(closed=True))
        require(_strict(result, dict(draft=True, reopened=True, attempts=0, calls=0, windows=1)), 'DRIFT_RELOAD')
        require(not select([self.server], [], [], 0)[0], 'DRIFT_EXTRA')
        return dict(来源='本机合成配置与原生收件', 验证中换同内容文件=True, 本机收件=1, 本机回包=0,
                    外发=0, 原连接已终止=True, 已阻断=True, 仅保稿=True, 同库重开=True, 普通尝试=0, 项目调用=0)


@contextmanager
def session():
    """每轮新建临时主目录。测试标识只能由调用者显式指定，不读本人配置或借上次模型回退。"""
    model = os.environ.get('BANDI_TEST_MODEL', '')
    # 四项环回模板在首次收件前即会失败。只接受运行环境列出、原生预检过的公开测试标识，仍须逐次核实七项。
    require(model == 'gpt-6.3-astra', 'TEST_MODEL')
    with TemporaryDirectory(prefix='bandi-drift-') as root, socket.socket(socket.AF_INET) as server:
        # 独占本机随机端口，服务仅被动读一次，无外部目标解析、连接或模型答复。
        if os.name == 'nt':
            server.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        server.bind(('127.0.0.1', 0))
        server.listen(1)
        yield _Drift(Path(root).resolve(), server, model)
