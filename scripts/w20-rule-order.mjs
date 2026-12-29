import {createHash} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'

const one=['verify','verify','verify','verify','ask']
export const ruleStages=[...one,...one]
const pictures=['组合五-核对两项-1440.png','组合五-本次答复-1280.png','组合五-下次答复-1024.png']

/** 旁证只接受受控数值，不把不可信字段、问题或正文带入日志。 */
function check(ok){
  if(!ok)throw Error('RULE_ORDER_PROOF')
}

/** 规范化两组原生核验和实传。保留未知用量；不让额外调用、费用估值或结构外字段进入摘要。 */
export function ruleOrderDigest(rows){
  check(Array.isArray(rows)&&rows.length===ruleStages.length)
  const ledger=ruleStages.map((用途,i)=>{
    const {请求字节,响应字节,耗时毫秒,实报Token,费用}=rows[i]??{}
    check([请求字节,响应字节].every(n=>Number.isSafeInteger(n)&&n>0))
    check(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&费用===null)
    // 计量栏即使数字相同也不能把验证和正式投递互换。
    check(实报Token===null||Number.isSafeInteger(实报Token)&&实报Token>0)
    check(same(rows[i],{用途,请求字节,响应字节,耗时毫秒,实报Token,费用}))
    return [用途,请求字节,响应字节,耗时毫秒,实报Token,费用]
  })
  return createHash('sha256').update(JSON.stringify(ledger)).digest('hex')
}

/** 按指定第七或第八候选核实组合五脚本代点。归档传入完整同批窗口报告，逐项绑定原题、三图清单和计量，不补写旧报告。 */
export function ruleOrderProof(mode,data,report,edition=7){
  // 只接收上层指定的版本。历史调用维持原版，计量相同也不能挪用相邻版本的旁证。
  check([7,8].includes(edition))
  check(mode==='qrule')
  const 计量摘要=data?.计量摘要,操作='脚本代点',来源='真实第三方 Codex'
  check(typeof 计量摘要==='string'&&/^[a-f0-9]{64}$/.test(计量摘要))
  if(report!==undefined){
    const 实传=report?.实传
    check(ruleOrderDigest(实传)===计量摘要)
    // 同一原窗重新加载，不据此虚报进程重开，也不能将本机环回组作为真实计量。
    check(same(report,{操作,来源,主窗新增:0,项目规则分钟:10,本次分钟:5,后续分钟:10,后续引用:'本机核对后逐字选用',
      步骤引擎:['Codex','Codex'],任职默认:'Codex',独立已确认计划:2,项目调度:2,独立核验次数:8,本题答复:2,
      自动补发:0,截图:pictures,实传}))
  }
  // 五次均为真实快照。第一单刚签收的第二个节点若已有第二项，或重查时重复扣次，都不能通过。
  check(same(data,{候选:edition,场景:mode,操作,来源,计量摘要,已确认计划:[1,1,2,2,2],已签收答复:[0,1,1,2,2],
    实传累计:[0,5,5,10,10],首单签收后再拟定:true,首单结算早于第二单确认:true,同一任职规则分钟:10,
    显式逐字选用:1,本次例外分钟:5,后续分钟:10,确认前规则对照:2,输入答复逐字回查:2,同窗重载:1,
    重载新增计量:0,重载残留草稿:0}))
  return true
}
