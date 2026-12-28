"""A08 只用内存桌面端和本机成对套接字。测试不得启动原生客户端、读取现用配置或访问第三方。"""
import http.client
import socket
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from . import project_live as live
from . import project_relay as relay
from . import win_disconnect as probe
from . import test_project_live as fixtures
from .test_project_relay import CONFIG, reply
from .test_project_trial import RESERVED


def _desktop(size, **changes):
    """只回答五次固定交互，可按步骤替换单条回执，验证不能拿错序或本人停止冒充断线。"""
    responses = dict(begin=dict(begin=True, build='b'*64), reserve=RESERVED, permit=dict(permitted=True),
                     ack=dict(seq=1, tracking=True),
                     state=dict(frames=1, bytes=size, reopened=True, unknown=1, call='started'))
    responses.update(changes)
    return Mock(side_effect=list(responses.values()))


class DisconnectTests(TestCase):
    """申请前封死所有外联和真实配置入口，仅显式接线的用例允许访问本例临时文件和成对套接字。"""

    def setUp(self):
        """禁止解析地址、启动程序或建外部连接，保留原项目许可、一次性题号和传输逻辑。"""
        for entry in ('subprocess.Popen', 'socket.create_connection', 'socket.getaddrinfo'):
            self.enterContext(patch(entry, side_effect=AssertionError('禁止外发或启动')))
        self.target = replace(CONFIG, limit=1)
        self.selected = self.enterContext(patch.object(live, 'selected', return_value=self.target))
        self.connection = self.enterContext(patch.object(relay, '_connection', side_effect=AssertionError('禁止外发')))
        # 客户端替身只模拟收件和关联。通过后仍须使用原窗口逐次核权，不能通过替身直接发送。
        stub = Path(self.enterContext(TemporaryDirectory())) / '模拟.exe'
        stub.touch()
        self.enterContext(patch.object(live.shutil, 'which', return_value=str(stub)))
        self.enterContext(patch.object(live.project.Batch, '_run', fixtures.LiveTests.native))

    def _connect(self, data):
        """在同一进程中预放一份虚构 HTTP 响应。保留实际 POST 和 Connection 关闭行为，记录双向关断次数。"""
        stream, peer = socket.socketpair()
        self.addCleanup(stream.close)
        self.addCleanup(peer.close)
        stream.settimeout(2)
        peer.sendall(data)
        # HTTPConnection 收到关闭头会先清空自身 sock，原流仍由响应文件持有，故必须校验真实描述符。
        tracked = Mock(wraps=stream)
        client = http.client.HTTPConnection('fictional.invalid')
        client.connect = lambda: setattr(client, 'sock', tracked)
        client.request = Mock(wraps=client.request)
        self.connection.side_effect = None
        self.connection.return_value = client
        return tracked, client.request

    def _protocol(self, channel, mode, size):
        """对照原题和原预留逐帧核验，不允许正文、完整候选、停止按钮回执或额外通道进入恢复逻辑。"""
        start, task, permission, progress, end = [call.args[0] for call in channel.call_args_list]
        self.assertEqual(start, dict(scenario='workbench', mode=mode))
        self.assertEqual(set(task), {'case'})
        self.assertRegex(task['case'], '^W17-[a-f0-9]{16}$')
        owner = dict(task, attemptId=RESERVED['reserved'])
        # 关联只随核权传一次，不在进度中重复。最后一帧没有其他控制命令。
        self.assertEqual(set(permission['links']), {'thread', 'turn', 'installation'})
        self.assertEqual(permission, dict(owner, links=permission['links']))
        self.assertEqual(progress, dict(owner, progress=dict(seq=1, bytes=size)))
        self.assertEqual(end, dict(disconnected=True))

    def test_offline(self):
        """离线模拟仅检查管道协议和同库恢复回执，不能取得真实 HTTP 和已关断凭证。"""
        desktop = _desktop(100)
        result = probe.offline_disconnect(desktop)
        self._protocol(desktop, 'disconnect-offline', 100)
        self.assertEqual((result['来源'], result['请求'], result['实收字节']), ('本机模拟', 0, 0))
        self.assertIsNone(result['HTTP状态'])
        self.assertIs(result['确认断开'], False)
        self.selected.assert_not_called()
        self.connection.assert_not_called()

    def test_only_one_stream_interrupted(self):
        """首块取到后双向关断本次实际套接字，无第二次请求或候选，另一条本机连接仍可通信。"""
        payload = reply(b'x'*4096, headers=b'Content-Length: 4096\r\nConnection: close\r\n')
        stream, post = self._connect(payload)
        desktop = _desktop(1024)
        other, peer = socket.socketpair()
        with other, peer:
            result = probe.disconnect(desktop, self.target)
            other.sendall(b'OK')
            self.assertEqual(peer.recv(2), b'OK')
        self._protocol(desktop, 'disconnect', 1024)
        # 不记录认证和原始字节。测试只检查关断成功、唯一 POST、零候选及恢复后仍占用。
        self.assertEqual((post.call_count, post.call_args.args[0]), (1, 'POST'))
        stream.shutdown.assert_called_once_with(socket.SHUT_RDWR)
        self.assertEqual(stream.fileno(), -1)
        self.assertEqual(result, dict(build='b'*64, 来源='真实中转', 请求=1, HTTP状态=200,
                                    请求字节=len(post.call_args.kwargs['body']), 首块字节=1024, 实收字节=1024,
                                    确认断开=True, 完整候选=0, 重开待核实=1, 占用保留=True))

    def test_chunked_response(self):
        """分块编码只计首个解包分块的净字节，不把后续字节和分块长度纳入本次在途凭证。"""
        stream, _ = self._connect(reply(b'3\r\nabc\r\n5\r\nlater\r\n0\r\n\r\n',
                                        headers=b'Transfer-Encoding: chunked\r\n'))
        desktop = _desktop(3)
        self.assertEqual(probe.disconnect(desktop, self.target)['实收字节'], 3)
        self._protocol(desktop, 'disconnect', 3)
        stream.shutdown.assert_called_once_with(socket.SHUT_RDWR)

    def test_invalid_authority(self):
        """窗口未开始、候选摘要无效、预留多字段或许可不明确时均不能接线。"""
        for override in (dict(begin=dict(begin=1, build='b'*64)), dict(begin=dict(begin=True, build='x'*64)),
                         dict(reserve=dict(RESERVED, extra=1)), dict(permit=dict(permitted=1))):
            with self.subTest(stage=next(iter(override))), self.assertRaises(ValueError):
                probe.disconnect(_desktop(5, **override), self.target)
        self.connection.assert_not_called()

    def test_stop_or_bad_ack(self):
        """本人停止、错序和数字冒充继续跟踪都不能获得故障凭证，不能触发同题补发。"""
        for ack in (dict(seq=1, tracking=False), dict(seq=2, tracking=True), dict(seq=1, tracking=1),
                    dict(seq=1, tracking=True, extra=True)):
            stream, post = self._connect(reply(b'first'))
            desktop = _desktop(5, ack=ack)
            with self.assertRaisesRegex(ValueError, '^RELAY_TRANSPORT$'):
                probe.disconnect(desktop, self.target)
            self.assertEqual((desktop.call_count, post.call_count), (4, 1))
            stream.shutdown.assert_not_called()

    def test_no_inflight_response(self):
        """禁止以重定向、完整短包或已出现的终态模拟读流途中故障，不取得进度许可或恢复回执。"""
        for response in (reply(b'redirect', status=307), reply(b'end', headers=b'Content-Length: 3\r\n'),
                         reply(b'event: response.completed\n')):
            stream, post = self._connect(response)
            desktop = _desktop(3)
            with self.assertRaisesRegex(ValueError, '^RELAY_TRANSPORT$'):
                probe.disconnect(desktop, self.target)
            self.assertEqual((desktop.call_count, post.call_count), (3, 1))
            stream.shutdown.assert_not_called()

    def test_shutdown_failed(self):
        """收到跟踪许可后若系统关断失败，最终清理动作也不能掩盖故障注入未成功。"""
        stream, post = self._connect(reply(b'first'))
        stream.shutdown.side_effect = OSError('模拟关断失败')
        desktop = _desktop(5)
        with self.assertRaisesRegex(ValueError, '^RELAY_TRANSPORT$'):
            probe.disconnect(desktop, self.target)
        self.assertEqual((desktop.call_count, post.call_count), (4, 1))
        self.assertEqual(stream.fileno(), -1)

    def test_reopen_proof(self):
        """重开需保持本次原字节、未知尝试和调用记录。漏项、类型混淆或释放额度均拒绝验收。"""
        expected = dict(frames=1, bytes=100, reopened=True, unknown=1, call='started')
        for change in (dict(bytes=99), dict(unknown=True), dict(reopened=False), dict(call='cancelled')):
            with self.assertRaisesRegex(ValueError, '^RECOVERY$'):
                probe.offline_disconnect(_desktop(100, state=dict(expected, **change)))
