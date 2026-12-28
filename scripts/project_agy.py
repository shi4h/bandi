"""W17 虚构导出第二版的 Antigravity 独立复核适配器，默认没有连接器或真实引擎授权。

宿主须先核实程序版本、专属空 HOME、关闭记忆和默认扩展、每会话单独进程、工具与外发限制及原生审批。
connect(cwd) 只可立即返回以本次空目录为工作区、二进制标准管道和丢弃式错误流的专属 Popen。
宿主须确保独立进程组可回收，不能依靠沙箱参数或客户端能力声明代替权限核实。
"""
from copy import deepcopy
from math import isfinite
import re
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic

from .codex_probe import decode_object, encode, require
from .project_agy_input import UUID, project
from .project_agy_pipe import Pipe


def _response(row, number):
    """核实 JSON-RPC 版本及当前请求号，布尔值不能冒充整数，混合结果和错误的包直接丢弃。"""
    require(row.get('jsonrpc') == '2.0' and type(row.get('id')) is int and row['id'] == number, 'RPC')
    require(set(row) == {'jsonrpc', 'id', 'result'} and type(row['result']) is dict, 'RESULT')
    return row['result']


def _authentication_required(row):
    """只核对本次 session/new 的二号响应。附带字段、非整数或其他环节的未认证均不证明复核没有启动。"""
    error = dict(code=-32000, message='Authentication required')
    return (row == dict(jsonrpc='2.0', id=2, error=error) and type(row['id']) is int
            and type(row['error']['code']) is int)


def _metadata(row, required, optional):
    """握手对象仅接受已知结构，错误类型曾令对端继续收到下一阶段请求，因此在推进前验证形状。"""
    require(required in row and set(row) <= {required, *optional}, 'METADATA')
    # 这些能力和选项只可忽略，不因对端声明支持认证、历史或工具而激活相应功能。
    require(all(type(row[key]) is kind for key, kind in optional.items() if key in row), 'CAPABILITY')


def _chunk(row, session):
    """只收本次新会话的纯文本，不回应权限申请、历史查询、终端、工具或文件请求。"""
    require(set(row) == {'jsonrpc', 'method', 'params'} and row['jsonrpc'] == '2.0', 'NOTIFICATION')
    params = row['params']
    require(row['method'] == 'session/update' and set(params) == {'sessionId', 'update'}, 'UPDATE')
    require(params['sessionId'] == session, 'SESSION')
    # 严格限定通知及内容类型，不能在合法文字旁夹带资源、工具动作或权限。
    update = params['update']
    require(set(update) == {'sessionUpdate', 'content'} and update['sessionUpdate'] == 'agent_message_chunk', 'CHUNK')
    data = update['content']
    require(set(data) == {'type', 'text'} and data['type'] == 'text' and type(data['text']) is str, 'TEXT')
    return data['text']


def _opinions(pipe, session, nonce):
    """仅在本轮正常终态解析两项布尔意见；一次性随机数防止跨回合或旧响应被认作本次复核。"""
    text = ''
    while True:
        row = pipe.receive()
        if 'id' in row:
            require(_response(row, 3) == {'stopReason': 'end_turn'}, 'STOP')
            break
        # 只需极短的结构化结论，长篇文本和多个对象都不能进入宿主。
        text += _chunk(row, session)
        require(len(text) <= 512, 'LENGTH')
    data = decode_object(text)
    require(set(data) == {'nonce', 'columns', 'empty'} and data['nonce'] == nonce, 'BINDING')
    # 只给两项意见，拒绝自由文本、批准、验收、真值字符串和数字。
    require(type(data['columns']) is bool and type(data['empty']) is bool, 'OPINION')
    return dict(status='candidate', columns=data['columns'], empty=data['empty'])


def _exchange(pipe, cwd, facts):
    """按 ACP v1 只建新会话；精确识别未认证，已成功时只发送重建的虚构事实和本次随机数。"""
    pipe.send(1, 'initialize', dict(protocolVersion=1, clientCapabilities={}))
    result = _response(pipe.receive(), 1)
    require(type(result.get('protocolVersion')) is int and result['protocolVersion'] == 1, 'PROTOCOL')
    _metadata(result, 'protocolVersion', dict(agentCapabilities=dict, agentInfo=dict, authMethods=list, _meta=dict))
    # 新工作目录不含原项目文件，也不挂载工具服务或复用任何已有会话。
    pipe.send(2, 'session/new', dict(cwd=cwd, mcpServers=[]))
    row = pipe.receive()
    if _authentication_required(row):
        return {'status': 'authentication_required'}
    # 只借用对端新建的会话号做路由，禁止把本机尝试、项目或人员编号当会话号回传。
    opened = _response(row, 2)
    session = opened['sessionId']
    _metadata(opened, 'sessionId', dict(modes=dict, models=dict, configOptions=list, _meta=dict))
    require(re.fullmatch(r'[A-Za-z0-9_-]{1,128}', session), 'SESSION')
    # 只由适配器生成随机数和文本结构，收件原对象绝不直接透传。
    nonce = token_hex(12)
    question = '只核对虚构导出列顺序和空房间号用例。禁用工具。仅返回含原 nonce、布尔值 columns 和 empty 的 JSON 对象。'
    text = encode(dict(question=question, nonce=nonce, **facts)).decode('utf-8')
    pipe.send(3, 'session/prompt', dict(sessionId=session, prompt=[dict(type='text', text=text)]))
    return _opinions(pipe, session, nonce)


def review(packet, *, permit, connect, timeout=30):
    """宿主用 permit 核实收件和当前资格，connect 提供隔离管道；超时秒数只约束本轮，不重试。

    结果始终绑定本地尝试号，非法编号置空。只有 candidate 携带两项意见，不生成验收、授权或完成事件。
    """
    attempt = packet.get('attemptId') if type(packet) is dict else None
    if type(attempt) is not str or not UUID.fullmatch(attempt):
        return dict(attemptId=None, status='denied')
    try:
        require(type(timeout) in (int, float) and isfinite(timeout) and 0 < timeout <= 300, 'TIMEOUT')
        snapshot = deepcopy(packet)
        require(snapshot['attemptId'] == attempt, 'ATTEMPT')
        facts = project(snapshot)
    except Exception:
        return dict(attemptId=attempt, status='denied')

    def current():
        """只认可宿主对本次固定快照的显式放行，回调异常与撤权均停止，禁止回调篡改后续检查依据。"""
        try:
            if permit(deepcopy(snapshot)) is True:
                return
        except Exception:
            pass
        raise PermissionError

    try:
        current()
        with TemporaryDirectory(prefix='review-') as cwd:
            # 所有协议步骤共用一次连接，超时或未核实的关闭都不重试，也不泄露原始诊断。
            deadline = monotonic() + timeout
            pipe = Pipe(connect(cwd), deadline, current)
            try:
                result = _exchange(pipe, cwd, facts)
            finally:
                clean = pipe.close()
        # 关闭期间也可能撤销任职或改版，交还候选前重新核对当前尝试。
        current()
        if clean:
            return dict(attemptId=attempt, **result)
    except PermissionError:
        return dict(attemptId=attempt, status='denied')
    except Exception:
        pass
    return dict(attemptId=attempt, status='unknown')
