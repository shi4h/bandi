import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {checkProjectFiles,projectShot} from './project-window.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {safeJson,checkImage} from './win-report.mjs'
import {permit,receive} from './w20-block.mjs'
import {pending} from './w20-delivery-approval.mjs'
import {interrupt,recover} from './w20-delivery-recovery.mjs'
import {offlineRuntime} from './w20-roles.mjs'

const points={
  'w20-cut-before':['cut1',1440],
  'w20-cut-during':['cut2',1280],
  'w20-cut-after':['cut3',1024]
}

/** 只给已安装候选新开一个取证目录。服务仅运行本机固定操作，唯一真实题的原生配置由外层独立控制。 */
function prepare(mode,runtime){
  assert.ok(typeof mode==='string'&&Object.hasOwn(points,mode))
  assert.equal(process.env.BANDI_W20_CANDIDATE,'1')
  assert.equal(process.env.BANDI_WIN_ACCEPTANCE,'installed')
  assert.ok(runtime===process.env.BANDI_CODEX_RUNTIME&&offlineRuntime(runtime))
  // 不接受历史工作区或调用方传入的输出位置。复查同一物理取证目录，拒绝同名链接或目录替换。
  const root=tmpdir(),shots=join(root,'shots')
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))&&realpathSync.native(root)===root)
  mkdirSync(shots)
  /** 每次截图前后都核实首次创建的目录身份，避免后续取证写到同名新目录。 */
  function identity(){
    const info=lstatSync(shots,{bigint:true})
    assert.ok(info.isDirectory()&&realpathSync.native(shots)===shots)
    return [info.dev,info.ino,info.birthtimeNs]
  }
  const first=identity(),images=[]
  /** 原窗口或唯一重开窗口均只截审批原项，复用按钮命中、实际尺寸及路径和长编号遮罩。 */
  async function capture(ui,output,label){
    checkProjectFiles(ui,output,true)
    assert.deepEqual(identity(),first)
    await projectShot(ui,shots,label)
    assert.deepEqual(identity(),first)
    const name=label+'-'+ui.width+'.png'
    assert.deepEqual(ui.files,[name])
    checkImage(join(shots,name),ui.width)
    images.push(name)
  }
  return {capture,images}
}

/** 专用断点仅允许同一项固定双仓任务。原窗口明确核对收件方、表头与单次边界后，才唤醒真实提议。 */
async function begin({ui,mode,host,control}){
  const panel=ui.page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  await button(ui.page,'核对虚构项目').click()
  const text=await panel.innerText()
  for(const line of ['调整导出模板','小林 · Codex · 本机已选第三方中转','原表头　姓名、电话、房间',
    '约定顺序　姓名、房间、电话','仅发送一次','不发送目录、备注和历史','原生只读，写入和测试另行决定','HTTP 明文'])
    assert.ok(text.includes(line))
  // 只有服务确认收到本轮明确点击后才准许新题预检。禁止用脚本合成提议或进度替代外部响应。
  await button(panel,'仅发送本题').click()
  assert.deepEqual(await host.read(),{begin:true})
  control.write({begin:true,mode,installed:true})
}

/** 每组新库只接收本题原生三项关联及一次候选。待批写入前不作决定，得到原命令的独立许可后再触发故障。 */
async function exercise({mode,role,ui,pipe,control,capture}){
  const host=await pipe.connected
  assert.deepEqual(await host.read(),{hello:pipe.nonce})
  await begin({ui,mode,host,control})
  const {proof,output}=await permit({ui,host,control})
  const progress=await receive({host,control},proof)
  // 中断由指定角色在原执行点产生。外部不终止窗口、不发结算、不写审批回执。
  const stage=await pending(ui)
  await capture(ui,output,'实提议-待批写入')
  const previous=await interrupt(ui,stage,role)
  return {progress,output,previous,attempt:proof.attemptId}
}

/** 按 mode 在首窗核对真实任务，关闭唯一管道后仅重开原库一次。重开只查原审批、计量与落盘事实，绝不重新提议。 */
export async function cut({mode,control,launch,listen,runtime}){
  const {capture,images}=prepare(mode,runtime)
  const [role,width]=points[mode],pipe=await listen()
  let first,watch,ui,run,extra
  try{
    first=await launch({mode:role,channel:pipe.project,runtime})
    watch=watchMainWindow(first)
    ui=await attach(first,width)
    run=await exercise({mode,role,ui,pipe,control,capture})
    extra=watch.check()
    assert.deepEqual([...first.errors,...ui.errors],[])
  }finally{
    // 故障后的重开不允许再有项目收件通道。异常直接结束，不借下一次启动补跑或重新占用。
    watch?.end()
    pipe.close()
    if(first)await finishFiles(first)
  }
  confirmTrialExit(first.child)
  const {progress,output,previous,attempt}=run
  const result=await recover(ui,{role,output,previous,attempt,capture:current=>capture(current,output,'实提议-重开核对')})
  const report={mode,...progress,result,images,extra}
  safeJson(report)
  return report
}
