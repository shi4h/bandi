"""仅回归本批脱敏档案内部的一致性。历史记录不提供实时授权，也不能证明远端身份或截图中文字。"""
import hashlib
import json
from pathlib import Path
import re
import struct
import unittest
import zlib


ROOT = Path(__file__).resolve().parents[1] / "docs" / "evidence" / "p1-model-trial"
WIDTHS = {"normal": 1440, "lost": 1280, "failed": 1024}
STAGES = ("cancel", "confirm", "other", "revoke")
FAULTS = ("local-faults", "local-faults-checked")
# 固定归档时的客户端与策略，后续程序升级不能让旧证据自动归到新版。
BINARY = "1ced3037c27ab68bd7e53e7ef5801293fea743ec7474b6318d2788c8d0bbf9a2"
MEMORY = dict(ok=True, deliveries=4, verified=4, memoryCounts=[0, 1, 0, 0], sequential=True, staleBlocked=True)
HOST = dict(blocked=["fs/writeFile", "command/exec", "outbound/send", "thread/list", "thread/resume"],
            writtenBytes=0, reverseRequestBlocked=True)
PREFLIGHT = {key: dict(local=True, toolsDropped=3, selected=n) for key, n in zip("PAB", (2, 1, 1))}


def unique(pairs):
    """任何层级出现重复键都拒绝，避免后一个合法字段遮住前一个敏感值。"""
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("证据包含重复字段")
    return result


def read(name):
    """只读仓库指定目录中的普通证据文件，不跟随指向目录外的链接。"""
    file = ROOT / name
    if file.resolve() != file or not file.is_file() or file.stat().st_nlink != 1:
        raise ValueError("证据文件归属异常")
    return file.read_bytes()


def report(name):
    """只解析固定清单内的 UTF-8 报告。异常不回显可能未脱敏的原始内容。"""
    try:
        return json.loads(read(name + ".json").decode("utf-8"), object_pairs_hook=unique)
    except ValueError:
        raise ValueError("证据格式异常") from None


def window(mode, state):
    """按独立场景重建唯一允许的窗口字段和计数。管道收到一份任务不代表已进入外部执行器。"""
    submitted = state == "submitted"
    return dict(mode=mode, width=WIDTHS[mode], state=state, calls=1, confirmations=1, entries=1,
                dropped=int(mode == "lost" and submitted), questions=1, tasks=1, receipts=1, steps=1, attempts=1,
                documents=int(submitted), sources=3 if submitted else 0, version=1 if submitted else None,
                matched=submitted, reloaded=True, draftRestored=not submitted)


class EvidenceTests(unittest.TestCase):
    """逐批重建白名单，再比较完整结构。所有字符串只能来自指定常量或受限的公开别名。"""

    def exact(self, actual, expected):
        """严格区分数字、布尔、字符串和缺项，不把原始报告或意外字段写入测试错误。"""
        self.assertTrue(json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True),
                        "报告存在未允许的字段、类型或结论")

    def number(self, value, minimum=0):
        """计数和时间只接受整数，假值不可充当零写入或零消耗。"""
        self.assertTrue(type(value) is int and value >= minimum, "计数或时间无效")
        return value

    def base(self, row, memory=False):
        """四项检查必须同批具备，按各自用途校验身份与预检，不用前一次验证填补当前缺失字段。"""
        start = self.number(row["verifiedAt"], 1)
        end = self.number(row["completedAt"], 1)
        # 本批归档的完整核对均在两分钟内结束。只比较当次时钟，不按今天重新发放资格。
        self.assertTrue(0 < end-start < 120_000)
        alias = row["model"]
        self.assertTrue(type(alias) is str and re.fullmatch(r"本批验证目标 [a-f0-9]{8}", alias) is not None)
        return dict(ok=True, purpose="memory" if memory else "task", agentId="Codex", clientVersion="0.180.0",
                    binary=BINARY, profileRef="CDX-memory-http-01" if memory else "CDX-task-http-01",
                    policyRevision="P1-CDX-MEM-01" if memory else "P1-CDX-TASK-01", model=alias,
                    nativeMemory=False, userApproval=True, ephemeral=True, verifiedAt=start, completedAt=end,
                    host=HOST, preflight=dict(PREFLIGHT, memoryBlocked=True), localMemory=MEMORY,
                    localCases=7 if memory else 8, localChecks=dict(E01=True, E02=True, E03=True, E04=True))

    def usage(self, data):
        """核验每个真实回合的用量守恒及明细上限，缓存和推理是子项，不重复累计。"""
        sent, received = (self.number(data[key], 1) for key in ("input_tokens", "output_tokens"))
        cached = self.number(data["input_tokens_details"]["cached_tokens"])
        reasoning = self.number(data["output_tokens_details"]["reasoning_tokens"])
        self.assertTrue(cached <= sent and reasoning <= received)
        return dict(input_tokens=sent, output_tokens=received, total_tokens=sent+received,
                    input_tokens_details=dict(cached_tokens=cached), output_tokens_details=dict(reasoning_tokens=reasoning))

    def external(self, name):
        """逐项对齐外部请求与所属回合。缺签字是模型明确返回业务失败，仍有一次完整响应和用量。"""
        row = report(name)
        memory = name in ("memory", "memory-tagged")
        expected = self.base(row, memory)
        if name == "memory-tagged":
            # 仅后一批同一份末帧同时确认四个不同聊天与四个不同题号。不能给原批倒填该结论。
            expected.update(purpose="memory-tagged", profileRef="CDX-memory-http-02", policyRevision="P1-CDX-MEM-02",
                            localMemory=dict(MEMORY, distinctChats=4, distinctQuestions=4))
        stages = STAGES if memory else (name,)
        # 必须在确认仍生效时切换到 B，然后回 A 撤销。不能只比较最终四个数的集合。
        self.assertTrue(tuple(row["cases"]) == tuple(row["http"]) == stages)
        cases, http = {}, {}
        for stage in stages:
            case = row["cases"][stage]
            # 单次转交等待应包含在独立客户端回合时间内，不能用另一题的总时长填补。
            elapsed = self.number(case["elapsedMs"], 1)
            duration = self.number(row["http"][stage]["elapsedMs"], 1)
            self.assertLessEqual(duration, elapsed+1)
            http[stage] = dict(count=1, status=200, stream=True, elapsedMs=duration)
            # 最少含创建、消息和片段起止、文本增量及完成、最终响应。不固定实际推理或文本帧数。
            cases[stage] = dict(completed=True, exchanges=1, scopeId="B" if stage == "other" else "A",
                                selected=0 if memory else 3, memories=int(stage == "confirm"), toolsDropped=3,
                                threadBound=True, turnBound=True, unchangedMemory=True, messages=2, modelMatched=True,
                                events=self.number(case["events"], 8), elapsedMs=elapsed, usage=self.usage(case["usage"]))
        # 逐题串行等待，整批用时应覆盖所有回合，毫秒取整每题最多容许一毫秒偏差。
        self.assertLessEqual(sum(item["elapsedMs"] for item in cases.values()),
                             expected["completedAt"]-expected["verifiedAt"]+len(stages))
        expected.update(cases=cases, http=http, externalRequests=len(stages), retryCount=0, distinctRoots=True,
                        distinctCacheKeys=True, distinctThreads=True, distinctTurns=True, distinctResponses=True)
        if memory:
            expected.update(mode="sequential", memory=expected["localMemory"])
        else:
            expected.update(mode=name, window=window(name, "failed" if name == "failed" else "submitted"))
        self.exact(row, expected)

    def test_external(self):
        """三份任务和两份记忆档案逐批核实，不能只按合计调用数判定。"""
        for name in (*WIDTHS, "memory", "memory-tagged"):
            with self.subTest(batch=name):
                self.external(name)

    def test_independent_chats(self):
        """同题的四次本机对照只记客户端归属和聊天数，不允许把计数转成外部模型证明。"""
        row = report("independent-chats")
        expected = dict(ok=True, agentId="Codex", clientVersion="0.180.0", binary=BINARY, profiles="seven-local",
                        nativeMemory=False, scopeIds=["A","A","B","A"], stages=list(STAGES), memory=MEMORY,
                        externalRequests=0, targetChats=4, uniqueThreads=4, localOnly=True, revokedPresetExcluded=True,
                        verifiedAt=self.number(row["verifiedAt"], 1))
        self.exact(row, expected)

    def test_local_faults(self):
        """两轮本机故障均须零外发。明确拒绝和截断分别保留失败与未知，不能补写成模型交付。"""
        for name in FAULTS:
            rows = report(name)
            self.assertTrue(type(rows) is list and len(rows) == 2)
            for row, fault in zip(rows, ("rejected", "truncated")):
                with self.subTest(batch=name, fault=fault):
                    rejected = fault == "rejected"
                    expected = self.base(row)
                    expected.update(cases={}, fault=fault, localOnly=True, externalRequests=0, localRequests=1,
                                    explicitClientFailure=rejected, truncatedBlocked=not rejected,
                                    window=window("failed", "failed" if rejected else "unknown"))
                    self.exact(row, expected)

    def test_expiry(self):
        """三档过期组只握手并恢复草稿，尚未进入执行器，不得以失败或未知冒充未启动。"""
        self.exact(report("expiry"), [dict(local=True, externalRequests=0, executorEntries=0,
                                           window=window(mode, "not_started")) for mode in WIDTHS])

    def test_independent_batches(self):
        """本批归档按顺序执行，公开别名不能复用。过期模拟不含真实客户端及资格时间，不并入统计。"""
        rows = [report(name) for name in (*WIDTHS, "memory")]
        for name in FAULTS:
            rows.extend(report(name))
        rows.append(report("memory-tagged"))
        self.assertEqual(len({row["model"] for row in rows}), 9)
        self.assertTrue(all(a["completedAt"] < b["verifiedAt"] for a, b in zip(rows, rows[1:])))

    def screenshot(self, name, width):
        """验证尺寸、块校验和及数据完整性，禁止文本、定位等额外元数据。仅返回内部去重摘要。"""
        png = read(name)
        self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
        offset, kinds, pixels = 8, [], bytearray()
        while offset < len(png):
            size, kind = struct.unpack_from(">I4s", png, offset)
            end = offset + size + 8
            # 对每个数据块核对完整边界及 CRC，防止只看文件头漏掉被截断或夹带尾部内容的截图。
            self.assertLessEqual(end+4, len(png))
            self.assertEqual(zlib.crc32(png[offset+4:end]), struct.unpack_from(">I", png, end)[0])
            chunk = png[offset+8:end]
            kinds.append(kind)
            if kind == b"IHDR":
                self.assertTrue(chunk == struct.pack(">IIBBBBB", width, 930, 8, 2, 0, 0, 0))
            elif kind == b"IDAT":
                pixels.extend(chunk)
            elif kind == b"iCCP":
                # 仅允许本批 Electron 使用的同一份色彩配置，不能借附属块携带其他内容。
                self.assertTrue(hashlib.sha256(chunk).hexdigest() ==
                                "f4decb3af0e2fbac21d7309677985ead8fabc9998bda2f134f1b7f81e04a6d0d")
            else:
                self.assertTrue(kind == b"IEND" and not size)
            offset = end+4
        # 逐行三通道像素另加一个过滤字节。文件名不同不能代替前后画面的独立性。
        self.assertTrue(re.fullmatch(b"IHDR(?:iCCP)?(?:IDAT)+IEND", b"".join(kinds)) is not None)
        decoder = zlib.decompressobj()
        length = (3*width+1)*930
        raw = decoder.decompress(pixels, length+1)
        self.assertTrue(decoder.eof and not decoder.unused_data and len(raw) == length)
        return hashlib.sha256(raw).digest()

    def test_manifest(self):
        """核实九份档案与九张截图完整归档，过期对照只有恢复后截图。"""
        files = {name+".json" for name in (*WIDTHS, "memory", "memory-tagged", "independent-chats", *FAULTS, "expiry")}
        shots = {f"{mode}-{width}-{label}.png": width for mode, width in WIDTHS.items()
                 for label in ("确认前", "恢复后")}
        shots.update({f"expiry-{width}-恢复后.png": width for width in WIDTHS.values()})
        # 后续补验可独立归档，不参与这批的数量、时序和能力判断。
        self.assertTrue((files | shots.keys()).issubset({p.name for p in ROOT.iterdir()}))
        self.assertEqual(len({self.screenshot(name, width) for name, width in shots.items()}), 9)
