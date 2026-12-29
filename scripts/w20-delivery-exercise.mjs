import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {decideProject} from './project-window.mjs'
import {exerciseDelivery} from './project-delivery-window.mjs'
import {manualReview} from './w20-delivery-manual.mjs'

/** 仅显式 W20 实装组代点。全程共用本人的双仓控制器及服务，操作门槛、补样和验证均不得由驱动提前满足。 */
export async function exerciseManual({ui,host,control,caseId,mode}) {
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(/^W17-[a-f0-9]{16}$/.test(caseId)&&['w20-accept','w20-changed','w20-stale'].includes(mode))
  const output=join(tmpdir(),'evidence-'+caseId)
  mkdirSync(output)
  // 只给显式的迟到场景挂接本次面板。原交付脚本仍先核对同一任务、完整审批和首版命令回执。
  if(mode==='w20-stale')ui.staleView=true
  const evidence=await decideProject({ui,output,scenario:'allow-command',delivery:true})
  // 本次开发须由服务依据两笔实际回执完成，方可等候手动通道的单次补样与另一次本人决定。
  host.write({verify:true})
  assert.deepEqual(await host.read(),{settled:'done'})
  const pending=manualReview({ui,host,control,output})
  pending.catch(()=>{})
  const review=async()=>assert.equal(await pending,'reviewed')
  const delivered=await exerciseDelivery({ui,output,review,drift:mode==='w20-changed'||mode==='w20-stale'})
  return {settled:'done',review:'reviewed',report:{evidence,settled:'done',delivered}}
}
