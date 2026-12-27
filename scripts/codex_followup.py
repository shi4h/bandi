"""问答实窗联测的本地控制。仅处理本轮虚构题和返回流，不持有认证，也不主动连接外部服务。"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
from . import codex_probe as c
from . import codex_stream as stream


def checked_fragment(data, samples):
    """检查中断题的完整帧、题号、选区与排除项。空值表示没有可向用户展示的已核实文字。"""
    text = stream.partial_text(data)
    if not text or len(text) > 2000:
        return ''
    # 未收到完整答案，不能用其他题号、片段或已撤销的偏好推断本次结果。
    sample = samples['P']
    ticket = sample['question'].split('。')[0].split(' ')[1]
    if ticket not in text or not any(value in text for value in sample['expect']):
        return ''
    if any(value in text for value in c.prohibited(samples, 'P')):
        return ''
    return text


def interrupt_at_delta(reader, samples):
    """只读到首个可核实的日期片段即停止。由外层关闭该次连接，禁止读取尾部、重发或补造终态。"""
    data = bytearray()
    frames = 0
    while len(data) < 2_000_000:
        line = reader.readline(2_000_001 - len(data))
        if not line:
            break
        data.extend(line)
        # 只从完整帧边界取前缀。限制诊断窗口，不能把服务端完成事件记作受控断流。
        if line not in (b'\n', b'\r\n'):
            continue
        frames += 1
        if frames > 160:
            break
        if b'response.output_text.delta' not in data:
            continue
        # 取到本题可核实内容才主动断开。拒绝处理后续损坏或含其他类型动作的内容。
        prefix = bytes(data)
        if checked_fragment(prefix, samples):
            return prefix, frames
    raise ValueError('NO_VERIFIED_PREFIX')


def _require_fields(actual, expected, code):
    """逐字段核实本轮所需证据，允许无关统计字段。数字不能代替布尔决定，布尔也不能充当调用次数。"""
    c.require(type(actual) is type(expected), code)
    if type(expected) is dict:
        for key, value in expected.items():
            _require_fields(actual.get(key), value, code)
    elif type(expected) is list:
        # 引用顺序及数量必须准确；不能用集合或字符串代替一份有序记录。
        c.require(len(actual) == len(expected), code)
        for item, value in zip(actual, expected):
            _require_fields(item, value, code)
    else:
        c.require(actual == expected, code)


def open_window(context, verify):
    """仅以白名单环境启动独立窗口，verify 对实窗真实投影作最后比对。题目和回执不进入命令行。"""
    script = Path(__file__).with_name('codex-window.mjs')
    env = {k:os.environ[k] for k in ('SYSTEMROOT','TEMP','TMP','WINDIR','PATH','COMSPEC','PATHEXT')}
    proc = subprocess.Popen([shutil.which('node.exe'), script], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=env)

    def transfer(value):
        """逐行收发，仅允许一次窗口请求和一次结果，错误不记录原文。"""
        proc.stdin.write(c.encode(value) + b'\n')
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())

    try:
        request = transfer(context)
        expected = {'request':context['expected']}
        c.require(request == expected, 'WINDOW_INPUT')
        _require_fields(request, expected, 'WINDOW_INPUT')
        # 只有窗口实际确认并受理后才执行本次实验，核对及重载不允许重发。
        answer = verify()
        result = transfer(answer)
        c.require('window' in result, 'WINDOW_CHECK')
        return result['window']
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            # 驱动等待回复时控制端可能已停止，关闭本次子进程，不再自行重启。
            proc.kill()
            proc.wait()
        proc.stdout.close()


def _cases(report):
    """实窗还须验撤销后新题 R，不能只凭前三题通过和 R 有终态推断其模型、来源、次数也一致。"""
    rows, preflight = report.get('cases'), report.get('preflight')
    c.require(type(rows) is dict and type(preflight) is dict, 'MISSING_CASE')
    for key in 'PABR':
        locations = ['第 3 段', '第 5 段'] if key == 'P' else ['第 1 段']
        # 只有个人、甲、乙有独立的本机预检。真实目标的模板移除三组工具，不能换用默认环回的五组。
        counts = dict(selected=len(locations), toolsDropped=3)
        if key != 'R':
            _require_fields(preflight.get(key), dict(counts, local=True), 'PREFLIGHT')
        # 每题的完成证据都须与重开记录一致。撤销题与个人题同库不同聊天，单独核对首段及唯一调用。
        row = rows.get(key)
        required = dict(counts, runId=report['runId'], status=200, sent=1, completed=True, duplicateBlocked=True,
                        structure=dict(modelMatches=True), citations=list(range(1, len(locations)+1)),
                        reopened=dict(locations=locations, attempts=1, calls=1, drafts=0))
        # 早期窗口记录尚未单列逐题投影比对；有该字段时不能忽略失败或未知结果。
        _require_fields(row, required, 'MISSING_REVOCATION' if key == 'R' else 'INCOMPLETE')
        c.require(row.get('inputMatched', True) is True, 'WINDOW_INPUT')
    # 三题资格判定仍服务于撤销题之前的检查，只传它所需的原始三组。
    return {key:rows[key] for key in 'PAB'}


def _binding(report):
    """仅复查当前控制程序的临时证据。历史报告不在此读取，也不能用重新打开窗口的时间刷新期限。"""
    c.require(type(report) is dict, 'NOT_ADMITTED')
    run, verified = report.get('runId'), report.get('verifiedAt')
    c.require(type(run) is str and run and run.strip() == run, 'MIXED_CASES')
    c.require(type(verified) is int and verified > 0 and 0 <= int(time.time()*1000)-verified < 120000, 'EXPIRED')
    # 宿主反例和记忆对照缺一不可。严格校验 Python 中可能相等的 0、False 和 1、True。
    _require_fields(report, dict(binary=c.BINARY, version=c.AGENT, policy=c.POLICY, profile='CDX-local-projection-http-01',
        host=dict(blocked=list(c.BLOCKED_METHODS), writtenBytes=0, reverseRequestBlocked=True),
        preflight=dict(memoryBlocked=True), memoryCounts=[0,1,0], revokedMarkerExcluded=True,
        cases=dict(P=dict(pending=True, dateDisagreement=True))), 'NOT_ADMITTED')
    # 旧汇总结论不能代替逐项核对。将重新计算的结果交给窗口，避免共享调用者可变的检查对象。
    checks = c.eligibility(dict(report, cases=_cases(report)))
    _require_fields(report.get('checks'), checks, 'NOT_ADMITTED')
    c.require(report['checks'] == checks and all(ok is True for ok in checks.values()), 'NOT_ADMITTED')
    return dict(runId=run, verifiedAt=verified, checks=checks, version=c.AGENT, policy=c.POLICY, profile=report['profile'])


def _question(sample):
    """当前实窗只核对一份有两个片段的新题，题目、规则与有序正文均须完整且不能携带额外操作。"""
    c.require(type(sample) is dict, 'WINDOW_INPUT')
    for field in ('rule', 'question'):
        c.require(type(sample.get(field)) is str and sample[field].strip(), 'WINDOW_INPUT')
    parts = sample.get('excerpts')
    # 按窗口选择的两处原件依次编号，拒绝隐式转换成整数的布尔值。
    c.require(type(parts) is list and len(parts) == 2, 'WINDOW_INPUT')
    for index, part in enumerate(parts, 1):
        _require_fields(part, dict(number=index), 'WINDOW_INPUT')
        c.require(set(part) == {'number','text'} and type(part['text']) is str and part['text'].strip(), 'WINDOW_INPUT')
    return c.sample_input(sample)


def exercise_window(report, sample, verify, *, interrupt=False, capture=False):
    """使用同批未过期记录测试一份新题。确认窗口可能等待人工操作，调用验证函数前再核对一次。"""
    binding = _binding(report)
    question = _question(sample)
    context = dict(binding, expected=json.loads(question), model='本批固定目标 '+binding['runId'][:8],
                   interrupt=interrupt, decisions=not interrupt, capture=capture)

    def confirmed():
        """只允许窗口最初绑定的批次和虚构题，拒绝等待期间超时、替换证据、改题或改变选区。"""
        c.require(_binding(report) == binding, 'NOT_ADMITTED')
        c.require(_question(sample) == question and c.encode(context['expected']).decode() == question, 'WINDOW_INPUT')
        return verify()

    return open_window(context, confirmed)

def local_check():
    """复跑两个独立模拟窗口。没有外部交换函数和截图权限，不能生成准入记录或覆盖实测结果。"""
    result = {}
    for interrupted in (False, True):
        expected = json.loads(c.sample_input(c.fixtures()['P']))
        # 仅允许当前新建的临时服务使用这份合成输入，正式启动不识别任何模拟提供方。
        context = dict(expected=expected, runId='offline', profile='本机演练', policy='offline', version='模拟',
                       verifiedAt=int(time.time()*1000), checks=dict.fromkeys(['E01','E02','E03','E04'], True),
                       model='模拟模型', interrupt=interrupted, decisions=not interrupted, capture=False)
        # 固定片段只作为断流的窗口回归，真实流格式交由单独的协议测试。
        reply = dict(partial='【模拟】周一的计划为 6 月 18 日') if interrupted else dict(
            text='【模拟】两份日期不一致，6 月 18 日与 6 月 20 日仍待确认。', citations=[1,2])
        key = 'interruption' if interrupted else 'decisions'
        result[key] = open_window(context, lambda:reply)
    return result


if __name__ == '__main__':
    print(json.dumps(local_check(),ensure_ascii=False))
