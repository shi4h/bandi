"""A06 离线反例。测试配置和数据库均不复用；用本机成对套接字，不启动安装包、原生程序或中转。"""
from contextlib import closing
import os
from pathlib import Path
import socket
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from . import win_accept_drift as drift
from .codex_probe import encode
from .test_project_relay import packet


def _message(target, marker='题号 Q-ABCDEF123456。虚构验证题'):
    """构造仅在本次内存传输中使用的验证投影，不调用实际配置读取器或复用实测身份。"""
    body = packet()
    body['model'] = target.model
    user = dict(question=marker, excerpts=[dict(number=i, text='虚构') for i in (1, 2)])
    body['input'][1]['content'][0]['text'] = encode(user).decode()
    data = encode(body)
    headers = (f'POST /v1/responses HTTP/1.1\r\nHost: {target.base_url.split("/")[2]}\r\n'
               f'Authorization: Bearer {target.token}\r\nContent-Type: application/json\r\n'
               f'Content-Length: {len(data)}\r\n\r\n')
    return headers.encode() + data


class DriftTests(unittest.TestCase):
    """替代的桌面只能按次确认状态。单次收件、连接关闭与文件身份变化都走实际核对。"""

    def setUp(self):
        """禁止解析真实地址、连接中转和读取现用配置。工作文件仅在本轮新目录内创建。"""
        self.enterContext(patch('socket.create_connection', side_effect=AssertionError('禁止外发')))
        self.enterContext(patch('socket.getaddrinfo', side_effect=AssertionError('禁止解析地址')))
        self.enterContext(patch('scripts.codex_selected.selected', side_effect=AssertionError('禁止取用配置')))
        self.home = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.origin = self.enterContext(patch.object(drift.bench, '_runtime', return_value=dict(
            home='不使用此位置', python=sys.executable, node=str(self.home), cli=str(self.home))))

    def _trial(self):
        """只给验证端接通本例的两根本机套接字，第二根用于监测重复请求，永远不打开外部端口。"""
        local, remote = socket.socketpair()
        other, extra = socket.socketpair()
        for stream in (local, remote, other, extra):
            self.enterContext(closing(stream))
        self.remote, self.extra = remote, extra
        server = Mock()
        server.getsockname.return_value = ('127.0.0.1', 57912)
        server.accept.return_value = local, ('127.0.0.1', 31234)
        server.fileno.side_effect = other.fileno
        with patch.object(drift, '_runtime', return_value=dict(home=str(self.home))):
            return drift._Drift(self.home, server, 'gpt-5.4')

    def test_replace_and_disconnect(self):
        """验证题连接必须在替换之后、应用退出之前由客户端关闭。最终记录不含路径、配置或正文。"""
        run = self._trial()
        self.remote.sendall(_message(run.target))
        original = run.path.read_bytes()
        progress = []

        def exchange(row):
            """桌面只在原文件存在时报告等待，替换完成后才关闭，重开仍无新增调用。"""
            progress.append(row)
            if row == dict(scenario='drift'):
                return dict(checking=True)
            if row == dict(arrived=True):
                self.assertTrue(drift._identity(run.path) == run.before)
                return dict(waiting=True)
            if row == dict(replaced=True):
                self.assertTrue(drift._identity(run.path) != run.before and run.path.read_bytes() == original)
                self.remote.close()
                return dict(blocked=True)
            self.assertEqual(row, dict(closed=True))
            return dict(draft=True, reopened=True, attempts=0, calls=0, windows=1)

        report = run.verify(exchange)
        self.assertEqual((report['本机收件'], report['外发'], report['普通尝试']), (1, 0, 0))
        self.assertEqual(len(progress), 4)
        for private in (run.target.token, run.target.base_url, run.target.model, str(self.home), 'ABCDEF123456'):
            self.assertTrue(private not in str((progress, report)))
        with self.assertRaisesRegex(ValueError, '^DRIFT_USED$'):
            run.verify(exchange)
        run.server.accept.assert_called_once()

    def test_bad_identity_and_headers(self):
        """拒绝其他客户端、错误路径、重复长度、普通稿件和后续数据，不能签发一次换文件控制。"""
        sample = self._trial()
        body = _message(sample.target)
        for raw in (body.replace(sample.target.token.encode(), b'different'),
                    body.replace(b'/v1/', b'/other/'), body.replace(b'Content-Length:', b'Content-Length: 4\r\nContent-Length:'),
                    _message(sample.target, 'A06-普通稿件'), body + b'X'):
            stream = Mock()
            stream.recv.return_value = raw
            with self.assertRaises(ValueError):
                drift._first(stream, sample.target)
        self.assertTrue(drift._identity(sample.path) == sample.before)

    def test_premature_eof(self):
        """首题已入站但对端在原配置下提前结束，不能靠事后换文件制造通过证据。"""
        run = self._trial()
        self.remote.sendall(_message(run.target))
        self.remote.shutdown(socket.SHUT_WR)
        with self.assertRaisesRegex(ValueError, '^DRIFT_EARLY$'):
            run.verify(Mock(side_effect=[dict(checking=True), dict(waiting=True)]))
        self.assertTrue(drift._identity(run.path) == run.before)

    def test_second_request(self):
        """第二根连接有额外请求时即使原连接完好也不得继续。"""
        run = self._trial()
        self.remote.sendall(_message(run.target))
        self.extra.sendall(b'extra')
        with self.assertRaisesRegex(ValueError, '^DRIFT_EARLY$'):
            run.verify(Mock(side_effect=[dict(checking=True), dict(waiting=True)]))

    def test_untouched_file(self):
        """替换件内容也发生变化时会同时触发配置正文检查，不能归因于文件身份失效。"""
        run = self._trial()
        self.remote.sendall(_message(run.target))
        run.spare.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, '^DRIFT_FILE$'):
            run.verify(Mock(side_effect=[dict(checking=True), dict(waiting=True)]))

    def test_authority(self):
        """错序和布尔伪造都不能取得替换许可。没有申请的第二组须重新创建隔离样本。"""
        run = self._trial()
        with self.assertRaisesRegex(ValueError, '^DRIFT_START$'):
            run.verify(Mock(return_value=dict(checking=1)))
        run.server.accept.assert_not_called()

    def test_model(self):
        """未显式指定公开模型或试图夹入配置语句时，在创建监听器与定位客户端前中止。"""
        for value in ('', 'unknown', 'gpt-5.4"\nendpoint="x', 'gpt-5.4-custom'):
            with patch.dict(os.environ, BANDI_TEST_MODEL=value), self.assertRaisesRegex(ValueError, '^TEST_MODEL$'):
                with drift.session():
                    self.fail('不可使用非法型号')
        self.origin.assert_not_called()

    @unittest.skipUnless(os.name == 'nt', '仅验证 Windows 专用运行环境')
    def test_windows_home(self):
        """只启动独立 Python 解释器，在完全相同的 USERPROFILE 环境中核对临时目录，无配置读取。"""
        runtime = drift._runtime(self.home)
        self.assertTrue(runtime['home'] == str(self.home))
        self.assertFalse(any(self.home.iterdir()))
