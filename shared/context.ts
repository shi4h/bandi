import {z} from 'zod'

export const contextRoles=['manager','lead','analysis','development','review','test','docs'] as const
export type ContextRole=typeof contextRoles[number]

const itemText=z.string().trim().min(1).max(400)
const timestamp=z.int().nonnegative()
const decision=z.strictObject({text:z.string().trim().min(1).max(600),by:z.enum(['user','lead','review','test']),at:timestamp})
const artifact=z.strictObject({kind:z.enum(['diff','file','doc','branch']),label:z.string().trim().min(1).max(200)})
const evidence=z.strictObject({kind:z.enum(['test','review','git','command','skip']),
  verdict:z.enum(['pass','fail','unknown','info']),text:z.string().trim().min(1).max(2000)})
export const taskContext=z.strictObject({
  version:z.literal(1),goal:z.string().trim().min(1).max(4000),
  acceptance:z.array(itemText).max(12),constraints:z.array(itemText).max(12),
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

/** 以 input.goal（string 用户原话）和 input.at（可选 number 时间戳）生成 TaskContext，空目标抛错。 */
export function initialContext(input:{goal:string;at?:number}):TaskContext {
  return taskContext.parse({version:1,goal:input.goal.trim().slice(0,4000),risk:'medium',updated:input.at??0,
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
  const goal=patch.goal?.trim().slice(0,4000).trim()||prev.goal
  const decisions=patch.decisions?.map(row=>({...row,text:row.text.trim().slice(0,600),at:row.at??updated}))??[]
  const artifacts=patch.artifacts?.map(row=>({...row,label:row.label.trim().slice(0,200)}))??[]
  const reports=patch.evidence?.map(row=>({...row,text:row.text.trim().slice(0,2000)}))??[]
  /** 合并 rows（string[] 已有短句）与 extra（可选 string[] 新增短句），按 limit（number）保留最近的 string[]。 */
  function phrases(rows:string[],extra:string[]=[],limit=12) {
    return recentUnique(itemText,[...rows,...extra.map(text=>text.trim().slice(0,400))],limit)
  }
  return {version:1,goal,updated,risk:taskContext.shape.risk.safeParse(patch.risk).data??prev.risk,
    acceptance:phrases(prev.acceptance,patch.acceptance),constraints:phrases(prev.constraints,patch.constraints),
    openQuestions:phrases(prev.openQuestions,patch.openQuestions,8),
    decisions:recentUnique(decision,[...prev.decisions,...decisions],24),
    artifacts:recentUnique(artifact,[...prev.artifacts,...artifacts],20),
    evidence:recentUnique(evidence,[...prev.evidence,...reports],12)}
}

const footer='以上为工作台保存的任务资料，仅作上下文；以当前实际文件和用户本轮要求为准。'

/** 将 text（string）压到 limit（number 字符数）内，返回保留首尾的 string。 */
function shorten(text:string,limit:number) {
  if(text.length<=limit)return text
  const head=Math.ceil((limit-1)/2)
  return text.slice(0,head)+'…'+text.slice(text.length-Math.floor((limit-1)/2))
}

/** 按 role（ContextRole）投影 packet（TaskContext），返回中文提示词 string。
 * options.budget（可选 number 字符数）优先保障目标、验收与约束，options.footer（可选 boolean）控制资料声明。 */
export function renderContext(packet:TaskContext,role:ContextRole,options:{budget?:number;footer?:boolean}={}):string {
  const budget=options.budget??6000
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

/** 将 brief（LeadBrief 已校验简报）按 at（number 时间戳）追加到 packet（TaskContext），返回保留原始目标的新包。 */
export function applyLeadBrief(packet:TaskContext,brief:LeadBrief,at:number):TaskContext {
  return mergeContext(packet,{acceptance:brief.acceptance,constraints:brief.constraints,risk:brief.risk,
    decisions:brief.goal?[{by:'lead',text:'总管解读：'+brief.goal,at}]:[]},at)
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
