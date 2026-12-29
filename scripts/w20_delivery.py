"""W20 手动交付。仅应答已核准的二版交接，不开窗口，不主动发起任务或审批。"""
from pathlib import Path
from shutil import which

from .codex_probe import require
from .codex_trial import _strict
from .project_agy_input import project
from .project_delivery import Reviewer, _check, _proof


def _review(exchange, packet, reservation):
    """先限定二版收件并核权，再用同一宿主进行两次挑战和一次独立复核。没有有效交接时不查找客户端。"""
    project(packet)
    require(packet['attemptId'] != reservation['reserved'], 'HANDOFF')
    permit = _check(packet, exchange)

    def current():
        """原服务持续核对原件、当前任职和许可，失联或用户撤权即停止，不以旧的肯定答复代替。"""
        require(permit(packet) is True, 'REVOKED')

    current()
    binary = which('agy.exe')
    require(binary is not None, 'CLIENT')
    reviewer = Reviewer(Path(binary).resolve(strict=True), authorized=True)
    reviewer.preflight(current=current)
    # 正文只交给本次已核准的独立进程，二版结果仍由本机服务校验和结算。拒绝也不能自动重发。
    opinion = reviewer.review(packet, permit)
    result = exchange(dict(opinion=opinion))
    require(result.get('settled') == 'done' and result.get('review') in
            ('reviewed', 'rejected', 'authentication_required', 'unknown', 'denied'), 'HANDOFF')
    tokens = [item['实报用量']['totalTokens'] for item in reviewer.reports]
    # 曾经认证通过也可能在创建实际复核时失效。此时仅记录两次挑战，不虚构第三次模型实报。
    expected = 2 if opinion['status'] == 'authentication_required' else 3
    require(len(tokens) == expected and all(type(n) is int and n > 0 for n in tokens), 'METER')
    if result['review'] == 'reviewed':
        require(opinion.get('columns') is True and opinion.get('empty') is True, 'REVIEW')
    return result, tokens


def _failed_development(ready):
    """仅收原工作区明确测试失败且无关任务独立完成的证明。开发另计，本项只录无关步骤的四次验证及本题。"""
    require(set(ready) == {'settled', 'frames', 'bytes', 'report'} and ready['settled'] == 'failed', 'SETTLEMENT')
    expected = dict(操作='脚本代点', 开发='测试失败', 写入=1, 命令启动=1, 退出码=1, 审批=2, 已用额度=1,
                    依赖复核='已暂停', 复核调用=0, 无关任务='已完成', 等待名额=True, 最终占用=0, 自动补发=0,
                    模拟事件=0, 新增任职=1, 新增目录=0, 确认版本=2, 旧许可复用=0, 新版执行=0,
                    截图=['T05-附加条件-1440.png', 'T05-命令失败-1280.png', 'T05-无关任务完成-1024.png', 'T05-确认变更-1280.png'])
    report = ready['report']
    require(type(report) is dict and set(report) == set(expected) | {'实传'}, 'FAILURE_PROOF')
    # 计量逐项采用实际传输，不允许用零替代缺失 Token。任何额外调用或非数字字段均拒绝交接。
    rows = report['实传']
    require(type(rows) is list and len(rows) == 5, 'FAILURE_METER')
    for row, stage in zip(rows, ['verify'] * 4 + ['ask']):
        require(type(row) is dict and set(row) == {'用途', '耗时毫秒', '请求字节', '响应字节', '实报Token', '费用'}, 'FAILURE_METER')
        require(row['用途'] == stage and row['费用'] is None, 'FAILURE_METER')
        for name in ('耗时毫秒', '请求字节', '响应字节', '实报Token'):
            value = row[name]
            if name == '实报Token' and value is None:
                continue
            require(type(value) is int and (value >= 0 if name == '耗时毫秒' else value > 0), 'FAILURE_METER')
    require(_strict(report, dict(expected, 实传=rows)), 'FAILURE_PROOF')
    return ready, report


def _exercise_proof(report, exercise):
    """按本次交付用途核实反例与正式回执。原件变化组均需有补测前阻断，迟到组还要证明展示错序未改变业务。"""
    changed = exercise in ('w20-changed', 'w20-stale')
    if not changed:
        return _proof(report, 1280, desk=exercise == 'w20-desk-accept')
    # 脚本仅看按钮会漏掉服务端绕过。三次反例必须来自首版旧号与二版当前号不同状态，没有新尝试或新决定。
    require(type(report) is dict and type(report.get('delivered')) is dict, 'DELIVERY_PROOF')
    details = dict(report['delivered'])
    extra = {}
    if exercise == 'w20-stale':
        # 展示拿到的是同窗首版原读，延迟期间不能产生新的决定、执行或二版测试通过项。
        late = dict(模拟展示延迟=True, 首版实测项=1, 只读转交=1, 二版后释放=1, 同窗同任务=True,
                    关重开交付面板=True, 旧测试未沿用=True, 二版待测项已通过=0, 新增尝试=0, 新增决定=0)
        require(_strict(details.pop('旧版展示', None), late), 'DELIVERY_PROOF')
        extra['旧版展示'] = late
    # 两组都须先以旧决定、缺测试的提交和验收三条反例确认原许可不会被沿用。
    negative = details.pop('补测前阻断', None)
    expected = dict(旧版决定拒绝=True, 缺测试提交拒绝=True, 缺测试验收拒绝=True, 新增决定=0, 新增尝试=0)
    require(_strict(negative, expected), 'DELIVERY_PROOF')
    # 先核对所有额外证据，再复用正式审核，任何多余字段和旧版套用仍由原有严格结构拒绝。
    approval, delivered = _proof(dict(report, delivered=details), 1280, drift=True)
    return approval, dict(delivered, 补测前阻断=negative, **extra)


def finish_manual(exchange, ready, reservation, *, exercise=None):
    """按原预留区别拒绝、明确失败、完成后退出与主动复核。附加样例失败单独核对，不能向复核端发起挑战。"""
    if exercise == 'w20-desk-fail':
        require(type(ready) is dict, 'SETTLEMENT')
        return _failed_development(ready)
    require(type(ready) is dict and exercise in (None, 'w20-accept', 'w20-changed', 'w20-stale', 'w20-desk-accept'), 'HANDOFF')
    tokens = []
    if 'manualReview' in ready:
        require(set(ready) == {'manualReview'}, 'HANDOFF')
        result, tokens = _review(exchange, ready['manualReview'], reservation)
    else:
        # 本人在收件之前关闭窗口或未主动交接，不得自动核验配置、外发挑战或扣项目复核额度。
        require(exercise is None, 'HANDOFF')
        result = ready
        # 额外检查由已批准的命令实际判定，不能把失败描述成本人拒绝。无复核许可时拒绝附带任何交接内容。
        if result.get('settled') == 'failed':
            require(set(result) == {'settled', 'frames', 'bytes'}, 'SETTLEMENT')
            return result, dict(开发='测试失败', 独立复核='unused', 复核用量=[])
        require(result.get('settled') == 'stopped' and set(result) == {'settled', 'frames', 'bytes'} or
                result.get('settled') == 'done' and result.get('review') == 'unused', 'SETTLEMENT')
    fields = {'settled', 'frames', 'bytes'} | ({'review'} if result['settled'] == 'done' else set())
    if exercise is None:
        require(set(result) == fields, 'HANDOFF')
        return result, dict(本人决定=result['settled'], 独立复核=result.get('review', 'unused'), 复核用量=tokens)
    # 真实复核只能证明收件，必须再对照用户路径的本机审批、旧版记录及最终结局，永不将脚本操作写成真人决定。
    require(set(result) == fields | {'report'} and result['review'] == 'reviewed', 'HANDOFF')
    approval, delivered = _exercise_proof(result['report'], exercise)
    return result, dict(操作='脚本代点', 复核用量=tokens, 审批=approval, 交付=delivered,
                        手动补样入口=True, 仅核对一项时阻断提交=True, 重开只展开第二项=True, 首版只读可查=True)
