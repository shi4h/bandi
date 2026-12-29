import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {originals} from './w20-docdesk-files.mjs'
import {docsShots,docsStages} from './w20-docdesk-proof.mjs'
import {reopenPaper,run} from './w20-paper.mjs'
import {pickDeskDocument} from './w20-picker.mjs'
import {expected,identity} from './w20-project-originals.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {usage} from './w20-window.mjs'
import {safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const phases=['question','review','redo','create','overwrite','retry','monday','wednesday','sheet']
const digest=text=>createHash('sha256').update(text,'utf8').digest('hex')

/** 按场景与阶段固定交付路径。无 Git 预演仍走快捷流程，目录包不能替代对应实装原件或实传回执。 */
function route(mode,stage){
  const local=stage==='stage'
  assert.ok(local||stage==='installed')
  assert.ok(typeof mode==='string'&&(local?['docdesk-local','docdesk-full-local','docdesk-nogit-local'].includes(mode):
    Object.hasOwn(docsShots,mode)))
  const key=local?mode.slice(0,-6):mode
  return {key,local,full:key==='docdesk-full',noGit:key==='docdesk-nogit'}
}

/** 只在本轮父目录和空截图目录可证明时启动。安装前须使用专属环回，安装后不允许环回或离线运行时兜底。 */
function fresh({mode,runtime,output,stage}){
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&stage===process.env.BANDI_WIN_ACCEPTANCE)
  const {local}=route(mode,stage)
  assert.ok(runtime&&runtime===process.env.BANDI_CODEX_RUNTIME&&runtime!=='{}'&&!offlineRuntime(runtime))
  assert.equal(/^bandi-w20-loop-[a-z0-9_]{8}$/.test(basename(JSON.parse(runtime).home)),local)
  // 不允许对既有或试用登记执行。父目录或截图目录在签发首窗期间发生变化也不能用后来的位置接管。
  const root=tmpdir()
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))&&output===join(root,'shots'))
  const current=()=>[identity(root),identity(output)],initial=current()
  for(const file of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(root,file),{throwIfNoEntry:false}))
  assert.ok(!readdirSync(output).length)
  return ()=>assert.ok(same(current(),initial))
}

/** 首窗固定独占原库、计量和原件。二次签发只准相同工作区和数据库，不能通过界面真实感接管其他工作区。 */
export function bind(ui,guard){
  const {root,profile,database}=ui
  guard()
  assert.ok(dirname(root)===tmpdir()&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile'))
  assert.ok(database===join(profile,'bandi-p3-review.sqlite')&&!ui.project&&!ui.projectDelivery)
  const ids=()=>[identity(root),identity(profile),identity(database,true),identity(join(tmpdir(),'workspace-w20.json'),true),
    identity(join(tmpdir(),'.w20-created'))]
  const initial=ids(),meter=join(profile,'meter.jsonl')
  assert.ok(!lstatSync(meter,{throwIfNoEntry:false}))
  const files=originals(root)
  let count=0,frozen
  /** 当前成品和计量均为本次持有的原件。只读检查旧值，禁止清空旧计量来通过重开。 */
  function check(){
    guard()
    assert.ok(same(ids(),initial))
    files.check()
    if(frozen)expected(meter,frozen.bytes,frozen.id)
  }
  /** 首次交付前只能依次选择三件三次，再三次选址，冷启使用原生选择回查三件。失败不改道或补选。 */
  async function pick(current,phase){
    assert.ok(current.root===root&&current.profile===profile&&current.database===database)
    assert.equal(phase,phases[count])
    await pickDeskDocument(current,phase,check)
    count++
  }
  /** 两条退回意见尚未决时冻结所有外部调用。只有四证一答和文档的四证两次交付，不计本地编辑。 */
  function freeze(){
    check()
    assert.ok(!frozen&&count===3)
    const id=identity(meter,true),rows=usage(profile,docsStages)
    frozen={id,rows,bytes:readFileSync(meter)}
    check()
  }
  /** 离开主窗后再检查计量是否保持原始内容，避免遗漏关闭时的额外投递。 */
  function ledger(total){
    check()
    assert.ok(frozen&&total===count&&same(usage(profile,docsStages),frozen.rows))
    return frozen.rows
  }
  return {...files,check,pick,freeze,ledger}
}

/** 在原程序内只读当前样本的终态。确认、退回和导出必须是原任务的原交付，系统选址不等于已经写入。 */
function inspect({app},{profile,database,before,after,bytes}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))return false
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)return false
    const counts={attempts:1,local_tasks:1,task_increases:1,task_runs:2,documents:3,document_sources:9,
      feedback_returns:1,feedback_items:2,feedback_decisions:2,document_acceptances:1,document_exports:3,queue_attempts:0}
    if(Object.entries(counts).some(([key,n])=>db.prepare('SELECT count(*) n FROM '+key).get().n!==n))return false
    // 初稿与手工版沿用相同生成证据，三版只能来自另一次已支付的执行，签收必须指向这一版的摘要。
    const docs=db.prepare('SELECT * FROM documents ORDER BY version').all()
    const [first,manual,current]=docs
    if(docs.some((row,i)=>row.taskId!==first.taskId||row.deliveryId!==first.deliveryId||row.version!==i+1||
        row.parentVersion!==(i||null))||manual.attemptId!==first.attemptId||current.attemptId===first.attemptId||
        manual.author!=='user'||current.author!==first.author||current.digest!==after)return false
    const acceptance=db.prepare('SELECT * FROM document_acceptances').get()
    if(acceptance.deliveryId!==first.deliveryId||acceptance.version!==3||acceptance.taskId!==current.taskId||acceptance.digest!==after)return false
    // 版本各存自己的三份来源。第三版虽重新排列段落，也不能变更前两版的出处、选段位置及原件版本。
    const refs=db.prepare('SELECT * FROM document_sources ORDER BY version,number').all()
    if(refs.some((row,i)=>row.deliveryId!==first.deliveryId||row.version!==1+Math.floor(i/3)||row.number!==1+i%3||
      ['sourceId','sourceVersion','name','location'].some(field=>row[field]!==refs[i%3][field])))return false
    // 首项只接受新版第 1 段的回应。第二项没有对应段落，只能明确保留，不能记成已解决。
    const decisions=db.prepare("SELECT d.id,d.decision,d.decisionVersion,a.replyVersion,a.paragraph,i.required,i.raised FROM feedback_decisions d "+
      "JOIN feedback_answers a USING(deliveryId,id,version) JOIN feedback_items i USING(deliveryId,id) "+
      "WHERE d.deliveryId=? AND d.version=3 ORDER BY d.id").all(first.deliveryId)
    if(decisions.length!==2||decisions.some((row,i)=>row.id!==i+1||row.raised!==2||row.decisionVersion!==3||row.replyVersion!==3||
      row.required!==1-i||row.paragraph!==(i?null:1)||row.decision!==(i?'pending':'resolved')))return false
    // 三次独立选择必须同一个目标。第一次取消和第二次变动都没有成品摘要，只有最后一份实际入账。
    const exports=db.prepare('SELECT * FROM document_exports ORDER BY rowid').all()
    return exports.every((row,i)=>row.reviewId===acceptance.reviewId&&row.name==='文档-v3.md'&&row.targetRef===exports[0].targetRef&&
      row.action===(i?'task.exportConfirm':'task.exportCancel')&&row.state===['cancelled','changed','succeeded'][i]&&
      row.beforeDigest===before[i].digest&&row.beforeSize===before[i].size&&row.finished!==null&&
      row.afterDigest===(i===2?after:null)&&row.afterSize===(i===2?bytes:null))
  }finally{db.close()}
}

/** 所有正文和原文件摘要只在内存比对，报告仅保留程序实测字节和固定核对结果。 */
async function verify(ui,desk,count){
  const {database,profile}=ui
  desk.ledger(count)
  const text=desk.content(),before=['','旧虚构稿','另一编辑者的虚构修改']
    .map(text=>({size:Buffer.byteLength(text),digest:text?digest(text):null}))
  const args={database,profile,before,after:digest(text),bytes:Buffer.byteLength(text)}
  assert.ok(await ui.app.evaluate(inspect,args))
  desk.check()
}

/** 每轮只观察已核实的普通工作区主窗，传入当前场景 work。结束仍须是原主窗且无页面错误。 */
async function windowRun(ui,work){
  let watch
  try{
    watch=watchMainWindow(ui)
    ui.page.setDefaultTimeout(16000)
    await resize(ui,1440)
    const value=await work(ui)
    assert.deepEqual(ui.errors,[])
    watch.check()
    return value
  }finally{
    watch?.end()
  }
}

/** 无 Git 的两次启动都要核实本轮签发的真实角色。不能靠入参或环境声明判定，缺一个明示布尔值也要阻断。 */
function textOnly(ui){
  assert.ok(Object.hasOwn(ui,'git')&&ui.git===false&&Object.hasOwn(ui,'acceptance')&&ui.acceptance==='desktext')
  assert.ok(ui.project===undefined&&Object.hasOwn(ui,'projectDelivery')&&ui.projectDelivery===false)
}

/** 仅在已选场景内管理两次 launch，首轮使用本次运行时，第二轮断开。完成两次原窗退出后才可取得专项回执。 */
export function docSessions({mode,stage,launch,runtime}){
  const path=route(mode,stage)
  let starts=0,exits=0,first
  /** 消费一次启动机会，先核实原生角色再交给 work。任何取证或关闭失败均不能以同批补开另一窗。 */
  async function visit(work){
    assert.ok(starts===exits&&starts<2)
    const initial=starts++===0
    const ui=await launch({mode:'desk',runtime:initial?runtime:'{}'})
    let result
    try{
      if(path.noGit){
        textOnly(ui)
        // 第一窗和第二窗是独立进程，但只能回到同一库。库文件及原件身份仍由 bind 和 verify 逐件复核。
        if(initial)first={database:ui.database,app:ui.app,child:ui.child}
        else assert.ok(ui.database===first.database&&ui.app!==first.app&&ui.child!==first.child)
      }
      result=await work(ui)
      if(path.noGit)textOnly(ui)
    }finally{
      // 角色不符也要关闭刚启动的本轮窗口，不能把未核实的进程留作下一轮入口。
      await ui.app.close()
      confirmTrialExit(ui.child)
    }
    exits++
    return result
  }
  /** 只有两次正常完成才标记实际无 Git。常规快捷与完整草案保持原字段集，不能跨模式冒领。 */
  function proof(){
    assert.ok(starts===2&&exits===2)
    return path.noGit?{首启及重开无Git:true,原生角色:'desktext',双仓机会:0}:{}
  }
  return Object.freeze({...path,visit,proof})
}

/** 普通工作区两条交付路径，每轮新库和新题。无 Git 同样覆盖真实三件选材和导出，二启只回查三版文档与来源。
 * 仅由外层已核实的第七候选、完整草案显式传 history。旧入口不导入专项观察器，不新增任何启动或报告字段。 */
export async function docDesk({mode,launch,runtime,output,stage,history=false}){
  const guard=fresh({mode,runtime,output,stage})
  const {key,full,local,visit,proof}=docSessions({mode,stage,launch,runtime})
  assert.ok(typeof history==='boolean'&&(!history||full))
  const extra=history?await import('./w20-doc-history.mjs'):undefined
  extra?.historySlot(mode,stage)
  const first=await visit(current=>windowRun(current,async ui=>{
    const desk=bind(ui,guard)
    // 只挂在本轮独占夹具，单次反例之外不接管原生选框、问答或普通文档调用。
    if(extra)desk.history=await extra.historyChecks({ui,desk,mode,stage})
    const data=await run({ui,output,full,desk,pick:desk.pick})
    await verify(ui,desk,6)
    // 只读当前进程的正常选址总数，反例保护既不能代选，也不能妨碍原有三次系统选址。
    if(desk.history)await desk.history.completed(ui,true)
    return {data,desk,database:ui.database}
  }))
  const {data,desk}=first
  desk.ledger(6)
  // 新控制器只有同一物理库的只读回查机会；绝不重用首窗的真实中转、已核资格或导出位置。
  const images=await visit(current=>windowRun(current,async ui=>{
    assert.ok(ui.database===first.database&&!ui.project&&!ui.projectDelivery)
    const images=await reopenPaper({ui,output,full,desk})
    await verify(ui,desk,9)
    if(desk.history)await desk.history.completed(ui,false)
    return images
  }))
  const rows=desk.ledger(9)
  data.截图.push(...images)
  assert.deepEqual(data.截图,docsShots[key].split(' ').map(name=>name+'.png'))
  assert.deepEqual(readdirSync(output).sort(),[...data.截图].sort())
  // 提交脚本代点而非真人操作。预检计量保留来源及合成性质，凭证入口不会把它接进实传统计。
  const 结果={...data,...proof(),选材:'本机系统选框',自建原件:2,三件选取:3,原生保存选址:3,取消未写:1,覆盖成功:1,验收:1,
    同库重开:1,回查原件:3,验收及导出新增计量:0,重开计量新增:0,额外窗口:0,[local?'环回':'实传']:rows}
  const report={操作:'脚本代点',来源:local?'原生客户端环回合成答复':'真实第三方 Codex',结果}
  safeJson(report)
  desk.history?.finish(report)
  return report
}
