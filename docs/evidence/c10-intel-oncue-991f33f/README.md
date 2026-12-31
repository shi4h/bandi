# C10 · Intel Mac 四路实窗复测 · 991f33f

2027-01-01。三轮均超过 1,300 MiB 和 1,000 ms。每轮均有采样缺口，完整可比 0/3。有效间隔的观察峰值已经超线，完整覆盖下的峰值未知。[第一轮](round-1.json) · [第二轮](round-2.json) · [第三轮](round-3.json)

每轮 4 个新任务、4 次原尝试、4 次管道投递、4 个正常结束的调用。逐路核对工作台队列、调用及任务终态，12 条回报均保留四项要素，工具步骤 0，项目仍为空。窗口退出后约 1.1 秒复查，登记的应用进程与四个客户端根均已退出。C10 实际使用 12 次，加 [C09](../c09-antigravity-871ead4/README.md) 共 16 次。

## 时钟与窗口

单位为 ms。A1、A2 是 Antigravity，C1、C2 是 Codex。启动列取同一服务单调时钟下启动减预留，窗口相对首个预留，起止取最晚实际写返回和最早合法终态。展示值四舍五入，预算取原值。

|轮|A1|A2|C1|C2|共同窗口|长度|预留写入至发布范围|最大时差|
|---|---:|---:|---:|---:|---|---:|---:|---:|
|1|15137.10|14581.41|134.58|141.00|10687.35–13918.34|3231.00|1.409–2.430|0.000152|
|2|7130.04|6801.02|122.47|118.35|3870.12–7976.26|4106.14|1.301–3.591|0.000095|
|3|7275.14|5901.49|135.44|146.41|3726.20–8620.48|4894.28|1.544–4.632|0.000141|

最大时差取每路单调启动耗时与系统毫秒映射差值的绝对值最大值。六路 A 都超过 1,000 ms，六路 C 都在线内。首轮两路 A 的首次合格事件均晚于共同窗口终点。最慢的 A1 从预留到管道就绪、初始化、建会话、写返回和首次合格事件五段约为 13、123、9054、1、5946 ms。客户端、网络和服务端各自耗时未知。

## 全树 RSS 与缺口

单位为 MiB。有效峰值取完整相邻间隔后帧全树同帧之和的最大值，单帧列取窗内所有观察帧的最大和。应用包括主进程、GPU、网络、渲染、本地服务及其余非客户端成员，各路包含已捕获的后代。三个有效峰值帧各有 11 个进程。

|轮|全程帧 / 窗内帧|完整 / 读错 / 成员变化|有效峰值|单帧|应用|A1|A2|C1|C2|
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
|1|211 / 32|26 / 2 / 3|1443.14|1443.85|673.77|302.03|303.89|80.68|82.77|
|2|132 / 41|34 / 4 / 2|1451.86|1455.23|673.94|307.35|304.35|83.03|83.19|
|3|234 / 49|42 / 0 / 6|1446.61|1452.63|666.63|307.03|306.21|83.16|83.58|

窗内 122 帧，119 个相邻间隔，102 个完整。首轮 1 帧 RSS 为零，影响 2 个间隔。第二轮 1 帧有 2 次枚举后消失，另 2 帧各有 1 个零 RSS，合计影响 4 个间隔。第三轮窗内读错 0。17 个缺口均有 Codex 后代进出，按读错优先归类为 6 个读错、11 个成员变化。另有第一、二轮窗外各 1 次枚举后消失。全程跳周期、异常周期、跨界帧、窗内根身份异常均为 0。间隔范围 91.606–108.120 ms。采样间生灭和漏峰未知，共享页可能重复计入。

同序对照 [899bd87](../t06-intel-oncue-899bd87/README.md)，有效峰值观察差为 −33.02、+2.68、+4.40 MiB，单调最慢启动差为 +919.39、+164.20、−3900.30 ms。旧版 49 个完整间隔、19 个缺口，新版窗口更长，两版各 0/3 完整可比。观察差受窗口、题面和真实服务波动影响。

## 采集条件

沿用 [QA-01 的接入约定](../../tickets/P4/QA-01.md#echo-复测接入)、One 会话隔离、Alma 跟进及 ADR 0010、0011 原尝试归属。[采样器](../../../scripts/workspace-mac.mjs) 复用原相邻帧契约，用 macOS libproc 获取全树。先运行采样测试 13/13，通过协议替身的可见实窗干跑，32 个完整间隔、0 缺口。三轮正式结果单独采集。

- 同机 macOS 26.7.5 x86_64，32 逻辑核，Node 26.15.1，Electron 45.8.2，Codex 0.180.0 和 Antigravity 1.6.7，默认模型。npm run build 后经 live-build 的 application 构建正式工作台，关闭验证入口和中转，1280 × 900 可见窗口。每轮全新独立库、四个空白非仓库目录。Playwright 只为目录选框提供合成目录，驱动主会话界面。只读、正常沙箱、快速直跑、新任务、点名需求分析，关闭引用、附件、自动阶段、记忆及 MCP。
- 旧档仅保留题型和要素。本次依此重建四条虚构短通知，每路要求单句改写并保留时间、颜色、数量、物品，三轮同题同序。与旧题逐字一致性未知。先发 A1、A2，两次管道写返回后发 C1、C2。每路一次。
- 仅在临时构建注册 onTiming 和原 stdin.write 返回后的观察点。reserved 在原尝试 running=1 写入行 RETURNING 取时，回调当场取 publishedAt。先算单调差，再用服务 performance.timeOrigin 映射事件和写返回。投递取原管道实际写返回。启动取同号 turn/start 应答或同会话首个有效 ACP 事件。按原任务、尝试、调用和管道直接子进程核对，出生时刻必须在 spawn 至 pipe 之间。观测开销计入。
- observeMac 在投递前登记本轮窗口，预热 1 秒，每 100 ms 递归采工作台、客户端及后代，继续追踪已见孤儿。四路结束后留 200 ms 后帧。各文件仅保留 sample 和 report，包含全程相对夹时、相对单调纳秒、错误数、匿名成员、错误类别和周期序号。成员按轮内序号、角色、所属路、RSS KiB、累计峰值 KiB、累计 CPU（100 ns）排列。offsets 顺序为预留、管道就绪、初始化、会话就绪、写返回、启动、终态。native 每路两项为写入至发布、写入至启动。

## 离线复算

在含本记录的仓库根目录运行，分析函数版本为 991f33f。逐轮核对全部报告、有效峰值和单帧峰值。退出 0 表示复算一致，预算见 withinBudget。

```sh
node --input-type=module <<'NODE'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {analyze} from './scripts/workspace-mac.mjs'
import {safeJson} from './scripts/win-report.mjs'
const read=name=>JSON.parse(readFileSync('docs/evidence/'+name+'.json','utf8'))
const prior=read('t06-intel-oncue-899bd87/899bd87')
const sum=rows=>rows.reduce((s,row)=>s+row[3],0)/1024
let pairs=0,valid=0,errors=0,changes=0
for(const i of [1,2,3]) {
  const data=read('c10-intel-oncue-991f33f/round-'+i)
  safeJson(data)
  const {sample,report}=data
  assert.equal(sample.native.length,4)
  assert.deepEqual(analyze(sample),report)
  const [start,end]=report.window
  const inside=sample.frames.filter(([a,b])=>a>=start&&b<=end)
  assert.equal(inside.length-1,report.valid+report.gaps.length)
  pairs+=inside.length-1
  valid+=report.valid
  errors+=report.errors
  changes+=report.changes
  const peak=inside.find(f=>f[1]===report.peakAt)[4]
  const parts=[null,0,1,2,3].map(l=>sum(peak.filter(row=>row[2]===l)))
  assert.equal(sum(peak),report.peakKiB/1024)
  assert.equal(Math.max(...inside.map(f=>sum(f[4]))),report.rawPeakKiB/1024)
  const old=analyze({...prior.rounds[i-1],cores:prior.cores,periodMs:prior.periodMs})
  const delta=[sum(peak)-old.peakKiB/1024,report.nativeMaxMs-old.nativeMaxMs]
  const drift=Math.max(...sample.native.map(([,ms],j)=>Math.abs(ms-report.startupMs[j])))
  console.log(i,JSON.stringify({native:sample.native,drift,parts,delta,report}))
}
console.log({pairs,valid,errors,changes})
NODE
```
