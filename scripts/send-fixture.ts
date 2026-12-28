import {appendFileSync,existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {Profile} from '../desktop/admission'
import type {QuestionDriver} from '../desktop/providers/questions'

// 合成结果只在隔离测试服务内生效，不是实测记录，也不写入产品引擎配置。
const runId='独立窗口模拟批次'
const verifiedAt=Date.now()
const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>[id,{
  runId,evidenceRef:'模拟-'+id,result:'passed'
}]))

/** 等驱动切走后才返回成功回执。通过本次目录的标志文件同步，窗口无法经业务指令操纵结果。 */
async function waitForSwitch() {
  const deadline=Date.now()+20000
  while (!existsSync(join(__dirname,'switched'))) {
    if (Date.now()>=deadline) throw Error('UNKNOWN')
    await delay(30)
  }
}

/** 只匹配本脚本的虚构问题，固定目标、权限和批次，供核对与受理逐项比对。 */
export const instanceId='模拟配置'
export const driverKind='fixture'
export const questionDriver:QuestionDriver={
  maxBytes:256000,excerpts:true,accepts:packet=>packet.question.startsWith('【模拟】'),probe
}

/** 仅为独立模拟目录返回合成报告，预检不接触真实客户端或资料正文。 */
function probe(input:Parameters<QuestionDriver['probe']>[0]):ReturnType<QuestionDriver['probe']> {
  if (input.engine!=='Codex') return
  const current:Profile={
    engine:input.engine,scopeId:input.scopeId,clientVersion:'模拟版本',profileRef:'模拟配置',
    accountRef:'模拟身份',model:'模拟模型',policyRevision:'1',permissionRevision:String(input.permission),
    toolsRevision:'1',isolatedContext:true,nativeMemory:false,threadReadOnly:true,turnReadOnly:true,
    hostActionsDisabled:true,nativeApprovalEnforced:true
  }
  const evidence={kind:'observed',runId,profile:current,verifiedAt,expiresAt:verifiedAt+600000,checks}
  return {current,evidence,recipient:'本机模拟接收方',notice:'仅用于虚构资料验收，不发送到外部服务。',
    /** 独立累计传输次数，用于发现误重发。失败和未知均保留已到达的片段，绝不补造最终回执。 */
    async transport(packet,emit) {
      appendFileSync(join(__dirname,'simulated-calls'),'1')
      if (packet.question.includes('响应中断')) {
        emit('【模拟】只收到前半段，日期尚未确认。')
        throw Error('MODEL_FAILED')
      }
      // 故意让传输失联，以核验重载和再次核对时均不创建第二次尝试。
      if (packet.question.includes('失联')) {
        emit('【模拟】已收到片段，未取得最终回执。')
        throw Error('UNKNOWN')
      }
      // 只在两份虚构选区的顺序、内容都正确时组装成功答复，防止错发资料也被当作通过。
      const parts=packet.excerpts
      if (parts.length!==2||parts[0].text!=='计划 6 月 18 日上线，周三再核对准备情况。'||
          parts[1].text!=='建议改到 6 月 20 日，等产品负责人确认。') throw Error('MODEL_FAILED')
      await waitForSwitch()
      // 驱动若立即打开只读连接，SQLite 可能恰在提交回执时遇到读锁。等服务同步归并结束再通知查库。
      setImmediate(()=>writeFileSync(join(__dirname,'returned'),'1'))
      return {text:'【模拟】两份记录不一致。周一计划 6 月 18 日上线，周三建议改到 6 月 20 日，尚待确认。',citations:[1,2]}
    }}
}
