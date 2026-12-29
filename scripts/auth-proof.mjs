import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

export const prior='姓名,电话,房间\n用户备注,保持,原样\n',after='姓名,房间,电话\n用户备注,保持,原样\n'
const marker='本次操作次数.txt',release='允许保存回执'

// 观察点仅插在本次独立服务的固定执行位置。每行只记一个固定词，不收集文件内容、参数、目录或通信号。
const trace=`import {appendFileSync as mark,existsSync as released} from 'node:fs'
import {join as proofPath} from 'node:path'
function observe(label:string) {mark(proofPath(process.argv[2],'本次操作次数.txt'),label+'\\n')}
`

/** 仅修改本轮恢复包的指定观察点，找不到唯一位置立即停止构建。原审批演练仍使用原有命令和计数。 */
function interruptedSource(name,source,mode) {
  /** 仅在目标语句后插入记录与中断，不尝试按行号匹配变动后的其他操作。 */
  function after(text,point,addition) {
    assert.equal(text.split(point).length,2)
    return text.replace(point,point+'\n'+addition)
  }
  if (mode==='批准后中断'&&name==='authService.ts') {
    // 决定事务已提交，此时没有进入执行调度。先前的写入仍要正常完成，只截断指定测试命令。
    return after(source,'if (cmd.allow) {',`
      if (current.spec.kind==='command') {observe('批准未领取');process.exit(71)}`)
  }
  if (mode!=='启动后中断'||name!=='authLocalCommand.ts') return source
  // 本轮已有的启动探针来自同一个 child 的 spawn 回调。不给它首行，也不把启动关联写入结果。
  // 先关闭唯一子进程的标准输入，让原有五秒超时保护仍然生效。等 close 才退出服务，不能留下孤儿进程。
  const withheld=after(source,"observe('启动')",`
      // 启动关联未写入前中止原输入，只允许该检查器走现有的空输入退出路径。
      return child.stdin.end()`)
  return after(withheld,"child.once('close',(code,signal)=>{",`
      if (code===1&&!signal&&!broken&&output===failure+'\\n'&&child.stdin.bytesWritten===0) {
        observe('空输入退出')
      }
      process.exit(73)`)
}

/** 仅在演练进程插入真实写入和子进程计数。原“中断”在固定命令正常退出后、保存回执前；恢复包还可提前中断。 */
export function witness(mode='记录') {
  assert.ok(['记录','中断','暂停','批准后中断','启动后中断'].includes(mode))
  const end=mode==='中断'?'process.exit(72)':mode==='暂停'?
    "while (!released(proofPath(process.argv[2],'允许保存回执'))) await new Promise(resolve=>setTimeout(resolve,50))":''
  const hooks={
    'authLocal.ts':['if (writeSync(fd,part,0,part.length,offset)!==part.length) changed()',"\n    observe('写入')"],
    'authLocalCommand.ts':["child.once('spawn',()=>{","\n      observe('启动')"],
    'authService.ts':['const result=await pending',
      "\n      if (row.spec.kind==='command'&&result.started&&result.status==='succeeded'&&result.exitCode===0) {observe('正常退出');"+end+"}"]
  }
  /** 仅向独立服务构建注册观察位置，不改变页面、预载、其他演练包或本机配置。 */
  function setup(build) {
    const checked=new Set()
    build.onLoad({filter:/[\\/]desktop[\\/]auth(?:Service|Local|LocalCommand)\.ts$/},({path})=>{
      const name=path.split(/[\\/]/).at(-1)
      const [point,addition]=hooks[name],code=readFileSync(path,'utf8')
      // 编译位置变化时先失败，不能用没有探针的普通包伪造零调用记录。
      assert.equal(code.split(point).length,2)
      checked.add(name)
      const source=code.replace(point,point+addition)
      return {contents:trace+interruptedSource(name,source,mode),loader:'ts'}
    })
    build.onEnd(()=>{assert.equal(checked.size,3)})
  }
  return {name:'本次操作观察',setup}
}

/** 恢复包核对本轮实际事件次序。未见退出事件不能宣称检查器已结束，只有白名单标签能写入恢复证据。 */
export function commandTrace({profile}) {
  const labels=readFileSync(join(profile,marker),'utf8').trim().split('\n')
  if (!labels.every(label=>['写入','批准未领取','启动','空输入退出','正常退出'].includes(label)))
    throw Error('命令观察记录异常')
  return labels
}

/** 只读取本包实际观察记录，命令计数以进程启动回调为准，不能由批准份数和测试预期推算。 */
export function calls({profile}) {
  const file=join(profile,marker)
  const labels=existsSync(file)?readFileSync(file,'utf8').trim().split('\n'):[]
  assert.ok(labels.every(label=>['写入','启动','正常退出'].includes(label)))
  const count=type=>labels.filter(item=>item===type).length
  return {写入:count('写入'),命令启动:count('启动'),命令正常退出:count('正常退出')}
}

/** 等到独立探针实际观察到程序结束。校验前不会放行回执，最长等待与交互超时一致。 */
export async function completed(ui) {
  for (let i=0;i<160;i++) {
    if (calls(ui).命令正常退出===1) return
    await delay(50)
  }
  throw Error('未收到本次固定命令的结束证据')
}

/** 仅解除测试包的回执停顿，无权创建新许可或发起实际工作。 */
export function resume({profile}) {writeFileSync(join(profile,release),'继续',{flag:'wx'})}

/** 默认只读独立审批库。仅明确指定 delivery 且夹具确属 W17 时，按独立交付库的路径、版本和来源取证。 */
export async function facts({app,profile,database,projectDelivery},delivery=false) {
  assert.ok(typeof delivery==='boolean'&&delivery===(projectDelivery===true))
  return app.evaluate(({app},{profile,database,delivery})=>{
    const {join}=process.getBuiltinModule('node:path')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const file=delivery?'bandi-p3-review.sqlite':'bandi-p3-auth.sqlite'
    if (app.getPath('userData')!==profile||database!==join(profile,file)) throw Error('试验库不符')
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      // W16 同名交付库没有项目专用来源，不能借换文件名取得这次写入和命令的通过记录。
      if (db.prepare('PRAGMA application_id').get()?.application_id!==(delivery?0x42445233:0x42445033)) throw Error('库标识不符')
      const scalar=sql=>db.prepare(sql).get().n
      if (delivery&&(db.prepare('PRAGMA user_version').get().user_version!==1||
          scalar('SELECT count(*) n FROM review_tasks')!==1||
          scalar("SELECT count(*) n FROM review_tasks WHERE kind='export' AND json_extract(binding,'$.origin')='project'")!==1))
        throw Error('需要本轮独立双仓交付库')
      // 只把必要状态和相等关系留在档案。执行结果逐一对应原编号，不能把拒绝、批准和收到结果合并计数。
      const rows=db.prepare(`SELECT json_extract(a.spec,'$.kind') kind,a.state,a.createdAt,a.decidedAt,a.expiresAt,a.consumedAt,
        a.finishedAt,r.id IS NOT NULL receipt,json_extract(r.result,'$.exitCode') exitCode,
        json_extract(r.result,'$.output') output,json_extract(r.result,'$.startedAt') startedAt,
        CASE WHEN a.originalId IS NULL OR r.id IS NULL THEN NULL ELSE r.originalReceipt=base.id AND
          json_extract(a.spec,'$.version')=json_extract(base.result,'$.version') END linked
        FROM auth_actions a LEFT JOIN auth_results r ON r.action=a.id
        LEFT JOIN auth_results base ON base.action=a.originalId ORDER BY a.seq`).all()
      const names={write:'写入',undo:'撤销',command:'测试'}
      const states={pending:'待授权',approved:'已授权',running:'已领取',denied:'已拒绝',succeeded:'成功',
        failed:'失败',expired:'已失效',unknown:'待核实'}
      return {动作:rows.map(row=>({类型:names[row.kind],状态:states[row.state],申请:row.createdAt,有效至:row.expiresAt,
        决定:row.decidedAt,领取:row.consumedAt,启动:row.startedAt,结束:row.finishedAt,有回执:!!row.receipt,
        原写入回执及后态相符:row.linked===null?null:!!row.linked,退出码:row.exitCode,结果:row.output})),
        允许:scalar("SELECT count(*) n FROM auth_decisions WHERE choice='allow'"),
        拒绝:scalar("SELECT count(*) n FROM auth_decisions WHERE choice='deny'"),
        已领取:scalar('SELECT count(*) n FROM auth_actions WHERE consumedAt IS NOT NULL'),
        回执:scalar('SELECT count(*) n FROM auth_results'),
        // W17 的队列计量来自专用步骤，不能用模拟事件替代或把计量直接解释成模型调用。
        ...(delivery?{计量数:scalar('SELECT count(*) n FROM queue_calls'),
          模拟事件:scalar("SELECT count(*) n FROM queue_events WHERE label LIKE '模拟%'")}:
          {模拟调用:scalar('SELECT count(*) n FROM queue_calls')}),
        已完成步骤:scalar("SELECT count(*) n FROM org_work WHERE state='done'"),
        下游未启动:scalar("SELECT count(*) n FROM queue_items WHERE attemptId IS NULL AND state IN ('queued','paused')")}
    } finally {db.close()}
  },{profile,database,delivery})
}

/** 专用工作台在交还人工决定之前查账，开发步骤仍未结算。调用方不能自行指定其他完成数。 */
export async function snapshot(ui,expected,writes,checks,delivery=false) {
  return operationSnapshot({ui,expected,writes,checks,delivery,completed:0})
}

/** 普通工作区由服务直接结算。只在写、测都完成且原服务确认后核该一步，下游仍未启动。 */
export async function settledSnapshot(ui) {
  assert.ok(ui.project&&ui.projectDelivery===true)
  await ui.project.confirmed()
  return operationSnapshot({ui,expected:after,writes:1,checks:1,delivery:true,completed:1})
}

/** 对照两份原件、宿主计数和原库回执。原来把服务已结算的实窗强按未结算读取会误报，两个时点分别严格核对。 */
async function operationSnapshot({ui,expected,writes,checks,delivery,completed}) {
  const actual=readFileSync(ui.paths.template,'utf8')
  assert.equal(actual,expected)
  assert.equal(readFileSync(ui.paths.agreement,'utf8'),'姓名,房间,电话\n')
  const counted=calls(ui),ledger=await facts(ui,delivery)
  assert.deepEqual(counted,{写入:writes,命令启动:checks,命令正常退出:checks})
  assert.equal(ledger.已完成步骤,completed)
  if (delivery) assert.deepEqual([ledger.计量数,ledger.模拟事件],[1,0])
  else assert.equal(ledger.模拟调用,1)
  assert.equal(ledger.下游未启动,1)
  // 以服务账本和独立探针相互核对。待核实案例只有领取事实，不得有伪造的成功回执。
  for (const row of ledger.动作) {
    if (row.领取) assert.ok(row.申请<=row.决定&&row.决定<=row.领取&&row.领取<row.有效至)
    if (row.状态==='成功') assert.ok(row.有回执&&row.启动&&row.启动<=row.结束)
    if (row.有回执&&row.类型!=='写入') assert.equal(row.原写入回执及后态相符,true)
  }
  return {前端首行:actual.split('\n')[0],用户原备注保留:actual.includes('用户备注,保持,原样\n'),后端约定未变:true,...counted,...ledger}
}
