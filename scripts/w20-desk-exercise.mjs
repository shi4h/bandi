import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {decideProject} from './project-window.mjs'
import {exerciseDelivery,preflightDelivery} from './project-delivery-window.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {rehearsal} from './w20-delivery-preflight.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

/** 安装前以纯内存提议驱动普通工作区同一通道，逐帧核对题号、预留、核权和进度。没有任何实传资格。 */
export function isolated(build) {
  assert.equal(process.env.BANDI_WIN_ACCEPTANCE,'stage')
  const review=rehearsal(),queue=[]
  const id='W17-'+randomBytes(8).toString('hex'),stamp=()=>randomBytes(32).toString('hex')
  const links={thread:stamp(),turn:stamp(),installation:stamp()}
  let step=0
  return {
    /** 只有刚收到有效请求才产生对应的下一帧。复核独立使用原离线检查器，不能用提议许可代替。 */
    write(message){
      if(step===0){
        assert.deepEqual(message,{begin:true,build})
        queue.push({case:id})
      }else if(step===1){
        const attemptId=message.reserved
        assert.match(attemptId,/^[a-f0-9-]{36}$/)
        queue.push({case:id,attemptId,links})
      }else if(step===2)assert.deepEqual(message,{permitted:true})
      else if(step===3)assert.deepEqual(message,{seq:1,tracking:true})
      else return review.write(message)
      step++
    },
    /** 只用一条合成进度，正文固定在当前虚构双仓。没有真实 Token、外部答复或引擎耗时。 */
    async read(){
      if(step<=2){
        const frame=queue.shift()
        if(step===2){
          const {case:question,attemptId}=frame
          queue.push({case:question,attemptId,progress:{seq:1,bytes:100}})
          queue.push({...frame,answer:{case:id,columns:['姓名','房间','电话'],test:'columns'}})
        }
        return frame
      }
      return queue.length?queue.shift():review.read()
    }
  }
}

/** 共用首窗和真实项目通道，按原顺序选择本批双仓、核对提议并完成两次审批。返回原会话供当前用途一次交接。 */
export async function beginDesk({initial,control}) {
  const ui=await attach(initial,1280),{page,project}=ui
  const session=project.run(control??isolated(initial.build),initial.build)
  session.catch(()=>{})
  page.setDefaultTimeout(16000)
  // 按钮出现必须来自本批首启握手。原件检查或登记失败时不切换到专用工作台继续。
  await chooseProject(page)
  await button(page,'核对虚构项目').click()
  const panel=page.getByRole('dialog',{name:'虚构项目核对'})
  assert.ok((await panel.innerText()).includes('HTTP 明文'))
  await button(panel,'仅发送本题').click()
  const id=await Promise.race([project.offered,session.then(()=>{throw Error('NO_OFFER')})])
  assert.match(id,/^W17-[0-9a-f]{16}$/)
  const output=join(tmpdir(),'evidence-'+id)
  mkdirSync(output)
  // 申请、许可、真实写入和命令回执各自核对。服务自行核账，外部不得发送 verify 或指定结算结果。
  const evidence=await decideProject({ui,output,scenario:'allow-command',delivery:true})
  return {ui,output,session,evidence}
}

/** 原交付验收始终要求复核通过。收件前反例只共用上面的申请与审批，不允许通过反例结果绕过本组签收要求。 */
async function exercise({initial,control,stage}) {
  const {ui,output,session,evidence}=await beginDesk({initial,control})
  const review=async()=>assert.equal((await session).review,'reviewed')
  const deliver=stage==='stage'?preflightDelivery:exerciseDelivery
  const delivered=await deliver({ui,output,review,drift:false})
  const result=await session
  assert.ok(result.settled==='done'&&result.review==='reviewed'&&result.frames>0&&result.bytes>0)
  assert.deepEqual([...initial.errors,...ui.errors],[])
  if(stage==='stage')return {操作:'脚本代点',来源:'本机合成提议',外发:0,结果:delivered}
  return {...result,report:{evidence,settled:'done',delivered}}
}

/** 单窗独占一批，安装前绝不接受真实父协议，安装后只用实际投递，任一失败都收回本轮监听且不重发。 */
export async function exerciseDesk({launch,control,stage}) {
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&stage===process.env.BANDI_WIN_ACCEPTANCE)
  const runtime=process.env.BANDI_CODEX_RUNTIME
  if(stage==='stage')assert.ok(!control&&offlineRuntime(runtime))
  else assert.ok(stage==='installed'&&control&&!offlineRuntime(runtime)&&runtime!=='{}')
  const initial=await launch({mode:'desk',runtime,deskProject:true})
  const watch=watchMainWindow(initial)
  let result
  try {
    result=await exercise({initial,control,stage})
    watch.check()
  } finally {
    watch.end()
    initial.project.close()
    await finishFiles(initial)
  }
  confirmTrialExit(initial.child)
  return result
}
