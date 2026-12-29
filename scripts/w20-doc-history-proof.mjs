import {createHash} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'
import {docsStages} from './w20-docdesk-proof.mjs'

/** 拒绝原因仅用封闭短码。不得在查验失败时输出未知来源、原件路径或正文。 */
function check(ok){
  if(!ok)throw Error('DOC_HISTORY_PROOF')
}

/** 只绑定普通完整文档当批十一条数字，按固定字段顺序计算，原记录序列化方式不影响重算。 */
export function historyDigest(rows){
  check(Array.isArray(rows)&&rows.length===docsStages.length)
  const ledger=docsStages.map((用途,index)=>{
    const {请求字节,响应字节,耗时毫秒,实报Token,费用}=rows[index]??{}
    check([请求字节,响应字节].every(n=>Number.isSafeInteger(n)&&n>0))
    check(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&费用===null)
    // 未知保持原值，费用不得从用量推算。多余字段也会使绑定失败。
    check(实报Token===null||Number.isSafeInteger(实报Token)&&实报Token>0)
    check(same(rows[index],{用途,请求字节,响应字节,耗时毫秒,实报Token,费用}))
    return [用途,请求字节,响应字节,耗时毫秒,实报Token,费用]
  })
  return createHash('sha256').update(JSON.stringify(ledger)).digest('hex')
}

/** 按指定第七或第八候选独立核实完整草案的旁证；若附上同批原报告，另核来源、版本和计量。旧版没有旁证也不补造。 */
export function historyProof(mode,data,report,edition=7){
  // 版本来自上层核准的原件。旧三参调用只认第七版，拒绝由待核旁证自行决定口径。
  check([7,8].includes(edition))
  check(mode==='docdesk-full'||mode==='docdesk-full-local')
  const local=mode==='docdesk-full-local'
  const 来源=local?'原生客户端环回合成答复':'真实第三方 Codex'
  const 计量摘要=data?.计量摘要
  check(typeof 计量摘要==='string'&&/^[a-f0-9]{64}$/.test(计量摘要))
  if(report!==undefined){
    const result=report?.结果,key=local?'环回':'实传'
    check(report?.操作==='脚本代点'&&report.来源===来源&&result?.路径==='完整草案'&&result.导出版本===3&&result.验收===1)
    check(result.同库重开===1&&result.三件选取===3&&result.原生保存选址===3&&!Object.hasOwn(result,local?'实传':'环回'))
    check(historyDigest(result[key])===计量摘要)
  }
  // 四次拒绝核对均未到达选址；另一次正常生成及重做、三次正常导出选址由原报告核验，不计入这里的零增量。
  check(same(data,{候选:edition,场景:mode,操作:'脚本代点',来源,计量摘要,
    保稿:['引擎不支持','未选引用'],明确原因:2,原草案回查:2,自动切换引擎:0,保稿新增计量:0,
    三版未决数:[2,1],重开历史版:[1,2],当前目标与正文一致:4,服务拒绝:4,拒绝原因:'REVISION_CONFLICT',
    仅反例阻断保存框:true,临时拒绝已解除:4,反例保存框:0,反例写入:0,反例新增计量:0,正常导出版本:3,
    正常导出选址计数:3,重开选址计数:0}))
  return true
}
