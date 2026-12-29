import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {after,prior,snapshot} from './auth-proof.mjs'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button,sameLocation} from './home-check.mjs'
import {checkProjectFiles,projectShot} from './project-window.mjs'
import {pending,reject,undo} from './w20-delivery-approval.mjs'
import {authIdentity} from './w20-auth-identity.mjs'
import {retained} from './w20-delivery-recovery.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const labels={'w20-block-write':'拒绝写入','w20-block-test':'拒绝测试','w20-block-undo':'单独撤销'}

/** 仅给明示的实装组分配一次取证目录。每次截图前后重查原目录，不能将外部指定位置当作本批目录。 */
function outputRoot(mode,runtime){
  assert.ok(typeof mode==='string'&&Object.hasOwn(labels,mode)&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.equal(process.env.BANDI_WIN_ACCEPTANCE,'installed')
  assert.ok(typeof runtime==='string'&&runtime===process.env.BANDI_CODEX_RUNTIME)
  const config=JSON.parse(runtime),root=tmpdir()
  // 禁止缺客户端或安装前的占位运行时。这里只校验固定定位字段，实际读取及选择核验仍由外层宿主负责。
  const keys=['home','python','cli','node','repo','binary','scratch']
  assert.ok(keys.every(key=>typeof config[key]==='string'&&config[key]&&config[key]!=='offline'))
  assert.equal(Object.keys(config).length,keys.length)
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))&&realpathSync.native(root)===root)
  const folder=join(root,'shots')
  mkdirSync(folder)
  /** 只接受本次独占创建的普通原目录。目录被移走或换成链接时，图片不得写到新位置。 */
  function identity(){
    const stat=lstatSync(folder,{bigint:true})
    assert.ok(stat.isDirectory()&&realpathSync.native(folder)===folder)
    return [stat.dev,stat.ino,stat.birthtimeNs]
  }
  const original=identity()
  return {folder,check:()=>assert.deepEqual(identity(),original)}
}

/** 先用原窗确认两处虚构检出、固定任务和名额。只有本次点击后服务回传开始，才允许宿主准备一个新题。 */
export async function begin({ui,host,control,mode}){
  await chooseProject(ui.page)
  const panel=ui.page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  await button(ui.page,'核对虚构项目').click()
  const text=await panel.innerText()
  // 项目权限仅涵盖虚构表头提议。登录、人员资料、文件、命令和测试均不能通过这次决定一并批准。
  for(const line of ['小林 · Codex · 本机已选第三方中转','原表头　姓名、电话、房间','约定顺序　姓名、房间、电话',
    '不发送目录、备注和历史','原生只读，写入和测试另行决定','HTTP 明文'])assert.ok(text.includes(line))
  await button(panel,'仅发送本题').click()
  assert.deepEqual(await host.read(),{begin:true})
  control.write({begin:true,mode,installed:true})
}

/** 拒绝与中断组共用本次原窗 ui、服务管道 host 和真实提议控制器 control。复核双仓及单次预留，
 * 只在原服务许可三项关联后回传许可，返回同题证明和独占取证目录，不提供模拟回退。 */
export async function permit({ui,host,control}){
  const first=await control.read()
  const name=first.case
  assert.match(name,/^W17-[a-f0-9]{16}$/)
  assert.deepEqual(first,{case:name})
  const output=join(tmpdir(),'evidence-'+name)
  mkdirSync(output)
  // 复用双仓实际文件和当前实装窗口身份检查，证据目录保持原核权格式，归档截图另放在当批 shots。
  checkProjectFiles(ui,output,true)
  host.write({case:name,login:false,delivery:true})
  const ticket=await host.read(),attemptId=ticket.reserved
  assert.match(attemptId,/^[a-f0-9-]{36}$/)
  assert.deepEqual(ticket,{reserved:attemptId})
  control.write(ticket)
  // 所有标识只经当前内存管道往返。未见原服务许可时，即使本机预检已通过也不发题。
  const proof=await control.read()
  assert.deepEqual(proof,{case:name,attemptId,links:proof.links})
  assert.deepEqual(Object.keys(proof.links).sort(),['installation','thread','turn'])
  host.write(proof)
  assert.deepEqual(await host.read(),{permitted:true})
  control.write({permitted:true})
  return {proof,output}
}

/** 按原预留 proof 在 control 与 host 之间转发最多 32 帧递增的进度。候选与三项原关联匹配、
 * 服务复核后才返回观察帧数与字节数，不代替开发用量或权限决定。 */
export async function receive({host,control},proof){
  let frames=0,bytes=0
  for(;;){
    const row=await control.read()
    if(!Object.hasOwn(row,'progress')){
      // 只核对原题实际回包，禁止本机生成或修正提议。服务另行限制列顺序和测试类型。
      assert.ok(frames>0&&Object.hasOwn(row,'answer'))
      assert.deepEqual(row,{...proof,answer:row.answer})
      host.write(row)
      assert.deepEqual(await host.read(),{offered:true})
      return {frames,bytes}
    }
    const progress=row.progress
    assert.ok(++frames<=32&&Number.isSafeInteger(progress.bytes)&&progress.bytes>bytes&&progress.bytes<=4194304)
    bytes=progress.bytes
    // 序号、累计字节和原尝试需要同时吻合，收到停止、断线或多余字段立即终止，不能确认下一段。
    assert.deepEqual(row,{case:proof.case,attemptId:proof.attemptId,progress:{seq:frames,bytes}})
    host.write(row)
    const ack=await host.read()
    assert.deepEqual(ack,{seq:frames,tracking:true})
    control.write(ack)
  }
}

/** 审批前后分别查原目标和审批弹窗。保留命中及遮罩检查，杜绝原路径、回执完整编号和额外截图混入报告。 */
export async function capture({ui,output,shots},label){
  checkProjectFiles(ui,output,true)
  shots.check()
  await projectShot(ui,shots.folder,'实提议-'+label)
  shots.check()
  checkImage(join(shots.folder,ui.files.at(-1)),1280)
}

/** 原卡逐笔核准反向动作。原提议只认写入和测试，不认反向操作为已测；要求真实断管和同次未决占用两份证据。 */
async function reverse({ui,host},stage,attempt){
  const result=await undo(ui,stage)
  await sameLocation(ui.page,stage.ref,'expired')
  host.write({verify:true})
  assert.equal(await host.read(2048,10000,true),null)
  assert.ok(await retained(ui,attempt))
  return {...result,原回合待核实:true}
}

/** 对照同一预留、唯一计量及本机物理效果。拒绝时占用已结算，撤销后原开发未决，不得另生复核或问答。 */
async function audit({ui,mode,output},attempt){
  checkProjectFiles(ui,output,true)
  const reversed=mode==='w20-block-undo',kept=mode==='w20-block-test'
  const data=await snapshot(ui,kept?after:prior,reversed?2:Number(kept),0,true)
  assert.ok(data.用户原备注保留&&data.后端约定未变)
  const ok=await ui.app.evaluate(({app},{database,profile,attempt,reversed})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile)throw Error('PROFILE')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      // 只核对当前安装窗口所持独立库的原号码。外部提议不能产生额外尝试，也不能用新任务的停止替代本次结算。
      const row=db.prepare(`SELECT a.state,q.state item,c.state call,a.startedAt,a.endedAt FROM queue_attempts a
        JOIN queue_items q ON q.attemptId=a.id AND a.itemId=q.id JOIN queue_calls c ON c.attemptId=a.id
        WHERE a.id=? AND (SELECT count(*) FROM queue_attempts)=1 AND (SELECT count(*) FROM queue_calls)=1
        AND (SELECT count(*) FROM attempts)=0`).get(attempt)
      if(!row?.startedAt||row.state!==row.item)return false
      return reversed?row.state==='unknown'&&!row.endedAt&&row.call==='started':
        row.state==='stopped'&&!!row.endedAt&&row.call==='ended'
    }finally{db.close()}
  },{database:ui.database,profile:ui.profile,attempt,reversed})
  assert.ok(ok)
}

/** 在本批原窗核对目标后由脚本代点拒绝。并发许可只通过同一页面的原审批接口发出，不改变生产审批或结算逻辑。 */
async function exercise(context){
  const {mode,ui,host}=context
  await begin(context)
  const {proof,output}=await permit(context)
  const progress=await receive(context,proof)
  const work={...context,output}
  // 原动作面板要能从总览到达。原印记重交、双决定和用户取消退出均复用既有本机反例。
  const stage=await pending(ui)
  await capture(work,'待批写入')
  // 只用拒测批的唯一已完成许可检查原号。其他组保留原来的拒写与独立撤销判据，缺观察结果即中止。
  let identity
  const result=mode==='w20-block-undo'?await reverse(work,stage,proof.attemptId):
    await reject(ui,host,stage,mode==='w20-block-write',async (window,input)=>{
      assert.ok(mode==='w20-block-test'&&identity===undefined)
      identity=await authIdentity(window,input)
    })
  // 探针仅返回原号读回和数字计数。不得将请求号、文件或摘要写入验收报告。
  if(mode==='w20-block-test'){
    assert.ok(identity)
    result.同号核验=identity
  }
  await capture(work,labels[mode])
  await audit(work,proof.attemptId)
  return {mode,...progress,result,images:ui.files}
}

/** 仅由当前实装候选外层传入原始 launch、listen 和管道。每组全新单窗单库，任何失败都释放本组资源且不重投。 */
export async function block({mode,control,launch,listen,runtime}){
  const shots=outputRoot(mode,runtime)
  const pipe=await listen()
  let first,watch
  try{
    first=await launch({mode:'bench',channel:pipe.project,runtime})
    watch=watchMainWindow(first)
    const ui=await attach(first,1280)
    const host=await pipe.connected
    assert.deepEqual(await host.read(),{hello:pipe.nonce})
    // 自动驱动只保留固定字段。外层统一在进程退出并重核安装原件后归档。
    const report=await exercise({mode,control,host,ui,shots})
    assert.deepEqual([...first.errors,...ui.errors],[])
    const result={...report,extra:watch.check()}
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
