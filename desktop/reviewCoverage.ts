import {createHash} from 'node:crypto'
import type {CallTrace,Job} from '../shared/agent'
import {editionPath,type EditionFile} from '../shared/workbenchDelivery'
import {deliveryChanges} from './deliveryPreparation'
import {fingerprint} from './queueRecords'

export const reviewEvidenceLabel='\n本轮验证资料（仅供核对）：'

/** 与交付取证的 git hash-object --no-filters 对齐，按 UTF-8 字节数计算普通文件对象号。 */
export function reviewBlob(text:string) {
  return createHash('sha1').update('blob '+Buffer.byteLength(text)+'\0').update(text).digest('hex')
}

/** 只有审核实际收到的补丁能还原完整新文件时才可免读。局部上下文不能借用 index 中声明的对象号。 */
function snapshot(patch:string) {
  let text='',included=false
  for(const line of patch.slice(patch.indexOf('\n@@ ')+1).split('\n')) {
    if(line==='\\ No newline at end of file'&&included)text=text.slice(0,-1)
    included=line.startsWith(' ')||line.startsWith('+')
    if(included)text+=line.slice(1)+'\n'
  }
  return reviewBlob(text)
}

export function reviewBinding(job:Job,trace:CallTrace,material:string) {
  return fingerprint([job.project,job.taskId,job.id,job.tree,job.attempt,job.confirmedPlan,trace.id,material,trace.prompt])
}

/** 仅核对本次增量。保留件沿用原版来源复验。封版时以宿主反向应用补丁取得的完整对象号为准。 */
export function reviewCovered(job:Job,trace:CallTrace,material?:string,files?:EditionFile[]) {
  if(!material||trace.attempt!==job.attempt||trace.truncated||trace.stage==='资料补审'||trace.permission!=='read')return false
  try {
    const binding=reviewBinding(job,trace,material)
    if(trace.reviewSnapshot!==undefined&&trace.reviewSnapshot!==binding)return false
    // 旧调用没有独审摘要，只能从宿主归档的实际输入核对完整差异。
    const label=trace.prompt.lastIndexOf(reviewEvidenceLabel)
    const evidence=trace.prompt.slice(label+reviewEvidenceLabel.length).split('\n',1)[0]
    const sent=label>=0&&JSON.parse(evidence).diff===job.diff
    return deliveryChanges(job.diff,true).every(({path,patch,blob})=>{
      const expected=files?files.find(file=>editionPath(file)===path)?.after:blob
      if(!expected||files&&expected.length!==40)return false
      if(sent&&snapshot(patch).startsWith(expected))return true
      const file=fingerprint([binding,path])
      return trace.reviewSnapshot===binding&&trace.reviewReads?.some(row=>row.file===file&&row.blob.startsWith(expected))
    })
  } catch {return false}
}
