# T06 · Intel Mac 工作台四路实窗复测

2026-12-31，Echo。**两版各三轮均未通过 1,300 MiB 和 1,000 ms 两项预算。** 每轮均有不完整间隔，完整可比轮次为 0/6。即使只计完整间隔，所见峰值也已超限。每版 12 次真实投递、12 次明确结束、0 缺预留、0 缺启动、0 工具步骤，回报均保留合成题的四项要求。另有独立 B05 两次，合计 26/26。每轮关窗后立即及一秒后复查，已捕获进程残留均为 0。

沿用 QA-01 的 One 会话隔离、Alma 任务跟进对照和 ADR 0011 原尝试归属。用本机正式工作台项目队列补充离线夹具缺失的实际客户端、渲染、GPU 和后代进程。基准为仓内 b14f9ab 的 docs/67 §6 及 workspace-metrics 系列，Windows 工作集与 macOS RSS 存在平台差异。[QA-01](../../tickets/P4/QA-01.md) · [基线](3890590.json) · [复测](899bd87.json)

## 实测结果

A1、A2 为 Antigravity，C1、C2 为 Codex。时间单位 ms，共同窗口相对首个预留，由最晚投递到最早合法终态。四路耗时分别取同一次尝试的启动减预留。部分轮次两路 A 均在共同窗口之后才出现首个有效事件。下表按原契约保留投递交集。

|版本及轮次|A1|A2|C1|C2|共同窗口|长度|窗内帧 / 读错帧|完整 / 读错 / 成员变化间隔|
|---|---:|---:|---:|---:|---|---:|---:|---:|
|3890590 ①|8684|7865|136|133|4300–6480|2180|22 / 2|15 / 4 / 2|
|3890590 ②|6782|7075|125|124|3660–6181|2521|25 / 0|18 / 0 / 6|
|3890590 ③|6745|6796|140|125|4162–7487|3325|33 / 2|26 / 4 / 2|
|899bd87 ①|14218|13094|136|126|9110–11309|2199|22 / 1|15 / 1 / 5|
|899bd87 ②|6713|6966|131|121|3557–6454|2897|29 / 2|22 / 4 / 2|
|899bd87 ③|9106|11175|137|125|4838–6769|1931|20 / 1|12 / 1 / 6|

同帧 RSS（MiB）。应用包含主进程、渲染、GPU、网络、本地服务及其余非客户端成员。各路含所有已捕获后代。服务列为应用子项。按未舍入值求和，表中独立舍入。末列是窗内所有单帧的最大观察和，含成员变化及读取异常帧，基线第一轮该帧有读错。六轮的完整间隔峰值帧都含 11 个进程，窗内单帧最多 28 个。

|版本及轮次|完整间隔峰值|应用|其中服务|A1|A2|C1|C2|全部单帧最大观察和|
|---|---:|---:|---:|---:|---:|---:|---:|---:|
|3890590 ①|1540.21|771.21|142.61|303.63|301.94|83.69|79.74|1548.23|
|3890590 ②|1540.53|763.73|142.27|306.97|305.39|81.96|82.48|1549.91|
|3890590 ③|1517.43|746.42|142.75|301.27|304.71|82.50|82.52|1520.09|
|899bd87 ①|1476.17|702.66|81.58|305.64|303.98|82.66|81.22|1476.17|
|899bd87 ②|1449.18|680.73|81.24|303.14|302.68|81.19|81.43|1459.99|
|899bd87 ③|1442.21|678.90|81.51|300.88|299.74|82.26|80.43|1451.57|

同序轮次峰值观察差为 −64.04、−91.35、−75.22 MiB，服务一项少约 61 MiB。最慢启动差为 +5534、−109、+4379 ms。六路 A 耗时合计中，初始化应答到新会话应答占比由 39.9% 变为 44.2%，投递到首个有效事件由 57.9% 变为 54.4%。复测最慢 A1 的五段为 14、138、7051、2、7013 ms。客户端、网络、服务端各自耗时未知。样本间波动和漏帧限制了性能归因。

## 采样条件与边界

- 同机 macOS 26.7.5 x86_64，Intel i9-14900HX，32 逻辑核、48 GiB。Node 26.15.1，正式构建后以 scripts/live-build.mjs 的 application 启用工作台、关闭验证入口及中转。Electron 45.8.2，1280 × 900 可见窗口，Codex 0.180.0 与 Antigravity 1.6.7，客户端默认模型。每轮全新独立库、四个空白非仓库目录，Playwright 仅为选目录提供本轮路径，驱动主会话界面。只读、快速直跑、新任务、点名需求分析、无引用，关闭自动阶段、记忆和 MCP。两版同题同序，四条虚构短通知各保留时间、颜色、数量、物品。先发 A1、A2，观察两次投递后发 C1、C2，一路一次。归档前逐路对照任务、尝试、调用、队列终态、回报及目录仍为空。
- 基线于原尝试 running=1 插入语句返回后、事务内记时。新版仅在临时服务构建注册 onTiming，按写入行 RETURNING 的同号单调时间取预留，提交成功后才发布。写入至发布 1.434–2.523 ms 已计入。用 performance.timeOrigin 映射至系统毫秒，另存同源单调差，和原毫秒口径相差小于 1 ms。预留与启动通过原任务、尝试和调用关联。两版均在临时构建只观测管道写入返回、应答与终态，未扣除观测开销。投递取实际写入返回，新版 submitted 回调位于写入前。Codex 按原号有效 turn/start 应答，ACP 按同会话首个有效非空内容、工具事件或合法终态，本批均为 agent_thought_chunk。结束分别为 completed 与 end_turn。记录的是客户端协议事件。 [预留写入](../../../desktop/agentManager.ts#L1580) · [启动判定](../../../desktop/providers/projectAgent.ts#L324)
- 同机系统毫秒配单调时钟核漂移，最大 1.401 ms。预热 1 秒，每 100 ms 用 libproc 从本轮 Electron 根递归取样，父子关系和出生时刻核验，继续跟踪已见的孤儿。用应用登记的角色、服务直接子进程和对应尝试分组。取 pti_resident_size，全树在同一采样帧求和，共享页可能重复计入。两次采样间生灭的成员、未采到的峰值未知。六轮定时跳过 0，根数不符 0。按原 pair 检查前后两帧夹时均在窗内、无读错、成员及角色一致、计数连续，四个直接根齐备，取有效后帧的和。读错优先归类，单帧可影响相邻两个间隔。六轮共有 37 个无效间隔。

## 离线复算

每个 JSON 含三轮。offsets 按 A1、A2、C1、C2 排列，每行依次为预留、获得进程、初始化应答、会话应答、投递、启动、终态的相对毫秒。相邻差为各段，其中 Codex 建会话段包含读配置。新版 native 为写入至发布、写入至启动的单调毫秒差。allFrames、skipped、clockDrift 为全轮帧数、跳周期数和最大漂移。frames 保留整个共同窗口及两侧各一帧，字段为采样前后相对毫秒、采集器相对单调纳秒、错误数和成员表。成员行为轮内匿名序号、固定角色、所属路（0–3，应用为 null）、RSS KiB、截至当帧最大 RSS KiB、累计 CPU（100 ns）。后两项只供相邻帧连续性核验。expected 仅供复算后核对。

从含 b14f9ab 对象的本地仓库根目录运行下列命令。只读两份证据和固定版本的度量函数。退出 0 表示复算与记录一致，预算结果见 withinBudget。

```sh
node --input-type=module <<'NODE'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {safeJson} from './scripts/win-report.mjs'

const ref='b14f9ab7729b924aaef239b2c09eeda1d4c2a420'
const source=suffix=>execFileSync('git',['show',ref+':scripts/workspace-metrics'+suffix+'.mjs'],{encoding:'utf8'})
const metrics=source(''),processMetrics=source('-process')
const period=metrics.slice(metrics.indexOf('export function activePeriod('),metrics.indexOf('\n}',metrics.indexOf('export function activePeriod('))+2)
const essential=processMetrics.match(/^const essential=.+$/m)[0]
const functions=processMetrics.slice(processMetrics.indexOf('function pair('))
const js=[period,essential,functions,'export {pair}'].join('\n')
const {activePeriod,pair,resourceWindow}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))
const directory='docs/evidence/t06-intel-oncue-899bd87/'
const sum=rows=>rows.reduce((total,row)=>total+row[3],0)
for(const version of ['3890590','899bd87']) {
  const data=JSON.parse(readFileSync(directory+version+'.json','utf8'))
  safeJson(data)
  assert.equal(data.version.slice(0,7),version)
  assert.equal(data.rounds.length,3)
  for(const [i,round] of data.rounds.entries()) {
    const {offsets,native,expected}=round
    assert.equal(offsets.length,4)
    const timings=offsets.map((values,index)=>{
      assert.equal(values.length,7)
      assert.ok(values.every((n,j)=>Number.isInteger(n)&&(!j||n>=values[j-1])))
      const [held,,,,submitted,started,ended]=values
      const segments=values.slice(1).map((n,j)=>n-values[j])
      if(version==='899bd87') {
        const [publish,elapsed]=native[index]
        assert.ok(publish>=0&&publish<=elapsed&&Math.abs(elapsed-(started-held))<=1)
      }
      return {submitted,ended,ms:started-held,segments}
    })
    const frames=round.frames.map(([before,after,timeNs,errors,rows])=>({before,after,timeNs,errors,rows,cores:data.cores}))
    const window=activePeriod(timings,frames)
    const inside=frames.filter(f=>f.before>=window[0]&&f.after<=window[1])
    assert.deepEqual(inside,frames.slice(1,-1))
    assert.equal(round.skipped,0)
    const result=resourceWindow({frames,failure:false},window,4)
    assert.equal(result.客户端根数不符,0)
    let errors=0,changes=0,peak,valid=0
    for(let j=1;j<inside.length;j++) {
      const a=inside[j-1],b=inside[j]
      if(!pair(a,b)) {
        if(a.errors||b.errors)errors++
        else {
          assert.notDeepEqual(a.rows.map(r=>r[0]),b.rows.map(r=>r[0]))
          changes++
        }
        continue
      }
      const roots=b.rows.filter(r=>r[2]!==null&&r[1]!=='child')
      assert.deepEqual(roots.map(r=>r[2]).sort(),[0,1,2,3])
      valid++
      if(!peak||sum(b.rows)>sum(peak.rows))peak=b
    }
    const peakKiB=sum(peak.rows),maxMs=Math.max(...timings.map(t=>t.ms))
    assert.deepEqual({window,valid,errors,changes,peakAt:peak.after,peakKiB,maxMs},expected)
    assert.equal(result.完整间隔,valid)
    assert.equal(result.不完整间隔,errors+changes)
    assert.equal(result.统计.合计.工作集MiB.最大,peakKiB/1024)
    const parts=[null,0,1,2,3].map(lane=>sum(peak.rows.filter(r=>r[2]===lane))/1024)
    const raw=Math.max(...inside.map(f=>sum(f.rows)))/1024
    console.log(version,i+1,JSON.stringify({timings,window,valid,errors,changes,raw,parts,peak:peakKiB/1024,maxMs,
      comparable:result.可比较,withinBudget:result.可比较&&peakKiB<=1300*1024&&maxMs<=1000}))
  }
}
NODE
```
