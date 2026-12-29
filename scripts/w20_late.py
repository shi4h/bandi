"""实装单题只读回报。在本机完整核验后才发起打断，原服务接收端未断开时仅交接一次。"""
import re
from uuid import UUID

from . import codex_probe as probe
from . import project_codex as project
from . import project_live as live
from . import project_trial as trial
from .codex_trial import _strict
from .project_relay import RelayConfig
from .w20_login import _meter


def _validated(developer, exchange):
    """通过原项目握手取得一个完整回报。返回已验原生帧和独立计量，任何异常均禁止把半份答复交给窗口。"""
    case, = developer.batch.cases
    probe.require(re.fullmatch('W17-[0-9a-f]{16}', case), 'CASE')
    reservation = exchange(dict(case=case))
    probe.require(type(reservation) is dict and set(reservation) == {'reserved'}, 'RESERVATION')
    attempt = reservation['reserved']
    probe.require(type(attempt) is str and str(UUID(attempt)) == attempt, 'RESERVATION')
    # 原生三项关联和投递许可仍由本路实例与本次尝试核实。不得用预检答案、其他线路或第二份请求替代。
    proof, receipt = trial._bound_proposal(dict(case=case, attemptId=attempt), developer, exchange)
    project.candidate(probe.encode(receipt['answer']).decode(), case)
    report = developer.relay.report
    probe.require(_strict([report['attempts'], report['completed']], [1, 1]) and len(report['http']) == 1, 'TRANSPORT')
    row, = report['http']
    # 这次完整中转已经结束，停止操作只发生在本机交接之前。不得把已知 Token 写成未知或宣称远端已取消。
    probe.require(_strict([row['index'], row['attempts'], row['status'], row['verified']], [0, 1, 200, True]), 'TRANSPORT')
    meter = _meter(report, receipt['usage'])
    probe.require(developer.recheck() is True, 'PROJECT_REVOKED')
    return dict(proof, answer=receipt['answer']), meter


def run(exchange, target):
    """只接受同版实装和外层冻结的单题配置。外层在完整收件后只交接一次原帧，窗口按同一尝试核实停止与冷启动。"""
    probe.require(type(target) is RelayConfig and type(target.limit) is int and target.limit == 1, 'RELAY_LIMIT')
    begin = exchange(dict(scenario='w20', mode='w20-late'))
    probe.require(_strict(begin, dict(begin=True, mode='w20-late', installed=True)), 'WINDOW_SCOPE')
    developer = live._prepare(target)
    probe.require(type(developer) is trial.ApprovedRun and callable(developer.recheck), 'PROJECT_CHANNEL')
    frame, meter = _validated(developer, exchange)
    # 桌面控制器收到本地原帧后才在原窗确认打断。重开只查原账，不从失联或其他退出状态再次取得交接许可。
    window = exchange(frame)
    # 仅有旧版 EOF 不足以说明已解析。必须在同一原任务的队列和重开账本中分别核实唯一业务事件。
    expected = dict(已核验后打断=True, 原管道首次交接=1, 服务关闭=True, 完成结算=0, 待核实=1, 占用=1, 启动=1,
                    已用=1, 审批=0, 重开=True, 原尝试一致=True, 重开新增启动=0, 自动补发=0, 额外窗口=0,
                    服务拒绝原因='已请求打断', 原帧已解析=True, 迟到未采纳=1, 重开原事件一致=True)
    probe.require(_strict(window, expected), 'RECOVERY')
    # 该回报仅用于定向迟到负例，既不写入个人回答，也不转交操作审批，真实已用次数仍保留。
    return dict(来源='已选第三方', 操作='脚本代点', 外发=1, HTTP状态=200, 请求字节=meter['请求字节'],
                响应字节=meter['响应字节'], 耗时毫秒=meter['耗时毫秒'], 实报Token=meter['实报Token'], 费用=None, 原窗=expected)
