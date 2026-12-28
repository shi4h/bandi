"""A08 在途单连接断开与冷启动恢复核对。仅受控宿主可调用，不提供安装、配置修改或全局网络入口。"""
import re
import secrets
from uuid import UUID

from . import project_live as live
from . import project_trial as trial
from .codex_probe import require
from .codex_trial import _strict
from .project_relay import RelayConfig, Watch


def _begin(exchange, mode):
    """只接受本次同窗启动和当前候选摘要。窗口尚未确认开始时不启动客户端或申请预留。"""
    value = exchange(dict(scenario='workbench', mode=mode))
    require(type(value) is dict and set(value) == {'begin', 'build'} and value['begin'] is True, 'WINDOW_SCOPE')
    require(type(value['build']) is str and re.fullmatch('[0-9a-f]{64}', value['build']), 'WINDOW_SCOPE')
    return value['build']


class _Probe:
    """原尝试只获取一次许可、一次首块回报和一次断管后的恢复观察。"""

    def __init__(self, exchange, case):
        """把新题绑定本次规范预留号，拒绝从其他阶段捎带命令、答案或过期许可。"""
        reservation = exchange(dict(case=case))
        require(type(reservation) is dict and set(reservation) == {'reserved'}, 'RESERVATION')
        attempt = reservation['reserved']
        require(type(attempt) is str and str(UUID(attempt)) == attempt, 'RESERVATION')
        self.exchange, self.owner = exchange, dict(case=case, attemptId=attempt)
        self.size = 0

    def first(self, chunk):
        """只把 200 流首块的实际字节数交给桌面。要求继续跟踪，以排除本人停止和自动停止的情况。"""
        require(not self.size and type(chunk) is bytes and 0 < len(chunk) <= 1024, 'PROGRESS')
        progress = dict(seq=1, bytes=len(chunk))
        acknowledgement = self.exchange(dict(self.owner, progress=progress))
        require(_strict(acknowledgement, dict(seq=1, tracking=True)), 'TRACKING_LOST')
        self.size = len(chunk)

    def interrupt(self, developer):
        """通过与正常开发相同的原生核权流程申请一次投递，故障时不得返回完整候选或调用第二次。"""
        watch = Watch(cancelled=lambda: False, observe=self.first, disconnect_first=True)

        def propose(case, permit):
            """只有受控原生端可以调用 permit。即使意外收齐回答也不得把它转交审批或认作断开。"""
            developer(case, permit, watch=watch)
            raise ValueError('MISSED_DISCONNECT')

        try:
            trial._bound_proposal(self.owner, propose, self.exchange)
        except ValueError as error:
            # 真实 socket 双向关闭并释放后才有此专用码。一般异常、超时、本人取消或配置变更不算完成。
            if str(error) != 'RELAY_DISCONNECTED':
                raise
        else:
            raise ValueError('MISSED_DISCONNECT')
        report = developer.relay.report
        require(report['attempts'] == 1 and report['completed'] == 0 and self.size > 0, 'TRANSPORT')
        row, = report['http']
        # 逐项验证本题已完整 POST，响应仅收到首块，既无完整提议也无经核实的模型用量。
        require(row.get('disconnected') is True and row['verified'] is False and row['status'] == 200, 'DISCONNECT')
        require(row['index'] == 0 and row['attempts'] == 1 and row['responseBytes'] == self.size, 'TRANSPORT')
        require(type(row['requestBytes']) is int and row['requestBytes'] > 0, 'TRANSPORT')
        require(not developer.batch.contexts.responses, 'MISSED_DISCONNECT')
        return row['requestBytes']

    def recover(self, build, written):
        """故障成立后仅指示桌面关闭原应用管道并同库重开。来源、实际请求和模拟首块分开记录。"""
        state = self.exchange(dict(disconnected=True))
        expected = dict(frames=1, bytes=self.size, reopened=True, unknown=1, call='started')
        require(_strict(state, expected), 'RECOVERY')
        actual = written > 0
        # 远端处理、费用和实际停止状态未知。只登记一次已启动、原尝试待核实及本次连接的本地结果。
        return dict(build=build, 来源='真实中转' if actual else '本机模拟', 请求=int(actual),
                    HTTP状态=200 if actual else None, 请求字节=written, 首块字节=self.size,
                    实收字节=self.size if actual else 0, 确认断开=actual, 完整候选=0, 重开待核实=1, 占用保留=True)


def disconnect(exchange, target):
    """已授权实测只接受当前单题中转目标，先确认同窗候选再复用现有项目预检、原生只读和唯一额度。"""
    build = _begin(exchange, 'disconnect')
    require(type(target) is RelayConfig and target.limit == 1, 'CONFIG')
    developer = live._prepare(target)
    case, = developer.batch.cases
    probe = _Probe(exchange, case)
    written = probe.interrupt(developer)
    return probe.recover(build, written)


def offline_disconnect(exchange):
    """仅用于装前检查新题、许可、首帧和冷启动协议。无客户端、无凭据、无 socket，不提供真实故障证据。"""
    build = _begin(exchange, 'disconnect-offline')
    probe = _Probe(exchange, 'W17-' + secrets.token_hex(8))
    trial._bound_proposal(probe.owner, trial._rehearsal, exchange)
    probe.first(bytes(100))
    return probe.recover(build, 0)
