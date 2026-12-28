"""仅供宿主按所选模型核对 W17 原生模板。每次新建虚构题，环回完成也不签发项目许可。"""
from pathlib import Path
from queue import Empty

from . import codex_context as context
from . import codex_probe as c
from . import codex_trial as trial
from . import project_codex as project


# 不按异常文本的外观判定可否公开。即使配置、路径或原始标识恰好像错误码也不能回传。
_REASONS = {
    "BINARY", "BINARY_CHANGED", "MODEL", "VERSION", "APPROVAL", "SANDBOX", "THREAD", "INSTRUCTIONS",
    "NO_POST", "PROFILE", "EXTRA_MESSAGE", "CONTEXT_CHANGED", "CACHE_MISSING", "CONTEXT_REUSE",
    "TURN_SCOPE", "TURN_POLICY", "UNSELECTED", "ITEM_FORMAT", "PART_FORMAT", "MEMORY_CONTEXT", "INPUT",
    "WORK_CHANGED", "MEMORY_CHANGED", "MEMORY_DB_CHANGED", "NO_MEMORY_DB", "PROJECT_EVENT", "PROJECT_END",
    "PROJECT_ITEM", "PROJECT_SUMMARY", "PROJECT_DELTA", "FINAL_MISMATCH", "CLIENT_TIMEOUT", "LATE_EVENT",
}


def _shape(body, model):
    """对照项目七项模板列出结构差异。只输出已知策略字段名和计数，不保留原文、标识或未知键。"""
    settings = dict(context._TRIAL_SETTINGS, model=model)
    known = set(settings) | {"input", "client_metadata", "prompt_cache_key"}
    # 同一程序可能随模型改用顶层工具和另一套推理设置。布尔值不能和数字视作相等。
    changed = sorted(key for key in settings if key in body and not trial._strict(body[key], settings[key]))
    result = dict(missing=sorted(known - body.keys()), changed=changed, extraFields=len(body.keys() - known))
    items = body.get("input")
    if type(items) is not list or not all(type(item) is dict for item in items):
        return dict(result, inputs=None, topTools=None, inlineTools=None)
    # 工具位置和数目仅用于定位模板差异，不能代替工具定义、完整上下文或收件范围校验。
    inline = [item["tools"] for item in items if "tools" in item]
    top = body.get("tools", [])
    return dict(result, inputs=len(items), topTools=len(top) if type(top) is list else None,
                inlineTools=sum(map(len, inline)) if all(type(group) is list for group in inline) else None)


class _Loopback(project.Batch):
    """复用项目端唯一预检流程，只在严格判定之前观察一次原生投递，避免为诊断再开一轮。"""

    shape = None

    def _inspect(self, body, root, marker, case):
        """用本次请求生成无正文的差异摘要，原样交回同一批次核实临时目录、记忆标记和题号。"""
        c.require(self.shape is None, "DUPLICATE")
        self.shape = _shape(body, self.model)
        # 四项环回曾在此只得到 PROFILE。即使观察到熟悉的四项形状，也必须由七项项目策略拒绝。
        return super()._inspect(body, root, marker, case)


def diagnose(binary: Path, model: str) -> dict:
    """宿主只传已核实的本机程序和内存目标。单题本机合成，返回脱敏观察，不调用外部收件方。"""
    batch = None
    try:
        c.require(isinstance(binary, Path) and binary.is_absolute() and not binary.as_posix().startswith("//"), "BINARY")
        batch = _Loopback(binary, model, 1)
        # 预检含原生终态、关闭后的记忆库和实际工作区核对。只有全部通过才标记本机完成。
        batch.preflight(batch.cases[0])
        c.require(batch.shape is not None, "NO_POST")
        return dict(loopback=True, shape=batch.shape)
    except Empty:
        reason = "CLIENT_TIMEOUT"
    except Exception as exc:
        # 失败可能发生在原生收件前或正常投递后。保留已取得的计数，不打印异常堆栈或自动重试。
        reason = str(exc) if type(exc) is ValueError and str(exc) in _REASONS else "UNVERIFIED"
    return dict(loopback=False, shape=batch.shape if batch is not None else None, reason=reason)
