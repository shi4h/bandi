"""单次实装虚构题的事后诊断。保留原宿主的增量与终态裁决，临时文件仅存计数和固定枚举编号。"""
import codecs
from dataclasses import replace
import hashlib
import json
import os
import re
from types import MethodType

from . import codex_stream as stream
from .codex_trial import MAX_STREAM
from .w20_wire import _active


_COUNTS = ('实收字节', '实收分块', '观察字节', '块尾整帧次数', '原抽查次数', '终态前抽查次数',
           '抽查正文可解析次数', '实发增量数', '完整数据帧', '消息项', '推理项', '推理片段帧',
           '正文片段帧', '缓冲开启帧', '缓冲关闭帧', '应编号缺号帧', '跳号帧', '起始目标缺失帧')
_FLAGS = ('观察截断', '已见终态', '终态前完整前缀正文可解析')
_REASONS = ('无', '推理项', '推理片段', '其他事件', '缓冲未关闭', '缓冲位置', '附加字段',
            '概率信息', '缺序号', '非消息项', '序号不连续', '结构或次序')
_REASON = '严格片段首拒'
_BODY = '终态前正文语法'
_SHAPES = ('事件已拒', '尚无正文片段', '起始不符', '空引用闭合被拒', '正文或引用未通过', '无可见正文', '可解析')
_BOUNDARY = re.compile(rb'\r?\n\r?\n')


def _require(condition):
    """统计缺件或格式越界只用内部固定错误，调用层折为未知，防止将原始报文带出。"""
    if not condition:
        raise ValueError('STATS_SCOPE')


def _read(file, limit):
    """限定本批固定名称的数字小件，核对实际句柄和读前后身份。拒绝符号链接、硬链接及并发换件。"""
    before = file.lstat()
    _require(file.is_file() and file.resolve(strict=True) == file and before.st_nlink == 1 and 0 < before.st_size <= limit)
    with file.open('rb') as handle:
        _require(os.path.samestat(before, os.fstat(handle.fileno())))
        data = handle.read(limit + 1)
    # 身份和尺寸一起绑定，避免沿用同内容替身或正在写入的半份观察。
    after = file.lstat()
    _require(os.path.samestat(before, after) and after.st_nlink == 1 and before.st_mtime_ns == after.st_mtime_ns
             and len(data) == before.st_size == after.st_size)
    return data, (before.st_dev, before.st_ino, before.st_mtime_ns)


def _stamp(scope):
    """只对本次临时根和计时件的物理属性做内部一致性核对，不取业务内容、配置或原生标识。"""
    return hashlib.sha256(repr(scope).encode('ascii')).hexdigest().encode('ascii')


def arm_stats(root):
    """父控制器只能在刚签发的原计时空根独占启用一次，本批双路测试不能中途转为单题诊断。"""
    active = _active(root)
    _require({entry.name for entry in root.iterdir()} == {'armed'})
    with (root / 'stats-armed').open('xb') as handle:
        handle.write(_stamp(active))


def _scope(root):
    """每次绑定和收尾均复核原计时标记与诊断标记，第二次发送使整批单题观察失效。"""
    active = _active(root)
    marker, identity = _read(root / 'stats-armed', 64)
    _require(marker == _stamp(active) and not any(os.path.lexists(root / name) for name in ('sent1', 'read1')))
    return active, identity


def _receipt(root):
    """只认唯一已写完的原始计时件，返回配对身份及实收长度。没有原收尾时不得生成零观察。"""
    scope = _scope(root)
    sent, start_key = _read(root / 'sent0', 64)
    received, end_key = _read(root / 'read0', 64)
    _require(re.fullmatch(rb'[1-9]\d* [1-9]\d*', sent) and re.fullmatch(rb'[1-9]\d* [1-9]\d* [1-9]\d*', received))
    start, _ = map(int, sent.split())
    first, last, total = map(int, received.split())
    # 计时与统计各有独立的成功条件，不用观察字节推算传输完成。
    _require(start <= first <= last and 0 < total <= MAX_STREAM and scope == _scope(root))
    return scope, start_key, end_key, total


def _validate(row, total):
    """回读时交叉核量。超上限后宿主把计数设为上限，不能以该哨兵声称真实发过对应次数。"""
    _require(row['实收字节'] == total and 0 < row['实收分块'] <= total and row['观察字节'] <= min(524288, total))
    _require(row['观察截断'] == (row['观察字节'] < total) and (row['已见终态'] or row['观察截断']))
    _require(row['实发增量数'] <= row['抽查正文可解析次数'] <= row['终态前抽查次数'] <= row['原抽查次数'] <= 128)
    _require(row['终态前完整前缀正文可解析'] == (row[_BODY] == '可解析'))
    _require(row['原抽查次数'] <= row['块尾整帧次数'] <= row['实收分块'])
    # 所有分类只量完整数据帧，推理与消息按新增项计一次，不把完成事件再算一项。
    _require(row['消息项'] + row['推理项'] <= row['完整数据帧'] <= row['观察字节'])
    _require(row['缓冲开启帧'] + row['缓冲关闭帧'] <= row['完整数据帧'])
    _require(all(row[key] <= row['完整数据帧'] for key in _COUNTS[9:]))


def read_stats(root):
    """父控制器在退出临时根前读回单次统计，仅解码固定列数字与枚举。丢件、异常和未完成都返回未知。"""
    try:
        receipt = _receipt(root)
        raw, _ = _read(root / 'stats0', 512)
        stamp, *fields = raw.split(b' ')
        _require(stamp == _stamp(receipt) and len(fields) == len(_COUNTS) + len(_FLAGS) + 2)
        # 禁止任意字段名、额外文本及未知枚举经过回读进入验收输出。
        _require(all(re.fullmatch(rb'0|[1-9][0-9]{0,6}', field) for field in fields))
        numbers = list(map(int, fields))
        row = dict(zip(_COUNTS, numbers))
        _require(all(value in (0, 1) for value in numbers[len(_COUNTS):-2]))
        row.update(zip(_FLAGS, map(bool, numbers[len(_COUNTS):-2])))
        row[_REASON] = _REASONS[numbers[-2]]
        row[_BODY] = _SHAPES[numbers[-1]]
        _validate(row, receipt[-1])
        _require(receipt == _receipt(root))
        return row
    except (OSError, ValueError, IndexError, RuntimeError):
        return None


def _frame(view, start, end):
    """按完整空行边界解码一帧。原 _frames 要求 bytes，不能为诊断复制整个 bytearray，只识别原规则的 LF、CRLF 子集。"""
    source = codecs.decode(view[start:end], 'utf-8-sig' if start == 0 else 'utf-8').replace('\r\n', '\n')
    _require('\r' not in source)
    name, parts = None, []
    for line in source.split('\n'):
        if not line or line.startswith(':'):
            continue
        # 与原拆帧相同，事件名只可声明一次，续行之间只还原标准换行。
        key, _, value = line.partition(':')
        value = value.removeprefix(' ')
        if key == 'event':
            _require(name is None and value)
            name = value
        elif key == 'data':
            parts.append(value)
        else:
            _require(key in ('id', 'retry'))
    _require(name is None or parts)
    return name, '\n'.join(parts) if parts else None


def _rejection(event, error):
    """只在原严格片段解析器已拒绝后按相同检查次序分类。未知键、事件名及异常内容绝不进入输出。"""
    kind = event['type']
    if kind not in stream._PARTIAL_FIELDS:
        return '推理片段' if kind in stream._REASONING else '其他事件'
    allowed = stream._PARTIAL_FIELDS[kind] | {'type', 'sequence_number', 'response_id', 'safety_buffering'}
    if 'safety_buffering' in event:
        if kind not in ('response.created', 'response.in_progress', 'response.output_text.delta'):
            return '缓冲位置'
        if event['safety_buffering'] is not False:
            return '缓冲未关闭'
    # 先判白名单再判断号和消息类型，避免将前面的拒绝错误归因到后续推理项。
    if not event.keys() <= allowed:
        return '附加字段'
    if event.get('logprobs'):
        return '概率信息'
    if kind != 'response.metadata' and 'sequence_number' not in event:
        return '缺序号'
    if kind in stream._ITEMS and event['item']['type'] != 'message':
        return '推理项' if event['item']['type'] == 'reasoning' else '非消息项'
    return '序号不连续' if error.args == ('SEQUENCE_GAP',) else '结构或次序'


class _Scan:
    """收尾时在原观察前缀上顺序重放严格语法，仅能说明正文语法，不推断身份、权限和最终采纳。"""

    def __init__(self, row):
        """绑定当前数字栏，建立独立严格解析状态。原先已展示的正文和原宿主对象均不参与重放。"""
        self.row = row
        self.state = stream._Stream()
        self.sequence = None

    def _classify(self, event):
        """统计完整帧的协议形状。即使首个严格片段已失败，仍可独立数清后续消息、推理与序号。"""
        row, kind = self.row, event['type']
        row['完整数据帧'] += 1
        if kind == 'response.output_item.added':
            row['消息项'] += int(event['item']['type'] == 'message')
            row['推理项'] += int(event['item']['type'] == 'reasoning')
        # 起始帧只查是否缺席，禁止取目标字符串、访问宿主配置或凭此认定身份一致。
        if kind in ('response.created', 'response.in_progress'):
            row['起始目标缺失帧'] += int('model' not in event['response'])
        row['推理片段帧'] += int(kind in stream._REASONING)
        row['正文片段帧'] += int(kind == 'response.output_text.delta')
        row['缓冲开启帧'] += int(event.get('safety_buffering') is True)
        row['缓冲关闭帧'] += int(event.get('safety_buffering') is False)
        # 允许原协议中无编号的附加元数据，只有可投影片段的事件才统计应有序号缺失。
        if 'sequence_number' in event:
            number = stream._number(event['sequence_number'])
            row['跳号帧'] += int(self.sequence is not None and self.sequence + 1 != number)
            self.sequence = number
        elif kind in stream._PARTIAL_FIELDS and kind != 'response.metadata':
            row['应编号缺号帧'] += 1

    def _body(self, final=False):
        """仅在实际几何抽查点或终态前用原正文语法判定。最终一次可独立区分空引用闭合，绝不据此放行。"""
        if self.row[_REASON] != '无':
            return '事件已拒'
        if not self.state.deltas:
            return '尚无正文片段'
        source = self.state.text or ''.join(self.state.deltas)
        try:
            return '可解析' if stream._answer_prefix(source) else '无可见正文'
        except (stream._Rejected, ValueError, TypeError, KeyError, AttributeError, IndexError, RecursionError, OverflowError):
            if not stream._TEXT_START.match(source):
                return '起始不符'
        # 无资料题可能把空数组与正文同时收齐。原片段规则要求先有编号，不能将这种拒绝误归为未收正文。
        if final and self.state.phase == 'closed':
            answer = json.loads(source, object_pairs_hook=stream._object, parse_constant=stream._invalid_number)
            if list(answer) == ['text', 'citations'] and answer['citations'] == []:
                return '空引用闭合被拒'
        return '正文或引用未通过'

    def _consume(self, name, payload):
        """调用原严格 JSON 与片段验证。自然终态本来就不可增量展示，不将其计入片段首拒。"""
        event = json.loads(payload, object_pairs_hook=stream._object, parse_constant=stream._invalid_number)
        self._classify(event)
        if event['type'] == 'response.completed':
            self.row['已见终态'] = True
            self.row[_BODY] = self._body(final=True)
        if self.row['已见终态'] or self.row[_REASON] != '无':
            return
        # 严格片段首次失败后不跳过该帧继续拼正文。完整流的成功由原业务收尾独立保证。
        try:
            stream._partial_event(self.state, name, event)
        except (stream._Rejected, ValueError, TypeError, KeyError, AttributeError, IndexError, RecursionError, OverflowError) as error:
            self.row[_REASON] = _rejection(event, error)

    def scan(self, buffer, checks):
        """只读已有缓冲，按完整帧逐个消费，半帧不解码。实际抽查位置必须与公开帧边界逐个对齐。"""
        start = 0
        with memoryview(buffer).toreadonly() as view:
            for boundary in _BOUNDARY.finditer(view):
                name, payload = _frame(view, start, boundary.start())
                start = boundary.end()
                if payload is not None and payload != '[DONE]':
                    self._consume(name, payload)
                # 一块可能含多帧，只有块尾原观察器真正执行过抽查才有展示机会。
                if start in checks:
                    checks.remove(start)
                    if not self.row['已见终态']:
                        self.row['终态前抽查次数'] += 1
                        self.row['抽查正文可解析次数'] += int(self._body() == '可解析')
        _require(not checks)
        if not self.row['已见终态']:
            self.row[_BODY] = self._body(final=True)
        self.row['终态前完整前缀正文可解析'] = self.row[_BODY] == '可解析'


def attach(measured, original, timing):
    """仅绑定本题原宿主观察器，返回同一取消、写完与计时路径。增量按原顺序先执行，诊断失败不能影响原返回。"""
    _require(isinstance(original, MethodType))
    preview = original.__self__
    spec = original.__func__.__globals__.get('__spec__')
    _require(spec and spec.name == 'scripts.codex_host' and original.__func__.__qualname__ == '_Preview.observe')
    scope = _scope(timing.root)
    _require(scope[0] == timing.proof and not preview.buffer and not preview.count and not preview.minimum)
    row = dict.fromkeys(_COUNTS, 0)
    row.update(dict.fromkeys(_FLAGS, False))
    row[_REASON] = '无'
    checks, minimum, valid = set(), 0, True

    def observe(chunk):
        """原观察先返回，随后仅记数字位置和计数。超限会把原 count 置满，此后保持最后的真实发出数。"""
        nonlocal minimum, valid
        result = measured.observe(chunk)
        try:
            row['实收分块'] += 1
            if len(preview.buffer) == timing.total:
                row['实发增量数'] = preview.count
                row['块尾整帧次数'] += int(preview.buffer.endswith((b'\n\n', b'\r\n\r\n')))
                # 只有原观察器完成大小与频率门禁后才推进 minimum，避免用块尾推猜抽查。
                if minimum != preview.minimum:
                    minimum = preview.minimum
                    checks.add(timing.total)
        except Exception:
            valid = False
        return result

    def finish():
        """原收尾成功后才复核同一题的观察缓冲。只落固定数字，不保存原帧、身份、配置、正文或异常。"""
        result = timing.finish()
        if not valid or not timing.finished or timing.slot != 0:
            return result
        try:
            receipt = _receipt(timing.root)
            _require(receipt[0] == scope and receipt[-1] == timing.total)
            row['实收字节'], row['观察字节'] = timing.total, len(preview.buffer)
            row['观察截断'] = row['观察字节'] < timing.total
            row['原抽查次数'] = len(checks)
            # 所有严格重放在原业务已验证后进行，异常时不落件也不向外层传递任何细节。
            _Scan(row).scan(preview.buffer, checks)
            _validate(row, timing.total)
            values = [int(row[key]) for key in _COUNTS + _FLAGS] + [_REASONS.index(row[_REASON]), _SHAPES.index(row[_BODY])]
            _require(receipt == _receipt(timing.root))
            with (timing.root / 'stats0').open('xb') as handle:
                handle.write(_stamp(receipt) + b' ' + b' '.join(str(value).encode('ascii') for value in values))
        except Exception:
            pass
        return result

    return replace(measured, observe=observe), finish
