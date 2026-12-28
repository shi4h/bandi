import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {fingerprint} from './queueRecords'
import {exportExample,exportHeader,type ReviewTest} from './reviewChecks'

export type ReviewFile={
  repo:'前端'|'服务',base:string,name:'导出模板.csv'|'字段约定.csv'|'空房间号用例.csv',hash:string
}
type Binding={
  scopeId:string,taskId:string,planVersion:number,version:number,developerId:string,reviewerId:string,
  sourceStamp:string,testStamp:string,test:ReviewTest
}
type ExportInput={kind:'export',files:ReviewFile[],patch:string,agreement:string,caseText?:string}
export type ReviewInput=Binding&(ExportInput|{kind:'login',minutes:5|10})
export type ReviewReceipt={
  sessionId:string,receiptId:string,inputStamp:string,at:string,passed:boolean,conclusion:string,
  unverified:string[],seen:string[],stamp:string,native?:ProjectOpinion
}

// 只允许固定差异、指定文件版本及本地检查器可能产生的短观察。拒绝把程序参数、原会话、旧许可或正文夹入摘要字段。
const patch='@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话'
const id=z.uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),instant=z.iso.datetime()
const links=z.strictObject({session:digest,turn:digest,installation:digest})
  .refine(value=>new Set(Object.values(value)).size===3)
// 真实回包没有提交或验收能力。摘要只用于核对独立会话来源，禁止附带账号、原生标识或正文。
export const projectOpinion=z.strictObject({
  attemptId:id,status:z.literal('candidate'),columns:z.boolean(),empty:z.boolean(),links
})
type ProjectOpinion=z.infer<typeof projectOpinion>
type Identity={sessionId:string,receiptId:string,at:string}
const file=z.strictObject({repo:z.enum(['前端','服务']),base:z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  name:z.enum(['导出模板.csv','字段约定.csv','空房间号用例.csv']),hash:digest})
const check=z.strictObject({
  name:z.enum(['columns','empty','login','wrong','before','expiry','after','resend']),passed:z.boolean(),
  observed:z.string().regex(/^(?:字段顺序正确|字段顺序不符|房间列保留空值，电话仍在第三列|空房间号对应的电话列错位|(?:错误输入|第 (?:0|299|300|301|599|600|601) 秒)(?:可登录|被拒绝)|重发后旧码(?:失效|仍有效)，新码(?:可登录|被拒绝))$/)
})
const test=z.strictObject({attemptId:id,startedAt:instant,finishedAt:instant,source:z.enum(['approved','memory']),
  checks:z.array(check).min(1).max(6)})
const binding={scopeId:id,taskId:id,planVersion:z.int().positive(),version:z.int().positive(),
  developerId:id,reviewerId:id,sourceStamp:digest,testStamp:digest,test}
const accepted=z.discriminatedUnion('kind',[
  z.strictObject({...binding,kind:z.literal('export'),files:z.array(file).min(2).max(3),
    patch:z.literal(patch),agreement:z.literal(exportHeader),caseText:z.literal(exportExample).optional()}),
  z.strictObject({...binding,kind:z.literal('login'),minutes:z.union([z.literal(5),z.literal(10)])})
])

/** 限定仓库和文件一一对应。新增用例只能随前端同一基线交付，不能用服务仓同名文件或其他文本替代。 */
function checkFiles(data:Binding&ExportInput){
  const template=data.files.find(row=>row.repo==='前端'&&row.name==='导出模板.csv')
  const contract=data.files.find(row=>row.repo==='服务'&&row.name==='字段约定.csv')
  if(!template||!contract)throw Error('SCOPE_DENIED')
  // 首版只核对列顺序。取新基线后允许显式运行内存列检查，不能借此代替退回后新增的空值用例。
  if(data.version===1){
    if(data.files.length!==2||data.caseText!==undefined)throw Error('SCOPE_DENIED')
    return
  }
  // 文件版本由来源服务按身份、时间和内容采集。仅在同仓基准下核对指定样本，不能用文本摘要替换该版本。
  const sample=data.files.find(row=>row.repo==='前端'&&row.name==='空房间号用例.csv')
  if(!sample||sample.base!==template.base||!data.caseText)throw Error('REVISION_CONFLICT')
}

/** 从服务整理的单任务白名单创建独立收件副本。验证失败只返回固定错误，不把意外字段或原值带回调用方。 */
function receive(input:ReviewInput):ReviewInput{
  const result=accepted.safeParse(input)
  if(!result.success)throw Error('INVALID_REQUEST')
  const data=structuredClone(result.data)
  if(data.developerId===data.reviewerId)throw Error('SCOPE_DENIED')
  // 需求、差异或测试指向旧版时不得沿用。测试未发起或时间无法核实时也不能作出复核结论。
  if(data.sourceStamp!==data.testStamp||Date.parse(data.test.startedAt)>Date.parse(data.test.finishedAt)||
    Date.parse(data.test.finishedAt)>Date.now())throw Error('REVISION_CONFLICT')
  if(data.kind==='export')checkFiles(data)
  return data
}

/** 复核者按固定断言独立检查原观察、断言名和实际通过标记，不重新运行测试，也不补齐缺少的结果。 */
function matches(test:ReviewTest,expected:Record<string,string>):boolean{
  const names=Object.keys(expected)
  if(test.checks.length!==names.length)return false
  return names.every(name=>test.checks.some(check=>check.name===name&&check.passed&&check.observed===expected[name]))
}

/** 只对本轮选入的两仓版本及明确差异给出结论。首版实测与本版样本检查单列，不能推断正式导出程序可用。 */
function reviewExport(data:Binding&ExportInput){
  const expected:Record<string,string>={columns:'字段顺序正确'}
  if(data.version>1)expected.empty='房间列保留空值，电话仍在第三列'
  const permitted=data.version===1||data.test.source==='memory'
  const passed=permitted&&matches(data.test,expected)
  // 清单展示短标识供核对，实际收件印记使用完整提交号、内容版本、差异、测试及任务归属。
  const seen=data.files.map(row=>row.repo+' · '+row.name+' · 基线 '+row.base.slice(0,10)+' · 文件 '+row.hash.slice(0,10))
  seen.push('差异与服务约定 · '+data.agreement)
  const unverified=['未运行实际导出程序，未覆盖其他模块。']
  if(data.version===1)unverified.push('本版未运行空房间号用例。')
  // 一次成功的列顺序检查不足以关闭第二条意见。失败、漏项或旧输出均要求本版重新核对。
  const summary=data.version===1?'列顺序与服务约定一致。':'列顺序一致，虚构空房间号用例保留空列和电话位置。'
  const conclusion=passed?summary:'本版测试缺项、结果不符或来源不适用，请核对实际回执。'
  return {passed,conclusion,seen,unverified}
}

/** 对照选定需求逐条查既有登录观察。十分钟项目规则不随本任务变化，旧版边界即使全部通过也不能证明五分钟。 */
function reviewLogin(minutes:5|10,test:ReviewTest){
  const [before,boundary,after]=minutes===5?[299,300,301]:[599,600,601]
  const passed=test.source==='memory'&&matches(test,{
    login:'第 0 秒可登录',wrong:'错误输入被拒绝',before:'第 '+before+' 秒可登录',
    expiry:'第 '+boundary+' 秒被拒绝',after:'第 '+after+' 秒被拒绝',resend:'重发后旧码失效，新码可登录'
  })
  // 模拟模型只使用虚构经过秒数。不得据此宣称真实短信投递、账号登录或系统时钟行为已验证。
  const seen=['本任务模拟验证码 · '+minutes+' 分钟','项目默认 10 分钟，本次未修改']
  const unverified=['未验证真实短信发送、送达或实际账号登录。']
  const conclusion=passed?'本机模拟登录满 '+minutes+' 分钟失效，重发后旧码失效。':'本版模拟登录缺少匹配的到期或重发证据。'
  return {passed,conclusion,seen,unverified}
}

/** 汇总本次实际收件与复核判断，不继承前次会话状态，不替交付人提交成果或替用户作验收决定。 */
function assess(data:ReviewInput){
  const result=data.kind==='export'?reviewExport(data):reviewLogin(data.minutes,data.test)
  const {test}=data
  const method=test.source==='approved'?'工作台固定程序':'本机内存用例'
  result.seen.push(method+' · '+test.attemptId.slice(0,8)+' · '+test.checks.map(row=>row.observed).join('、'))
  return result
}

/** 服务领取成功后调用一次，给独立离线模拟会话分配新身份。持久化和并发去重由服务在原任务版本上完成。 */
export function runReviewSession(input:ReviewInput):ReviewReceipt{
  const data=receive(input)
  const sessionId=randomUUID(),inputStamp=fingerprint(data)
  const result=assess(data)
  const row={sessionId,receiptId:randomUUID(),inputStamp,at:new Date().toISOString(),...result}
  return {...row,stamp:fingerprint(row)}
}

/** 只在同一份获准输入、回执身份、时序和本版复核结论均匹配时返回真。摘要用于对账，不代替原服务的持久记录。 */
export function verifyReviewReceipt(input:ReviewInput,receipt:ReviewReceipt):boolean{
  try{
    const data=receive(input)
    const {sessionId,receiptId,at}=receipt
    if(!id.safeParse(sessionId).success||!id.safeParse(receiptId).success||!instant.safeParse(at).success)return false
    // 会话和回执必须独立生成。旧尝试、本版测试前的回执或未来时间都不能给当前版本背书。
    if(new Set([sessionId,receiptId,data.test.attemptId]).size!==3||
      Date.parse(at)<Date.parse(data.test.finishedAt)||Date.parse(at)>Date.now())return false
    const row={sessionId,receiptId,inputStamp:fingerprint(data),at,...assess(data)}
    return row.passed&&isDeepStrictEqual(receipt,{...row,stamp:fingerprint(row)})
  }catch{return false}
}

/** 仅从受控适配器的独立双肯定意见整理二版收件。输入和时间来自本机原件，禁止用模拟评估补出意见。 */
export function projectReceipt(input:ReviewInput,opinion:ProjectOpinion,identity:Identity):ReviewReceipt {
  const data=receive(input),native=projectOpinion.parse(opinion)
  const {sessionId,receiptId,at}=identity
  if (data.kind!=='export'||data.version!==2||data.test.source!=='memory'||!native.columns||!native.empty)
    throw Error('REVISION_CONFLICT')
  // 本机有两份通过观察仅是准入条件，必须另有原生会话、原尝试与本次独立收件凭证。
  if (!matches(data.test,{columns:'字段顺序正确',empty:'房间列保留空值，电话仍在第三列'})||
      !id.safeParse(sessionId).success||!id.safeParse(receiptId).success||
      new Set([sessionId,receiptId,native.attemptId,data.test.attemptId]).size!==4) throw Error('REVISION_CONFLICT')
  if (!instant.safeParse(at).success||Date.parse(at)<Date.parse(data.test.finishedAt)||Date.parse(at)>Date.now())
    throw Error('REVISION_CONFLICT')
  // 完整来源摘要只留在本机封存记录，窗口只展示两项结论、复核范围和局限。
  const seen=['获准的导出首行差异与服务端字段约定。','虚构空房间号用例与本版两项本机检查观察。']
  const unverified=['未运行实际导出程序，未覆盖其他模块。']
  // 回执会留在已验收版本。把待办写入固定结论会在验收后仍提示未核对，当前进度只由两条决定和阶段展示。
  const conclusion='Antigravity 已独立核对列顺序与空房间号用例。'
  const row={sessionId,receiptId,at,inputStamp:fingerprint(data),passed:true,conclusion,seen,unverified,native}
  return {...row,stamp:fingerprint(row)}
}

/** 用原队列尝试和本机会话重新核验独立收件。缺原生关联或被替换为模拟结论时一律拒绝，不自行复算通过。 */
export function verifyProjectReceipt(input:ReviewInput,receipt:ReviewReceipt,attemptId:string,threadId:string):boolean {
  try {
    if (!receipt.native||receipt.native.attemptId!==attemptId||receipt.sessionId!==threadId) return false
    return isDeepStrictEqual(receipt,projectReceipt(input,receipt.native,receipt))
  } catch {return false}
}
