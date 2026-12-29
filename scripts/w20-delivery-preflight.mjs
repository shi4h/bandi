import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {decideProject} from './project-window.mjs'
import {preflightDelivery} from './project-delivery-window.mjs'
import {manualReview} from './w20-delivery-manual.mjs'
import {offlineRuntime} from './w20-roles.mjs'

/** 安装前离线检查专用替身，只能接收一份固定虚构二版。没有控制器、客户端或网络访问，不能用于正式复核。 */
export function rehearsal() {
  assert.ok(process.env.BANDI_WIN_ACCEPTANCE==='stage'&&process.env.BANDI_W20_CANDIDATE==='1')
  let id,sequence=0,permission=false,spent=false
  return {
    /** 首包只认完整收件，随后只允许连续核权结果。真实答复、补样和核销不能从这个替身主动发起。 */
    write(message){
      if(!id){
        assert.deepEqual(Object.keys(message),['manualReview'])
        const {attemptId,input}=message.manualReview
        assert.match(attemptId,/^[a-f0-9-]{36}$/)
        assert.equal(input.version,2)
        assert.equal(input.caseText,'姓名,房间,电话\n小禾,,示例号码\n')
        assert.deepEqual(input.test.checks.map(row=>[row.name,row.passed]),[['columns',true],['empty',true]])
        id=attemptId
      }else{
        assert.ok(!spent&&!permission&&sequence>0)
        assert.deepEqual(message,{eligible:true,sequence})
        permission=true
      }
    },
    /** 验证原服务连续核权和一次消费。仅在本机独立测试管道提供合成答复，不能充当外部实报。 */
    async read(){
      assert.ok(id&&!spent&&(!sequence||permission))
      permission=false
      if(sequence<3)return {check:id,sequence:++sequence}
      spent=true
      const stamp=()=>randomBytes(32).toString('hex')
      const links={installation:stamp(),session:stamp(),turn:stamp()}
      return {opinion:{attemptId:id,status:'candidate',columns:true,empty:true,links}}
    }
  }
}

/** 本机离线合成对照只允许安装前 cut0 新库。复用手动交付的完整服务和交互，不生成可用于实测的复核报告。 */
export async function preflight({ui,host,output,runtime,mode}) {
  assert.ok(process.env.BANDI_WIN_ACCEPTANCE==='stage'&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(offlineRuntime(runtime)&&['w20-preflight-accept','w20-preflight-changed','w20-preflight-stale'].includes(mode))
  // 预检的延迟只影响首版只读结果的展示。与实装同样检查二版补测，同时保留本地合成来源。
  if(mode==='w20-preflight-stale')ui.staleView=true
  await decideProject({ui,output,scenario:'allow-command',delivery:true})
  host.write({verify:true})
  assert.deepEqual(await host.read(),{settled:'done'})
  // 原手动流程收到“本人提供”才建文件，明确同意复核才将收件交给上方替身，不点击时不主动验证。
  const pending=manualReview({ui,host,control:rehearsal(),output})
  pending.catch(()=>{})
  const review=async()=>assert.equal(await pending,'reviewed')
  return preflightDelivery({ui,output,review,drift:mode==='w20-preflight-changed'||mode==='w20-preflight-stale'})
}
