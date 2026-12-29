import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdirSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {after,prior,snapshot} from './auth-proof.mjs'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {checkProjectFiles} from './project-window.mjs'
import {begin,capture,permit,receive} from './w20-block.mjs'
import {pending,drift} from './w20-delivery-approval.mjs'
import {retained} from './w20-delivery-recovery.mjs'
import {identity} from './w20-project-originals.mjs'
import {safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const edit='后续,使用者,编辑\n'
const images=['待批写入','重提写入','反向失效'].map(label=>'实提议-'+label+'-1280.png')

/** 只有本次实装、单题用途和明示运行时全部吻合才建独占目录。返回每次取证前后用于核对物理原位的守卫。 */
function prepare(mode,runtime){
  assert.ok(mode==='w20-changes'&&process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(typeof runtime==='string'&&runtime===process.env.BANDI_CODEX_RUNTIME)
  const config=JSON.parse(runtime),keys=['home','python','cli','node','repo','binary','scratch']
  assert.ok(Object.keys(config).length===keys.length&&keys.every(key=>typeof config[key]==='string'&&config[key]&&config[key]!=='offline'))
  // 仅接受控制器分配的当批临时根，不能向重开的工作区或旧截图目录补证。
  const root=tmpdir(),folder=join(root,'shots')
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root)))
  const original=identity(root)
  mkdirSync(folder)
  const initial=identity(folder)
  return {folder,check:()=>assert.ok(isDeepStrictEqual(identity(root),original)&&isDeepStrictEqual(identity(folder),initial))}
}

/** 只在本人可见的新申请上复查相同补丁与更新过的整件指纹。保留新版本提示，截图前收起完整摘要。 */
async function renewed(work,p,{before,expected}){
  assert.ok(before===prior+edit&&expected===after+edit)
  const fields=await p.evidence.locator('.actionField bdi').allTextContents()
  assert.ok(fields[0]===dirname(work.ui.paths.template)&&fields[1]==='导出模板.csv')
  const versions=p.evidence.locator('.actionVersions')
  await versions.locator('summary').click()
  // 只有备注改变时首行补丁不变，前后两份完整字节摘要都应属于新基线。
  const digest=value=>createHash('sha256').update(value).digest('hex')
  const values=await versions.locator('dd').allTextContents()
  assert.ok(values.length===3&&values[1]===digest(before)&&values[2]===digest(expected))
  await versions.locator('summary').click()
  assert.equal(await p.evidence.locator('.actionPatch pre').textContent(),'@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话')
  // 新申请仍然不能代表已获准。脚本只在本轮审批页面拍下未决定状态，再交还原单次操作流程。
  const data=await snapshot(work.ui,before,0,0,true)
  assert.deepEqual(data.动作.map(row=>[row.类型,row.状态]),[['写入','已失效'],['写入','待授权']])
  assert.deepEqual([data.允许,data.拒绝,data.已领取,data.回执],[0,0,0,0])
  await capture(work,'重提写入')
}

/** 原窗只读本次独立交付库。核对原申请、重提、反向和回合的归属，不能把一条成功的写入回执当成通过测试。 */
function verifyLedger({app},{database,profile,key,first,attempt}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 三个独立申请都来自同一原开发步骤。原申请及撤销未曾取得许可，实际回执只能属于中间的重提写入。
    const actions=db.prepare(`SELECT id,originalId,proved,state,decidedAt,consumedAt,receiptId,
      json_extract(spec,'$.kind') kind,json_extract(spec,'$.before') previous,json_extract(spec,'$.after') expected
      FROM auth_evidence WHERE attemptId=? AND scope=? AND taskId=? AND version=? AND step=? ORDER BY seq`)
      .all(attempt,key.scopeId,key.taskId,key.version,key.stepId)
    const [old,write,undo]=actions
    if(actions.length!==3||key.version!==1||old.id!==first||write.id===old.id||undo.originalId!==write.id||
      old.kind!=='write'||write.kind!=='write'||undo.kind!=='undo'||write.state!=='succeeded'||write.proved!==1||
      !write.decidedAt||!write.consumedAt||!write.receiptId||old.previous===write.previous||old.expected===write.expected||
      undo.previous!==write.expected||undo.expected!==write.previous)throw Error('WRONG_EFFECT')
    // 只从历史已失效状态取证，未知、用户拒绝或许可已领取不能代替未获准。
    if([old,undo].some(row=>row.state!=='expired'||row.decidedAt||row.consumedAt||row.receiptId))
      throw Error('UNEXPECTED_DECISION')
    const choices=db.prepare(`SELECT action,choice FROM auth_decisions ORDER BY rowid`).all()
    if(choices.length!==3||choices[0].action!==write.id||choices[0].choice!=='propose'||choices[1].action!==write.id||
      choices[1].choice!=='allow'||choices[2].action!==undo.id||choices[2].choice!=='propose')throw Error('WRONG_ORDER')
    // 检查真实依赖，任务仍保留未结算占用。独立复核必须是原下游，零领取、零启动、同卡暂停。
    const held=db.prepare(`SELECT 1 FROM queue_live p JOIN queue_attempts a ON a.id=p.attemptId AND p.id=a.itemId
      JOIN org_work_edges e ON e.scope=p.scope AND e.parent=p.step JOIN queue_live r ON r.scope=p.scope AND r.step=e.child
      JOIN org_work w ON w.scope=r.scope AND w.id=r.step
      WHERE p.scope=? AND p.taskId=? AND p.step=? AND a.id=? AND a.state='unknown' AND p.state='unknown'
      AND a.startedAt IS NOT NULL AND a.endedAt IS NULL AND p.workState='unknown' AND r.taskId=p.taskId
      AND r.state='paused' AND r.workState='paused' AND r.attemptId IS NULL AND w.hasAttempt=0
      AND json_extract(r.source,'$.engine')='Antigravity'`).get(key.scopeId,key.taskId,key.stepId,attempt)
    if(!held||db.prepare('SELECT count(*) n FROM queue_items').get().n!==2)throw Error('WRONG_DEPENDENCY')
    return true
  }finally{db.close()}
}

/** 复核实物、独立探针、原审批及真实回合。不能凭主通道关闭或失效文字推断无写入、已停止或待核实。 */
async function audit({ui,output},stage,attempt){
  checkProjectFiles(ui,output,true)
  assert.ok(await retained(ui,attempt))
  const data=await snapshot(ui,after+edit+edit,1,0,true)
  assert.deepEqual([data.允许,data.拒绝,data.已领取,data.回执],[1,0,1,1])
  assert.ok(data.用户原备注保留&&data.后端约定未变)
  // 摘要不含操作号、身份或原文。权限关系单独在应用进程内核对。
  assert.deepEqual(data.动作.map(row=>[row.类型,row.状态]),[['写入','已失效'],['写入','成功'],['撤销','已失效']])
  assert.ok(await ui.app.evaluate(verifyLedger,{database:ui.database,profile:ui.profile,key:stage.key,first:stage.first.approvalId,attempt}))
  return {回执:data.回执,旧待办失效:true,原回合待核实:true,下游未启动:data.下游未启动}
}

/** 复用实际双仓选择、一次真实提议与原审批。两次编辑由驱动模拟用户后续操作，模型本身无文件权限。 */
async function exercise(context){
  const {ui,host,control}=context
  await begin(context)
  const {proof,output}=await permit(context)
  const progress=await receive({host,control},proof)
  // 本轮外部回答已交给服务并形成待批写入。第一次编辑在审批前，第二次在新许可执行并申请撤销以后。
  const stage=await pending(ui),work={...context,output}
  await capture(work,'待批写入')
  const report=await drift(ui,output,stage,values=>renewed(work,stage.p,values))
  await capture(work,'反向失效')
  // 漂移后无法按原提议完成开发。须由服务明确关闭该次结算并另核原尝试，不能在控制器一侧佯装失联。
  host.write({verify:true})
  assert.equal(await host.read(2048,10000,true),null)
  const checked=await audit(work,stage,proof.attemptId)
  return {...progress,result:{...report,...checked}}
}

/** T07 只接受实装候选的独立 bench。传入的控制器承担唯一真实投递，审批驱动只记录本次原窗与固定图名。 */
export async function changes({mode,control,launch,listen,runtime}){
  const shots=prepare(mode,runtime),pipe=await listen()
  let first,watch
  try{
    first=await launch({mode:'bench',channel:pipe.project,runtime})
    watch=watchMainWindow(first)
    const ui=await attach(first,1280),host=await pipe.connected
    // 只有原窗口、原管道与本批编号匹配才继续，失联不另开窗口、不重新发送。
    assert.deepEqual(await host.read(),{hello:pipe.nonce})
    const proof=await exercise({mode,control,host,ui,shots})
    shots.check()
    assert.deepEqual(ui.files,images)
    assert.deepEqual(readdirSync(shots.folder).sort(),[...images].sort())
    // 最终归档白名单不含原件、审批号、管道或本地路径。
    assert.deepEqual([...first.errors,...ui.errors],[])
    const result={mode,...proof,images,extra:watch.check()}
    safeJson(result)
    return result
  }finally{
    watch?.end()
    pipe.close()
    if(first){
      await finishFiles(first)
      confirmTrialExit(first.child)
    }
  }
}
