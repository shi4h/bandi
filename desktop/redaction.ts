import {createHash} from 'node:crypto'
import type {Job} from '../shared/agent'
import type {TaskContext} from '../shared/context'
import {classifyRisk,documentPath} from '../shared/risk'
import type {VerificationState} from '../shared/verification'

/** 统一遮盖 text（原始资料 string）中的常见凭据，返回不限长字符串。
 * keepLines（boolean）用于源码选段，保留跨行 Bearer 中的换行，保证引用行号可回查。 */
function redact(text:string,keepLines:boolean) {
  return text.replace(/\b(?:Bearer\s+|sk-|gh[pousr]_)[A-Za-z0-9._-]{12,}/gi,
    value=>'[已隐藏]'+(keepLines?value.replace(/[^\n]/g,''):''))
    .replace(/(https?:\/\/)[^\s/]+@/gi,'$1[已隐藏]@')
}

/** 遮盖 text（原始资料字符串）里的常见凭据，返回不限长字符串，供按字段投影使用。 */
export function redactSecrets(text:string) {
  return redact(text,false)
}

/** 对 text（完整参考文件 string）保留行号并脱敏，返回可用于定位和截取的正文。 */
export function redactReference(text:string) {
  return redact(text,true)
}

/** 按 max（字符预算）保留 text（字符串）开头，返回截断结果。 */
export function clip(text:string,max:number) {
  return text.slice(0,max)
}

/** 对 text（展示或交接资料）先遮盖再按 max（默认 64000 字符）截断，返回安全展示串。 */
export function display(text:string,max=64000) {
  return clip(redactSecrets(text),max)
}

/** 逐字段投影 packet（可选历史任务包），返回脱敏副本，避免预算截断切断旧凭据前缀。 */
export function redactContext(packet?:TaskContext):TaskContext|undefined {
  if(!packet)return
  return {...packet,goal:redactSecrets(packet.goal),acceptance:packet.acceptance.map(redactSecrets),
    constraints:packet.constraints.map(redactSecrets),openQuestions:packet.openQuestions.map(redactSecrets),
    decisions:packet.decisions.map(row=>({...row,text:redactSecrets(row.text)})),
    evidence:packet.evidence.map(row=>({...row,text:redactSecrets(row.text)})),
    artifacts:packet.artifacts.map(row=>({...row,label:redactSecrets(row.label)}))}
}

/** 将 path（已解码的相对路径 string）投影为可保存的路径标识。仅对含凭据的路径保留稳定摘要及文档类型。 */
function riskPath(path:string) {
  if(redactSecrets(path)===path)return path
  return '[已隐藏]'+createHash('sha256').update(path).digest('hex')+(documentPath.exec(path)?.[0]??'')
}

/** 合并 state（验证快照）和 paths（本次原始路径 string[]），按 diff（差异文本）及 auth（可选授权）核对高风险。
 * 同一路径跨快照只算一次。原始路径仅在本次分级中使用，返回的验证快照最多含 16 个脱敏标识。 */
export function observeRiskFiles(state:VerificationState,paths:string[],diff:string,auth?:Job['authorization']):VerificationState {
  const seen=new Map<string,string>()
  let incompleteDiff=state.incompleteDiff
  for(const path of [...state.files,...paths]) {
    if(seen.size>=16)break
    if(path.length>4096){incompleteDiff=true;continue}
    seen.set(riskPath(path),path)
  }
  const observed=classifyRisk({files:[...seen.values()],diff,auth})
  return {...state,files:[...seen.keys()],incompleteDiff,...(observed.risk==='high'?observed:{})}
}

/** 为旧 job（历史回合 Job）生成安全的展示和写回副本，保留旧库缺失路径时的复验语义。 */
export function redactJobRisk(job:Job):Job {
  const state=job.verification
  // 正常回合已经在采集时脱敏，列表刷新和进度写回无需再次对长差异进行分级。
  const files=Array.isArray(state?.files)?state.files:[]
  const prior=Array.isArray(job.riskFiles)?job.riskFiles:[]
  if(![...files,...prior].some(path=>typeof path==='string'&&redactSecrets(path)!==path))return job
  const riskFiles=job.riskFiles?.map(riskPath)
  if(!state||!Array.isArray(state.files))return {...job,riskFiles}
  return {...job,riskFiles,verification:observeRiskFiles(state,prior,job.diff,job.authorization)}
}
