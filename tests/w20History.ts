import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {basename,join,resolve,sep} from 'node:path'
import {mock} from 'node:test'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {Channel} from '../desktop/channel'
import {beginHistory,claimHistory,historyPage,recordEvent} from '../desktop/history'
import type {PreparedInput} from '../desktop/input'
import {OrganizationService} from '../desktop/organization'
import {initializeReview} from '../desktop/reviewRecords'
import {Records} from '../desktop/records'

type Layout={root:string;sample:string;profile:string;paths:{external:string;histories:string[]}}
type Observation={calls:readonly {arguments:readonly unknown[]}[];resetCalls:()=>void}
// 目录组同样用交付库，须建齐审批与回执表，否则组织首开就会因缺表中止，不能代表真实入口。
const extension={initialize:initializeReview,delivery:true as const}

/** 仅在离线子进程中临时接管公开文件入口，原调用照常执行。不要把 Node 层记录解读为客户端或系统审计。 */
function observe() {
  const probes:Observation[]=[]
  const common=['readdir','opendir','open','readFile','writeFile','appendFile','access','stat','lstat',
    'rename','unlink','mkdir','rm','rmdir','copyFile','truncate'] as const
  for(const name of common){
    // 同步、回调和 Promise 分开计数，以免同步方法无访问就误判异步请求也未发出。
    probes.push(mock.method(fs,name).mock,mock.method(fs,`${name}Sync` as const).mock,
      mock.method(fs.promises,name).mock)
  }
  for(const name of ['existsSync','createReadStream','createWriteStream','watch'] as const)
    probes.push(mock.method(fs,name).mock)
  syncBuiltinESMExports()
  /** 支持本机常用路径形态。两个路径的操作同时检查源和目标，数字句柄只由最初的打开事件归属。 */
  function seen(path:string,exact=false) {
    const root=resolve(path).toLowerCase()
    return probes.reduce((n,probe)=>n+probe.calls.filter(row=>row.arguments.slice(0,2).some(arg=>{
      const value=arg instanceof URL?fileURLToPath(arg):Buffer.isBuffer(arg)?String(arg):arg
      if(typeof value!=='string')return false
      const target=resolve(value).toLowerCase()
      return target===root||!exact&&target.startsWith(root+sep)
    })).length,0)
  }
  return {seen,reset:()=>probes.forEach(probe=>probe.resetCalls())}
}

/** 只在新造的试验文件上验证三类入口的枚举、读取和写入，每次须有新增观察。采样前全部清零。 */
async function controls(dir:string,monitor:ReturnType<typeof observe>) {
  const file=join(dir,'阳性-'+randomUUID()+'.txt'),text='本次虚构阳性'
  const checks=[
    ()=>fs.writeFileSync(file,text,{flag:'wx'}),()=>fs.readdirSync(dir),()=>fs.readFileSync(file),
    ()=>promisify(fs.writeFile)(file,text),()=>promisify(fs.readdir)(dir),()=>promisify(fs.readFile)(file),
    ()=>fs.promises.writeFile(file,text),()=>fs.promises.readdir(dir),()=>fs.promises.readFile(file),
    ()=>fs.opendirSync(dir).closeSync(),()=>fs.closeSync(fs.openSync(file,'r'))
  ]
  for(const run of checks){
    const start=monitor.seen(dir)
    await run()
    assert.ok(monitor.seen(dir)>start)
  }
  fs.unlinkSync(file)
  monitor.reset()
  return checks.length
}

/** 通过组织服务创建空项目，再手选本批现有目录。文件索引应有实际枚举，不能用完全未执行作为外部零枚举证明。 */
function projects(db:Records['db'],sample:string) {
  const service=new OrganizationService(db)
  let view=service.handle({op:'open',requestId:randomUUID()}).view!
  const personal=view.scope.id
  /** 每个意图取新修订和请求号。目录路径只由模拟的本机选框提供，不给页面注入目录绑定或检索结果。 */
  function send(op:string,fields:object={},paths:string[]=[]) {
    const action={scopeId:view.scope.id,revision:view.scope.revision,requestId:randomUUID(),op,...fields}
    const result=service.handle(action,paths)
    assert.equal(result.error,undefined)
    if(result.view)view=result.view
    return result
  }
  const defaults={engine:'Codex',botId:'research',skills:['项目跟进']}
  send('project',{...defaults,name:'虚构零目录',selection:[]})
  assert.equal(view.resources.length,0)
  send('select',{targetId:personal})
  // 选择本批既有项目，排除未勾选的小程序和复核树，不能自动搜寻邻近历史。
  const candidates=send('pick',{},[sample]).candidates!.filter(row=>['前端','服务'].includes(row.name))
  assert.equal(candidates.length,2)
  const preview=send('preview',{ids:candidates.map(row=>row.id)}).preview!
  send('project',{...defaults,name:'虚构二目录',selection:preview.map(row=>({id:row.id,alias:row.name}))})
  assert.deepEqual(view.resources.map(row=>row.name).sort(),['前端','服务'].sort())
  assert.ok(view.resources.every(row=>row.available))
  return view.scope.id
}

/** 在本产品原归属内登记一笔合成受理和首段，模拟断开。只验证本地凭据和投影，不启动提供方。 */
function start(records:Records) {
  const {scopeId,chatId,botId,permission,skill,skillRevision,revision}=records.locate()
  const owner={scopeId,chatId,requestId:randomUUID(),attemptId:randomUUID()}
  const input:PreparedInput={scopeId,chatId,botId,permission,skill,skillRevision,revision,question:'虚构本产品问题',
    engine:'Codex',sources:[]}
  const {db}=records
  db.exec('BEGIN')
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(db,owner,input,{profileRef:'合成',policyRevision:'1',clientVersion:'合成',model:'合成'})
  db.exec('COMMIT')
  // 领取次数是本地测试状态，不计入真实调用。重开同库后即使拿到同一对象也不能领取第二次。
  assert.ok(claimHistory(records,owner,input))
  const event={...owner,kind:'delta' as const,text:'仅本产品原片段',seq:1}
  assert.ok(recordEvent(records,event))
  return {owner,input,event}
}

/** 真正关闭连接后重开同一新库。未决只读作待核实，四类错归属都不得向当前尝试追加片段。 */
function reopen(profile:string,started:ReturnType<typeof start>,project:string) {
  const records=new Records(profile,extension),channel=new Channel(records)
  const {owner,input,event}=started
  try {
    const {scopeId,chatId}=owner
    // 窗口订阅必须带原聊天的实际修订，缺修订时只会返回无效请求，不能当作一次重开成功。
    const revision=records.locate(owner).revision
    const reply=channel.handle({op:'view.subscribe',viewId:randomUUID(),requestId:randomUUID(),scopeId,chatId,revision})
    assert.ok(reply.snapshot&&reply.snapshot.pending===1)
    const other=records.locate().chats[1].chatId
    const negatives=[{scopeId:project},{chatId:other},{requestId:randomUUID()},{attemptId:randomUUID()}]
    // 只有本产品持有的原编号可见，不得用同名项目、聊天、请求或尝试拼接一条新的恢复记录。
    for(const change of negatives)assert.throws(()=>recordEvent(records,{...event,seq:2,...change}),/SCOPE_DENIED/)
    assert.equal(historyPage(records.db,{scopeId,chatId:other}).items.length,0)
    assert.equal(claimHistory(records,owner,input),false)
    const items=historyPage(records.db,owner).items
    assert.equal(items.length,1)
    const [row]=items
    assert.ok(row.attemptId===owner.attemptId&&row.requestId===owner.requestId&&row.state==='unknown'&&
      row.text===event.text&&row.seq===1&&row.question===input.question)
    const calls=records.db.prepare('SELECT count(*) n,sum(calls) calls FROM attempts').get()
    assert.ok(calls?.n===1&&calls.calls===1)
    return negatives.length
  }finally{channel.close();records.db.close()}
}

/** 由隔离脚本交付本轮新根。窗口替身只用于核验实窗脚本自身，业务服务和两次建连均调用产品原逻辑。 */
export async function audit(ui:Layout,prepare:()=>Promise<()=>Promise<{原件一致:number}>>) {
  const {root,profile,sample,paths}=ui
  assert.ok(root===process.env.HOME&&root===process.env.USERPROFILE&&process.env.PATH===root)
  assert.ok(/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&fs.realpathSync.native(root)===root)
  // 既有 files 夹具把历史放在统一邻接目录。另加仅本次私有 HOME 下的模拟入口，以免漏过按固定路径的访问。
  const simulated=['Mira','Orca','.codex'].map(name=>{
    const dir=join(root,name)
    fs.mkdirSync(dir)
    fs.writeFileSync(join(dir,'history.jsonl'),JSON.stringify({thread:randomUUID(),note:'虚构历史'}),{flag:'wx'})
    return dir
  })
  const monitor=observe(),folder=paths.external
  /** 检查三种模拟来源和整个档案目录。任何针对 HOME 根自身的操作也单列，避免先枚举名称却不打开的漏报。 */
  function untouched(){
    assert.equal(monitor.seen(root,true),0)
    for(const path of [...simulated,folder])assert.equal(monitor.seen(path),0)
  }
  try {
    const positive=await controls(folder,monitor)
    const records=new Records(profile,extension)
    let started:ReturnType<typeof start>,project:string
    try {
      untouched()
      const check=await prepare()
      monitor.reset()
      project=projects(records.db,sample)
      // 证明真实选择路径被观测到，同时兄弟历史目录未被观察到访问；夹具前后比对本身要排除在业务计数外。
      assert.ok(monitor.seen(sample)>0)
      untouched()
      const result=await check()
      assert.equal(result.原件一致,6)
      await assert.rejects(check)
      monitor.reset()
      started=start(records)
    }finally{records.db.close()}
    const denied=reopen(profile,started,project)
    untouched()
    return {来源:'本地应用层与窗口替身',阳性:positive,手选目录:2,外部历史访问:0,错归属阻断:denied,
      同库原记录:'待核实',重领:false,外部请求:0,原生能力:null}
  }finally{mock.restoreAll();syncBuiltinESMExports()}
}
