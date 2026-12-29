import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {dirname} from 'node:path'

const script=fileURLToPath(new URL('./workspace-metrics-windows.py',import.meta.url))
const step=100
const essential=['Browser','GPU','Tab','service','network']

/** 只接受应用自身登记的主进程和服务。桌面自动化有独立启动器时校验父项，不按程序路径查系统进程。 */
async function members(app) {
  const entries=await app.evaluate(({app})=>app.getAppMetrics().map(({pid,type,name,serviceName})=>[
    pid,name==='班底本地服务'?'service':serviceName==='network.mojom.NetworkService'?'network':
      ['Browser','GPU','Tab'].includes(type)?type:'utility'
  ]))
  const driver=app.process().pid
  if(!entries.some(([number,role])=>number===driver&&role==='Browser'))entries.push([driver,'launcher'])
  assert.ok(essential.every(role=>entries.some(([,kind])=>kind===role)))
  return entries
}

/** 本机匿名管道只提供“取一帧”和“退出复核”。固定脚本不继承用户代理、凭据、个性化 Python 配置或命令行。 */
function observe(entries) {
  const child=spawn('python.exe',['-I','-S','-B','-u','-X','utf8',script],{
    cwd:dirname(script),windowsHide:true,stdio:['pipe','pipe','ignore'],
    env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}})
  const lines=createInterface({input:child.stdout})
  let pending,ended=false
  // 测量者意外退出后不能让控制器继续算零或等待无期限的下一帧。
  const stop=()=>{ended=true;pending?.(null)}
  for(const stream of [child,child.stdin,child.stdout])stream.on('error',stop)
  child.once('close',stop)
  lines.on('line',line=>{
    try {pending?.(JSON.parse(line))}
    catch {stop()}
  })
  child.stdin.write(JSON.stringify(entries)+'\n')
  /** 请求与答复严格一一对应。拒绝跨过缺失帧继续借用上次读数。 */
  function read(command) {
    assert.ok(!pending&&!ended)
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(stop,5000)
      pending=row=>{
        pending=undefined
        clearTimeout(timer)
        if(!row?.rows||!Number.isSafeInteger(row.cores)||row.cores<1)reject(Error('WORKSPACE_COUNTERS'))
        else resolve(row)
      }
      child.stdin.write(command+'\n')
    })
  }
  /** 父程序若在测量失败后退出，匿名管道随即关闭，采集器也应自动退出，不占住主控进程。 */
  function background(on) {
    for(const stream of [child,child.stdin,child.stdout])stream[on?'unref':'ref']()
  }
  /** 只关闭本观察管道。任何业务进程残留都保留事实给调用方处理。 */
  function finish() {
    lines.close()
    child.stdin.end()
    background(true)
  }
  return {read,background,finish}
}

/** 为本次进程树建立一秒预热基线。实际测量按单调时钟约 100 ms 取样，不在错过时点后补造或连发。 */
export async function observeWorkspace(app,clock,interval=step) {
  // 长时间空载巡检按秒采样以降低观测开销，负载与预算测量始终使用原 100 ms 周期。
  assert.ok([step,1000].includes(interval))
  const probe=observe(await members(app))
  const frames=[]
  let done=false,failure=false
  /** 控制器首尾夹住每次真实系统调用。只取两端均落在共同窗口内的完整差值，不假设时钟完全同步。 */
  async function frame() {
    const before=clock()
    const row=await probe.read('take')
    frames.push({before,after:clock(),...row})
  }
  try{
    await probe.read('take')
    await delay(1000)
    await frame()
  }catch(error){probe.finish();throw error}
  /** 单路应用或四路客户端都取同一套全树快照。客户端运行期间不通过主窗额外轮询 SQLite 或渲染器。 */
  async function tick() {
    let at=performance.now()+interval
    while(!done){
      await delay(Math.max(0,at-performance.now()))
      if(done)return
      await frame()
      at+=interval
      if(at<=performance.now())at=performance.now()+interval
    }
  }
  const collect=tick().catch(()=>{failure=true})
  /** 空载保留 W19 的 3600 ms 观测期。停止后留着本轮原句柄供应用关闭后复核。 */
  async function stop(empty) {
    assert.ok(!done)
    if(empty&&!failure)await delay(Math.max(0,frames[0].after+3600-clock()))
    done=true
    await collect
    probe.background(true)
    return {frames,failure}
  }
  /** 只回传首次和短暂收尾后的角色数量。进程号可能复用，任何阶段都不依据旧编号重新寻找或终止。 */
  async function closed() {
    assert.ok(done)
    probe.background(false)
    const at=performance.now()
    try {
      const initial=await probe.read('left')
      await delay(1000)
      const last=await probe.read('left')
      return {关窗后:countRoles(initial.rows),复查毫秒:performance.now()-at,复查时:countRoles(last.rows),
        残留数:last.rows.length,观测进程:last.observed,计数失败:last.totalErrors,
        复查可用:initial.errors===0&&last.errors===0,范围:'本次原进程与捕获的后代，采样间隙内生灭的程序可能未被记录'}
    }finally{probe.finish()}
  }
  return {stop,closed}
}

/** 只允许来自计数器的固定角色，第三方客户端的具体命令、工作目录、任务号不进入归档。 */
function countRoles(rows) {
  return Object.fromEntries([...new Set(rows)].sort().map(role=>[role,rows.filter(item=>item===role).length]))
}

/** 每一进程均需有前后同源计数。基线缺失、异常倒退、进程成员变化均须保留为缺口。 */
function pair(older,current) {
  const delta=(current.timeNs-older.timeNs)/1e6
  const prior=new Map(older.rows.map(row=>[row[0],row]))
  if(!(delta>0)||older.errors||current.errors||older.cores!==current.cores||prior.size!==current.rows.length)return
  const records=[]
  for(const [index,role,branch,memory,peak,total] of current.rows){
    const last=prior.get(index)
    if(!last||last[1]!==role||last[2]!==branch||!(memory>0&&memory<=peak&&peak>=last[4]&&total>=last[5]))return
    // 内核累计时间单位为 100 ns。工作集合计会重复算共享页，CPU 分母为间隔与本机全部逻辑核数。
    const cpu=(total-last[5])/10000/delta/current.cores*100
    if(!Number.isFinite(cpu)||cpu>100)return
    if(role!=='launcher')records.push({role,branch,memory:memory/1024,cpu})
    prior.delete(index)
  }
  if(prior.size||!essential.every(role=>records.some(row=>row.role===role)))return
  return {records,delta}
}

/** 共同区间按原生回合已投递到收到明确结束截取。完整帧逐角色加总，再取峰值，避免相加不同时间的各自峰值。 */
export function resourceWindow({frames,failure},period,count) {
  const sums={},lengths=[]
  let gaps=0,wrong=0
  for(let i=1;i<frames.length;i++){
    const older=frames[i-1],current=frames[i]
    if(!period||older.before<period[0]||current.after>period[1])continue
    const sample=pair(older,current)
    if(!sample){gaps++;continue}
    const {records,delta}=sample
    // 同时在途的直接客户端进程须与任务数相符。没有直接根的后代不能代表另一份新回合。
    const roots=records.filter(row=>row.branch!==null&&row.role!=='child')
    if(roots.length!==count||records.some(row=>row.branch!==null&&!roots.some(root=>root.branch===row.branch))){
      wrong++
      continue
    }
    lengths.push(delta)
    const groups={应用:records.filter(row=>row.branch===null),合计:records}
    if(count)groups.客户端=records.filter(row=>row.branch!==null)
    for(const role of new Set(records.map(row=>row.role)))groups[role]=records.filter(row=>row.role===role)
    // 按匿名子树编号另列，编号只是进程观察次序，不能据此将 CPU 错归到某个业务任务。
    for(const root of roots)groups['子树'+root.branch]=records.filter(row=>row.branch===root.branch)
    for(const [name,group] of Object.entries(groups)){
      sums[name]??={work:[],cpu:[]}
      sums[name].work.push(group.reduce((v,row)=>v+row.memory,0))
      sums[name].cpu.push(group.reduce((v,row)=>v+row.cpu,0))
    }
  }
  const stats=Object.fromEntries(Object.entries(sums).map(([key,{work,cpu}])=>[key,{
    工作集MiB:range(work),CPU百分比:range(cpu)}]))
  return {完整间隔:lengths.length,不完整间隔:gaps,客户端根数不符:wrong,采集异常:failure,
    可比较:!!lengths.length&&!failure&&!gaps&&!wrong,间隔毫秒:lengths.length?range(lengths):null,统计:stats}
}

/** 以全部原始值求中位与最大值，不按百位舍入后判断贴线结果。 */
function range(values) {
  const sorted=[...values].sort((a,b)=>a-b),n=sorted.length
  return {样本:n,最小:sorted[0],中位:(sorted[(n-1)>>1]+sorted[n>>1])/2,最大:sorted[n-1]}
}
