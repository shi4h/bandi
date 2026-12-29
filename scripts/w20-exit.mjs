import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {button} from './home-check.mjs'
import {openQueue} from './queue-reopen.mjs'
import {seedQueue} from './queue-setup.mjs'
import {cancel} from './recovery-exit.mjs'
import {begin,recover} from './recovery-queue.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const pending=new WeakMap()
const images=['暂停未决','重开核对占用','旧回执不调度','主动调度清单']

/** 仅允许当前新建的无 Git 隔离工作台。重开须使用同一物理库，任何计量文件出现都不能计为离线演练。 */
function identity({root,database,profile,git},output) {
  const parent=realpathSync.native(tmpdir())
  assert.ok(!git&&dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite')&&output===join(parent,'shots'))
  const ids=[root,profile,output,database].map((path,i)=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(info.ino>0n&&realpathSync.native(path)===path)
    assert.ok(i===3?info.isFile()&&info.nlink===1n:info.isDirectory())
    return [info.dev,info.ino,info.birthtimeNs].join('/')
  })
  assert.ok(!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
  return ids.join('|')
}

/** 只读核对同一任务、条目、回合和调用。服务丢失回执后仍应保留两个原预留，不能凭相同数量认领新启动。 */
async function ledger({app,profile,database},expected) {
  const result=await app.evaluate(({app},{profile,database})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)throw Error('INVALID_WINDOW')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try {
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233)throw Error('INVALID_STORE')
      const totals=['queue_items','queue_attempts','queue_calls','auth_actions','attempts']
        .map(table=>db.prepare('SELECT count(*) n FROM '+table).get().n)
      // 原主键和启动时刻只在驱动内存中对照，外部日志不返回任何运行身份或正文。
      const rows=db.prepare('SELECT q.taskId,q.id,a.id attempt,a.threadId,a.turnId,a.startedAt,q.state,a.state run,c.state call '+
        'FROM queue_items q LEFT JOIN queue_attempts a ON q.attemptId=a.id AND a.itemId=q.id '+
        'LEFT JOIN queue_calls c ON c.attemptId=a.id AND c.taskId=q.taskId ORDER BY q.ordinal').all()
      return {totals,rows}
    }finally{db.close()}
  },{profile,database})
  const n=expected.filter(state=>state!=='queued').length
  assert.deepEqual(result.totals,[3,n,n,0,0])
  return result.rows.map(({state,run,call,...key},i)=>{
    assert.equal(state,expected[i])
    if(state==='queued')assert.ok(!key.attempt&&!run&&!call)
    else{
      assert.ok(key.attempt&&key.threadId&&key.turnId&&key.startedAt&&run===state)
      assert.equal(call,['done','stopped'].includes(state)?'ended':'started')
    }
    return key
  })
}

/** 原恢复脚本负责核对状态、尝试、事件和溢出。只替换截图写入方式，遮住任务短号和背景，不影响页面操作。 */
async function board(page,trial) {
  const work=await openQueue(page,trial)
  await work.panel.getByText('仅模拟执行与回执，不调用外部引擎。',{exact:true}).waitFor()
  const renderer={
    evaluate:(...args)=>page.evaluate(...args),
    async screenshot({path,...options}){
      const label=images[trial.files.length]
      assert.ok(label&&path===join(trial.output,label+'-'+trial.width+'.png'))
      safeJson(await work.panel.innerText())
      const style='dialog[open]::backdrop{background:#e7e7e8!important} .queueCard small.flex span{'+
        'color:transparent!important;-webkit-text-fill-color:transparent!important;background:#d9dbe6!important}'
      writeFileSync(path,await page.screenshot({...options,style}),{flag:'wx'})
      checkImage(path,trial.width)
    }
  }
  return {...work,page:renderer}
}

/** 不改变真实退出调查，只在本轮窗口原生对话框选择取消。提示必须有分类和影响，不得携带草稿正文。 */
async function decline(ui,mode,marker) {
  const prompt=await cancel(ui,mode)
  assert.deepEqual([prompt.defaultId,prompt.cancelId,prompt.buttons],[0,0,['取消','仍然退出']])
  assert.match(prompt.message,/2 个任务回合未结束或待核实，0 项操作待处理或待核实/)
  assert.match(prompt.detail,/回合 · 已预留 0，运行中 1，停止中 1，待核实 0/)
  assert.match(prompt.detail,/队列 · 排队 1，暂停 0/)
  assert.ok(prompt.detail.includes('队列草稿 1')&&prompt.detail.includes('关闭后未保存的文字可能丢失'))
  assert.equal(prompt.detail.includes('项目草稿 1'),mode==='all')
  assert.ok(!JSON.stringify(prompt).includes(marker))
}

/** 关闭队列后持有一份未发送文字，再切到另一处新增未保存编辑。只取消退出和恢复原值，不让试验稿进入任何队列。 */
async function editing(ui,trial,panel) {
  const {page}=ui,marker=randomBytes(12).toString('hex')
  const queue='虚构未提交队列稿 '+marker,project='虚构未保存项目稿 '+marker
  await panel.getByLabel('普通问题',{exact:true}).fill(queue)
  await button(panel,'关闭执行队列').click()
  await panel.waitFor({state:'hidden'})
  await decline(ui,'single',marker)
  // 项目切换不改变原队列，也不把主会话编辑转为任务。在第二处新增未提交稿，要求退出调查同时发现两项。
  await resize(ui,1024)
  await button(page.locator('nav.side'),'A 商城').click()
  const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
  const field=lead.getByLabel('消息草稿',{exact:true})
  const saved=await field.inputValue()
  await field.fill(project)
  await lead.getByText('尚未保存',{exact:true}).waitFor()
  await decline(ui,'all',marker)
  assert.ok(await field.inputValue()===project)
  // 只清掉刚才写入本窗的试验文字。恢复原值后再离开，不能把取消成功当成保存成功。
  await field.fill(saved)
  await lead.getByText('已同步',{exact:true}).waitFor()
  await button(page.locator('nav.side'),'主会话').click()
  const second=await board(page,trial)
  const draft=second.panel.getByLabel('普通问题',{exact:true})
  assert.ok(await draft.inputValue()===queue)
  await draft.fill('')
  await button(second.panel,'关闭执行队列').click()
  await second.panel.waitFor({state:'hidden'})
}

/** T12 仅用 qsim 本机模拟回执角色，执行两份在途任务和一份等待任务。正常退出与重新认领由上级控制器统一负责。 */
export async function run({ui,output}) {
  const {page,errors}=ui,id=identity(ui,output)
  assert.ok(!pending.has(ui.app)&&!readdirSync(output).length)
  await resize(ui,1440)
  const trial={width:1440,files:[],stages:[],errors,output,tasks:await seedQueue(page)}
  const initial=await board(page,trial)
  await begin(initial)
  const states=['stopping','running','queued']
  const original=await ledger(ui,states)
  assert.ok(original.every((row,i)=>row.taskId===trial.tasks[i].taskId&&row.id===trial.ids[i]))
  await editing(ui,trial,initial.panel)
  // 前后必须仍是两次原启动和零操作。取消退出不能替用户核停、确认完成或调度个人清单。
  assert.ok(isDeepStrictEqual(await ledger(ui,states),original)&&identity(ui,output)===id)
  assert.deepEqual(errors,[])
  pending.set(ui.app,{id,trial,original})
  return {来源:'本机模拟队列与主窗真实退出流程',外部请求:0,模拟启动:2,未决停止:1,仍在运行:1,排队:1,
    关面板原稿保留:true,标题栏取消:1,系统退出取消:1,未保存类别:['队列草稿','项目草稿'],提示无正文:true,
    关闭后新增启动:0,截图:trial.files.slice()}
}

/** 重新打开原物理库，旧回合必须待核实。仅模拟原停止与完成回执，直到本人另点调度才允许第三项获得启动。 */
export async function afterReopen({ui,app}) {
  const state=pending.get(ui.app)
  pending.delete(ui.app)
  assert.ok(state&&app!==ui.app&&app.process()!==ui.child)
  confirmTrialExit(ui.child)
  const {id,trial,original}=state
  assert.ok(identity(ui,trial.output)===id)
  const page=await app.firstWindow(),watch=watchMainWindow({app,page}),errors=[]
  try{
    page.on('pageerror',error=>errors.push(error.name))
    page.setDefaultTimeout(12000)
    trial.errors=errors
    trial.width=1280
    const current={...ui,page,app,errors}
    await resize(current,trial.width)
    await button(page.locator('nav.side'),'主会话').click()
    const first=await board(page,trial)
    assert.ok(isDeepStrictEqual(await ledger(current,['unknown','unknown','queued']),original))
    await recover(first)
    // 两个原尝试和第三项独立回合分开比对，防止迟到回执引发重放、误放行或替换第一轮工作。
    const ended=await ledger(current,['stopped','done','done'])
    assert.ok(isDeepStrictEqual(ended.slice(0,2),original.slice(0,2)))
    assert.ok(ended[2].taskId===original[2].taskId&&ended[2].id===original[2].id&&identity(ui,trial.output)===id)
    assert.deepEqual(errors,[])
    return {原库重开:true,原尝试待核实:2,模拟迟到回执:2,迟到回执新增启动:0,主动调度新增启动:1,
      最终占用:0,外部请求:0,新增窗口:watch.check(),宽度:[1440,1024,1280],截图:trial.files.slice(1)}
  }finally{watch.end()}
}
