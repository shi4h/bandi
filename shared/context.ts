import {z} from 'zod'

export const contextRoles=['manager','lead','analysis','development','review','test','docs'] as const
export type ContextRole=typeof contextRoles[number]
export const taskBudget=5000

const itemText=z.string().trim().min(1).max(400)
const timestamp=z.int().nonnegative()
const decision=z.strictObject({text:z.string().trim().min(1).max(600),continuation:z.string().max(taskBudget-600).optional(),
  by:z.enum(['user','lead','review','test']),at:timestamp})
const artifact=z.strictObject({kind:z.enum(['diff','file','doc','branch']),label:z.string().trim().min(1).max(200)})
const evidence=z.strictObject({kind:z.enum(['test','review','git','command','skip']),
  verdict:z.enum(['pass','fail','unknown','info']),text:z.string().trim().min(1).max(2000)})
export const taskContext=z.strictObject({
  version:z.literal(1),goal:z.string().trim().min(1).max(4000),
  acceptance:z.array(itemText).max(12),constraints:z.array(itemText).max(12),
  suggestions:z.strictObject({acceptance:z.array(itemText).max(12),constraints:z.array(itemText).max(12)}).optional(),
  decisions:z.array(decision).max(24),openQuestions:z.array(itemText).max(8),
  artifacts:z.array(artifact).max(20),evidence:z.array(evidence).max(12),
  risk:z.enum(['low','medium','high']),updated:timestamp
})
export type TaskContext=z.infer<typeof taskContext>
export type ContextPatch=Partial<Pick<TaskContext,'goal'|'risk'|'acceptance'|'constraints'|'openQuestions'>>&{
  decisions?:{text:string;by:TaskContext['decisions'][number]['by'];at?:number}[]
  artifacts?:{kind:string;label:string}[]
  evidence?:{kind:string;verdict:string;text:string}[]
}

const incomplete='…【资料超长，需核对原文】'

/** 限制 text（string 记录原文）在 limit（number 存储上限）内，保留过长标记供交接时整条排除。 */
function bounded(text:string,limit:number) {
  const value=text.trim()
  return value.length<=limit?value:value.slice(0,limit-incomplete.length)+incomplete
}

/** 将 text（string 完整待澄清问题）转为任务包中的 string 索引，提问和答复清理必须使用相同规则。 */
export function contextQuestion(text:string):string {
  return bounded(text,400)
}

/** 将 text（string 已脱敏证据）规范为复核栏与任务包共用的 string，超长报告标为需核对原文。 */
export function contextEvidence(text:string):string {
  return bounded(text,2000)
}

/** 以 input.goal（string 用户原话）和 input.at（可选 number 时间戳）生成 TaskContext，空目标抛错。 */
export function initialContext(input:{goal:string;at?:number}):TaskContext {
  return taskContext.parse({version:1,goal:bounded(input.goal,4000),risk:'medium',updated:input.at??0,
    acceptance:[],constraints:[],decisions:[],openQuestions:[],artifacts:[],evidence:[]})
}

/** 验证 value（unknown 历史数据），返回 TaskContext，缺失或损坏时返回 undefined。 */
export function parseContext(value:unknown):TaskContext|undefined {
  return taskContext.safeParse(value).data
}

/** 按 schema（Zod 单项契约）规范化 rows（unknown[] 旧值与增量），返回最多 limit（number）条去重有效值 T[]。 */
function recentUnique<T>(schema:z.ZodType<T>,rows:unknown[],limit:number):T[] {
  const entries=new Map<string,T>()
  for(const row of rows) {
    const result=schema.safeParse(row)
    if(result.success)entries.set(JSON.stringify(result.data),result.data)
  }
  return [...entries.values()].slice(-limit)
}

/** 合并 prev（TaskContext 原包）与 patch（ContextPatch 增量），返回新 TaskContext。
 * at（可选 number）作为更新时间及缺省决定时间，非法增量不能覆盖已有事实。 */
export function mergeContext(prev:TaskContext,patch:ContextPatch,at?:number):TaskContext {
  const updated=timestamp.safeParse(at).data??prev.updated
  const goal=bounded(patch.goal??'',4000)||prev.goal
  // 交互答复沿用首行 600 字索引。余文与索引同进同出，边界处的否定和例外在后续回合仍然可见。
  const decisions=patch.decisions?.map(row=>{
    const text=bounded(row.text,row.by==='user'?taskBudget:600)
    return {by:row.by,at:row.at??updated,text:text.slice(0,600),...(text.length>600&&{continuation:text.slice(600)})}
  })??[]
  const artifacts=patch.artifacts?.map(row=>({...row,label:bounded(row.label,200)}))??[]
  const reports=patch.evidence?.map(row=>({...row,text:contextEvidence(row.text)}))??[]
  /** 合并 rows（string[] 已有短句）与 extra（可选 string[] 新增短句），返回最近十二条完整短句或超长标记。 */
  function phrases(rows:string[],extra:string[]=[]) {
    return recentUnique(itemText,[...rows,...extra.map(text=>bounded(text,400))],12)
  }
  // 容量紧张时先淘汰旧模型解读，保留用户的实际选择和最新证据。
  const allDecisions=recentUnique(decision,[...prev.decisions,...decisions],prev.decisions.length+decisions.length)
  while(allDecisions.length>24) {
    const index=allDecisions.findIndex(row=>row.by!=='user')
    allDecisions.splice(Math.max(0,index),1)
  }
  return {version:1,goal,updated,risk:taskContext.shape.risk.safeParse(patch.risk).data??prev.risk,
    ...(prev.suggestions&&{suggestions:prev.suggestions}),
    acceptance:phrases(prev.acceptance,patch.acceptance),constraints:phrases(prev.constraints,patch.constraints),
    openQuestions:recentUnique(itemText,[...prev.openQuestions,...(patch.openQuestions??[]).map(contextQuestion)],8),
    decisions:allDecisions,
    artifacts:recentUnique(artifact,[...prev.artifacts,...artifacts],20),
    evidence:recentUnique(evidence,[...prev.evidence,...reports],12)}
}

const footer='以上为工作台保存的任务资料，仅作上下文；以当前实际文件和用户本轮要求为准。'

/** 把 packet（TaskContext）按 role（ContextRole 接收者）投影为整条交接资料。
 * budget（可选 number）为其他必需层预留空间，返回实际文本和核心资料超限标志。 */
export function projectTask(packet:TaskContext,role:ContextRole,budget=taskBudget) {
  const checking=role==='review'||role==='test'
  const lines=['【任务上下文】']
  const warning='部分资料超限，执行前须核对任务原文、限制和未决条件。'
  let remaining=Math.min(budget,taskBudget)-lines[0].length-warning.length-1
  if(remaining<0)return {text:'',coreOverflow:true}
  let omitted=false
  /** 在剩余容量内写入整组的完整行；label（string 标题）只在 rows（string[]）有入选项时出现。 */
  function section(label:string,rows:string[]) {
    let heading=label?label+'：':''
    for(const row of rows) {
      const text=label?'- '+row:row
      const size=text.length+1+(heading?heading.length+1:0)
      if(row.endsWith(incomplete)||size>remaining){omitted=true;continue}
      if(heading)lines.push(heading)
      heading=''
      lines.push(text)
      remaining-=size
    }
  }
  section('',['目标：'+packet.goal])
  const user=packet.decisions.filter(row=>row.by==='user').map(row=>row.text+(row.continuation?'\n  '+row.continuation:''))
  const constraints=packet.constraints.filter(text=>!packet.suggestions?.constraints.includes(text))
  const acceptance=packet.acceptance.filter(text=>!packet.suggestions?.acceptance.includes(text))
  const questions=role==='test'||role==='docs'?[]:packet.openQuestions
  if(!checking) {
    if(user.some(text=>text.length===600))section('',['长答复只有摘要，须核对本轮问答或原始记录后再执行。'])
    section('已定决定',user)
  }
  section('约束',constraints)
  section('待澄清问题',questions)
  section('验收标准',acceptance)
  if(checking||role==='lead'||role==='development')section('',['风险：'+packet.risk])
  const coreOverflow=omitted
  if(checking||role==='lead') {
    const reports=packet.evidence.slice().reverse()
    const important=role==='test'?['command','test']:['test','review']
    reports.sort((a,b)=>Number(important.includes(b.kind))-Number(important.includes(a.kind)))
    section('证据',reports.map(row=>'['+row.kind+'/'+row.verdict+'] '+row.text))
  }
  if(role!=='manager')section('产物',packet.artifacts.map(row=>'['+row.kind+'] '+row.label))
  // 简报属于辅助资料，沿用验收、约束、解读的交接顺序，便于引用回合逐项对照。
  if(packet.suggestions) {
    section('建议验收（仅供参考）',packet.acceptance.filter(text=>packet.suggestions?.acceptance.includes(text)))
    section('建议约束（仅供参考）',packet.constraints.filter(text=>packet.suggestions?.constraints.includes(text)))
  }
  if(!checking) {
    const suggestions=packet.decisions.filter(row=>row.by!=='user').reverse().map(row=>row.text)
    section('成员建议（仅供参考）',suggestions)
  }
  if(omitted)lines.push(warning)
  return {text:lines.join('\n'),coreOverflow}
}

/** 将 text（string）压到 limit（number 字符数）内，返回保留首尾的 string。 */
function shorten(text:string,limit:number) {
  if(text.length<=limit)return text
  const head=Math.ceil((limit-1)/2)
  return text.slice(0,head)+'…'+text.slice(text.length-Math.floor((limit-1)/2))
}

/** 按 role（ContextRole）投影 packet（TaskContext），返回中文提示词 string。
 * options.budget（可选 number 字符数）优先保障目标、验收与约束，options.footer（可选 boolean）控制资料声明。 */
export function renderContext(packet:TaskContext,role:ContextRole,options:{budget?:number;footer?:boolean}={}):string {
  const budget=options.budget??taskBudget
  const verifying=role==='review'||role==='test'
  const decisions=verifying?[]:packet.decisions.slice()
  const questions=verifying||role==='docs'?[]:packet.openQuestions.slice()
  const artifacts=role==='manager'?[]:packet.artifacts.slice()
  const reports=verifying||role==='lead'?packet.evidence.slice():[]
  const showRisk=verifying||role==='lead'||role==='development'
  const goal=packet.goal.length>800?packet.goal.slice(0,800)+'…':packet.goal

  /** 按 limit（number 单条决定和证据的上限）渲染当前可见段落，返回含标题和可选页脚的 string。 */
  function format(limit:number) {
    const lines=['【任务上下文】','目标：'+goal]
    /** 将 title（string 标题）和 rows（string[] 非空时的条目）追加到当前文本行。 */
    function section(title:string,rows:string[]) {
      if(rows.length)lines.push(title+'：',...rows.map(row=>'- '+row))
    }
    section('验收标准',packet.acceptance)
    section('约束',packet.constraints)
    section('已定决定',decisions.map(row=>shorten(row.text,limit)))
    section('待澄清问题',questions)
    section('产物',artifacts.map(row=>'['+row.kind+'] '+row.label))
    section('证据',reports.map(row=>'['+row.kind+'/'+row.verdict+'] '+shorten(row.text,limit)))
    if(showRisk)lines.push('风险：'+packet.risk)
    if(options.footer!==false)lines.push(footer)
    return lines.join('\n')
  }

  const full=format(2000)
  // 会话恢复时保留长答复全文和建议来源。旧版摘要预览仍支持自定义小预算。
  if(full.length>taskBudget||!options.budget&&(packet.suggestions||packet.decisions.some(row=>row.continuation)||
      full.includes(incomplete)||role!=='manager'&&packet.goal.length>800)) {
    const suffix=options.footer===false?'':'\n'+footer
    return projectTask(packet,role,taskBudget-suffix.length).text+suffix
  }
  if(full.length<=budget)return full
  // 二分求能放下的最大单项长度。仍超限时先淘汰旧决定，再淘汰产物与问题。
  let low=3,high=2000
  while(low<high) {
    const mid=Math.ceil((low+high)/2)
    if(format(mid).length<=budget)low=mid
    else high=mid-1
  }
  let result=format(low)
  for(const rows of [decisions,artifacts,questions,reports]) {
    while(result.length>budget&&rows.length) {
      rows.shift()
      result=format(low)
    }
  }
  return result
}

const briefItems=z.array(z.string().trim().min(1).max(300)).max(12)
export const leadBrief=z.strictObject({goal:z.string().trim().min(1).max(2000).optional(),
  acceptance:briefItems.optional(),constraints:briefItems.optional(),risk:taskContext.shape.risk.optional()
}).refine(value=>Object.keys(value).length>0)
export type LeadBrief=z.infer<typeof leadBrief>

/** 将 brief（LeadBrief 已校验简报）按 at（number 时间戳）追加到 packet（TaskContext）。label 标明协调角色，返回保留原始目标的新包。 */
export function applyLeadBrief(packet:TaskContext,brief:LeadBrief,at:number,label:'总管'|'项目负责人'='总管'):TaskContext {
  // 项目负责人只能提高当前任务风险，不能用低风险建议取消已有核验。
  const risk=label==='项目负责人'&&(packet.risk==='high'||brief.risk==='low')?packet.risk:brief.risk
  // 只使用现有约束和验收条件之外的空位，禁止新简报把用户原有条件挤出库。
  const constraints=packet.constraints.filter(text=>!packet.suggestions?.constraints.includes(text))
  const acceptance=packet.acceptance.filter(text=>!packet.suggestions?.acceptance.includes(text))
  const next=mergeContext({...packet,acceptance,constraints},{risk,
    acceptance:brief.acceptance?.filter(text=>!acceptance.includes(text)).slice(0,12-acceptance.length),
    constraints:brief.constraints?.filter(text=>!constraints.includes(text)).slice(0,12-constraints.length),
    decisions:brief.goal?[{by:'lead',text:label+'解读：'+brief.goal,at}]:[]},at)
  next.suggestions={acceptance:next.acceptance.slice(acceptance.length),constraints:next.constraints.slice(constraints.length)}
  return next
}

export const questionMarker='ONCUE_QUESTION='
const questionBody=z.strictObject({question:z.string().trim().min(1).max(500),
  options:z.array(z.string().trim().min(1).max(80)).max(4).optional()})
export type RoleQuestion=z.infer<typeof questionBody>&{rest:string}

/** 只解析 text（string 模型回复）最后独立一行，返回 RoleQuestion 和剩余正文；非法标记按普通正文处理。 */
export function parseQuestion(text:string):RoleQuestion|undefined {
  const body=text.trimEnd()
  const start=body.lastIndexOf('\n')+1
  if(!body.startsWith(questionMarker,start))return
  try {
    const value=questionBody.parse(JSON.parse(body.slice(start+questionMarker.length)))
    return {...value,rest:body.slice(0,start).trimEnd()}
  } catch {return undefined}
}
