"""只接收 desktop/reviewSession.ts 和 reviewChecks.ts 定义的虚构导出第二版，向引擎投影固定文本。"""
from datetime import datetime, timezone
import re

from .codex_probe import require


HEADER = '姓名,房间,电话'
EXAMPLE = HEADER + '\n小禾,,示例号码\n'
PATCH = '@@ -1 +1 @@\n-姓名,电话,房间\n+' + HEADER
CHECKS = {'columns': '字段顺序正确', 'empty': '房间列保留空值，电话仍在第三列'}
FILES = {('前端', '导出模板.csv'), ('前端', '空房间号用例.csv'), ('服务', '字段约定.csv')}
UUID = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}')
DIGEST = re.compile(r'[a-f0-9]{64}')


def _fields(row, keys):
    """按契约字段全等校验对象；拒绝把原会话、授权、文件路径或程序参数夹进合法收件。"""
    require(type(row) is dict and set(row) == set(keys.split()), 'FIELDS')


def _files(rows):
    """核对虚构两仓三份来源的固定归属和摘要，前端模板及新增用例必须来自同一基线。"""
    require(type(rows) is list and len(rows) == 3, 'FILES')
    bases = {}
    for row in rows:
        _fields(row, 'repo name base hash')
        # 不把文件名和摘要交给模型；它们只用于宿主核验本次选择的版本。
        require(DIGEST.fullmatch(row['hash']) and re.fullmatch(r'[a-f0-9]{40}(?:[a-f0-9]{24})?', row['base']), 'FILE')
        bases[(row['repo'], row['name'])] = row['base']
    require(bases.keys() == FILES, 'FILES')
    require(bases['前端', '导出模板.csv'] == bases['前端', '空房间号用例.csv'], 'BASE')


def _instant(value):
    """只接收桌面检查器生成的 UTC 时间，拒绝使用本地时区或非法日期补全证据。"""
    require(re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z', value), 'TIME')
    return datetime.fromisoformat(value[:-1] + '+00:00')


def _observations(test, attempt):
    """逐条核对内存测试的名称、布尔标志及对应短观察，返回来自本机常量表的两项文本。"""
    _fields(test, 'attemptId startedAt finishedAt source checks')
    require(type(test['attemptId']) is str and UUID.fullmatch(test['attemptId']) and test['attemptId'] != attempt, 'ATTEMPT')
    require(_instant(test['startedAt']) <= _instant(test['finishedAt']) <= datetime.now(timezone.utc), 'TIME')
    # 审批测试和外部命令回执均不属于第二版的固定内存测试。
    rows = test['checks']
    require(test['source'] == 'memory' and type(rows) is list and len(rows) == 2, 'TEST')
    for row, (name, expected) in zip(rows, CHECKS.items()):
        # 仅核对格式曾让失败观察到达连接器。与 handoff 同步，只允许两项依序通过，负面复核意见仍可返回。
        _fields(row, 'name passed observed')
        require(row['name'] == name and row['passed'] is True and row['observed'] == expected, 'CHECK')
    return CHECKS.copy()


def project(packet):
    """核实单一收件的本地关联，只返回固定复核事实；宿主仍须校验实际来源、当前任职和尝试归属。"""
    _fields(packet, 'attemptId input')
    # 实进程入口曾跳过原适配器的尝试号检查。这里统一验证，避免畸形号先询问许可或占用有效版次。
    require(type(packet['attemptId']) is str and UUID.fullmatch(packet['attemptId']), 'ATTEMPT')
    data = packet['input']
    _fields(data, 'kind version planVersion scopeId taskId developerId reviewerId sourceStamp testStamp '
                  'files patch agreement caseText test')
    # 这条通道不支持首版、登录样本或未来版本，也不允许同一执行者自审。
    require(data['kind'] == 'export' and type(data['version']) is int and data['version'] == 2, 'VERSION')
    require(type(data['planVersion']) is int and 0 < data['planVersion'] < 2**53, 'PLAN')
    require(all(UUID.fullmatch(data[key]) for key in ('scopeId', 'taskId', 'developerId', 'reviewerId')), 'BINDING')
    require(data['developerId'] != data['reviewerId'], 'ACTOR')
    # 仓库名、任务号、执行人、尝试及摘要只在本机使用，不进入外部会话。
    require(DIGEST.fullmatch(data['sourceStamp']) and data['testStamp'] == data['sourceStamp'], 'STAMP')
    require(data['patch'] == PATCH and data['agreement'] == HEADER and data['caseText'] == EXAMPLE, 'EXPORT')
    _files(data['files'])
    checks = _observations(data['test'], packet['attemptId'])
    return dict(patch=PATCH, agreement=HEADER, caseText=EXAMPLE, checks=checks)
