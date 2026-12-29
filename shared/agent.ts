import {z} from 'zod'

/** 检查 text（草稿）是否提及 name（项目名）。英文名仅匹配完整单词，避免短名称误选工作目录。 */
export function mentionsProject(text:string,name:string) {
  const literal=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  return new RegExp('(?:^|[^a-z0-9_-])'+literal+'(?=$|[^a-z0-9_-])','i').test(text)
}

/** Windows 主会话缺少明确目标时返回空编号。matched 只含用户点名的项目，previous 只供明确的追问使用。
 * 若仅因为有一份历史或唯一项目就默认派发，普通聊天会误建任务并外发无关文件。同名项目须另行点选。 */
export function requestedProject({body,matched,previous,fallback}:{body:string;matched:string[];previous?:string;fallback:string}) {
  if(matched.length)return matched.length===1?matched[0]:''
  if(fallback)return fallback
  return /^(继续|接着|然后|下一步|刚才的任务|上一个任务)/.test(body)?previous??'':''
}

type NearbyJob=Pick<Job,'id'|'origin'|'project'|'taskId'|'tree'|'scheduled'|'manager'|'state'>
/** 仅供 Windows 推断主会话的上一项。newest 是当前页从新到旧的回合，tasks 为按最新进展排序的任务。
 * 先找本人紧邻的记录再判断归属。若先跳过总管，“然后再简短些”会绕过刚收到的答复、误发给旧项目。 */
export function adjacentTask({newest,tasks,chatId,recentProject}:{
  newest:NearbyJob[];tasks:AgentTask[];chatId:string;recentProject:string
}) {
  const last=newest.find(job=>job.origin===chatId&&!job.scheduled)
  if(!last||last.manager||!last.taskId||last.tree||last.state!=='ended'&&last.state!=='running')return
  // 受理回执可能先于轮询抵达。总管的目标号就是主会话号，旧项目快照仍在时也不准回退。
  if(recentProject&&recentProject!==last.project)return
  const latest=tasks.find(task=>task.project===last.project&&!task.tree)
  if(latest&&!latest.closed&&latest.id===last.taskId&&latest.latest===last.id)return last
}

export const cliEngines=['Codex','Antigravity','Gemini'] as const
export const permissions={read:'分析',ask:'开发 · 按需确认',edit:'自主 · 工作区可写'}
export const agentRoles={lead:'总管',analysis:'需求分析',development:'主力开发',review:'代码审核',test:'测试验证',docs:'文档整理'}
export const modelRoute=z.strictObject({engine:z.enum(['',...cliEngines]),
  model:z.string().trim().max(100).regex(/^(?:[A-Za-z0-9][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*)?$/)})
  .refine(route=>!!route.engine||!route.model)
export const agentPolicy=z.strictObject({
  permission:z.enum(['read','ask','edit']),memory:z.string().max(6000),review:z.boolean(),test:z.boolean(),
  fixes:z.int().min(0).max(2),interval:z.enum(['off','hourly','daily']),schedule:z.string().trim().max(2000),
  skill:z.string().max(2000),mcp:z.boolean()
})
export type AgentPolicy=z.infer<typeof agentPolicy>
export const defaultPolicy:AgentPolicy={permission:'ask',memory:'',review:false,test:false,fixes:1,interval:'off',schedule:'',skill:'',mcp:false}
const project=z.uuid(),job=z.uuid()
export const agentCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('list'),project:project.optional(),taskId:job.optional(),before:z.number().int().optional(),summary:z.boolean().optional()}),
  z.strictObject({kind:z.literal('finish'),project,taskId:job,latest:job,closed:z.boolean()}),
  z.strictObject({kind:z.literal('dispatch'),job,assignment:z.uuid()}),
  z.strictObject({kind:z.literal('save'),project,policy:agentPolicy}),
  z.strictObject({kind:z.literal('start'),project:z.union([project,z.literal('draft'),z.literal('manager')]),role:z.enum(['auto','analysis','development','review','test','docs']),
    // 只传本人点击的本机回合编号。聊天正文及其权限由服务重新核对，页面不能传入替换后的答复。
    replyTo:job.optional(),questionOnly:z.literal(true).optional(),reference:project.optional(),tree:job.optional(),taskId:job.optional(),fresh:z.boolean(),worktree:z.boolean(),engine:z.enum(['',...cliEngines]),
    permission:agentPolicy.shape.permission,review:z.boolean(),test:z.boolean()}),
  z.strictObject({kind:z.literal('stop'),job}),
  z.strictObject({kind:z.literal('steer'),job}),
  z.strictObject({kind:z.literal('answer'),job,approval:z.uuid(),value:z.string().max(5000)}),
  z.strictObject({kind:z.literal('file'),project,tree:job.optional(),path:z.string().min(1).max(4096)})
])
export type AgentCommand=z.infer<typeof agentCommand>
export type AgentStart=Extract<AgentCommand,{kind:'start'}>
type Engine=typeof cliEngines[number]
export type TurnChoice={role:AgentStart['role'];engine?:Engine;review?:Engine;test?:Engine}
export type Step={id:string;title:string;detail?:string;state:'active'|'done'|'failed'|'pending'}
export type Approval={id:string;title:string;detail:string;options:string[];input?:boolean}
export type Assignment={id:string;project:string;name:string;request:string;started?:boolean;phase?:string;result?:string}
export type ProjectSummary={project:string;name:string;count:number;question?:string;phase?:string;result?:string}
// 控制回执只保存核验结果，不把原生线程号、会话号或本次登录标识写到页面和记录中。
export type StopReceipt={query:'active'|'unknown'|'unavailable';end:'interrupted'|'cancelled'|'completed'|'unknown'}
export type Job={id:string;taskId?:string;project:string;name:string;origin:string;created:number;question:string;role:string;
  manager?:boolean;replyTo?:string;stopReceipt?:StopReceipt;assignments?:Assignment[];
  meter?:{state:'waiting'|'held'|'submitted'|'started'|'ended'|'notStarted'|'unknown';
    submittedAt?:string;startedAt?:string;firstAt?:string;endedAt?:string}
  engine:string;model:string;state:'running'|'ended'|'failed'|'stopped'|'interrupted'|'attention';phase:string;
  output:string;steps:Step[];diff:string;approvals:Approval[];tokens?:number;tokensIncomplete?:boolean;cwd:string;tree?:string;treeIdentity?:string;git?:string;error?:string;scheduled?:boolean}
export type AgentTask={id:string;project:string;title:string;tree?:string;choice?:TurnChoice;latest:string;rounds:number;
  status:string;phase:string;closed:boolean}
export type AgentView={jobs:Job[];replyable?:string;tasks?:AgentTask[];taskId?:string;project?:string;policy?:AgentPolicy;next?:number;busy:string[];summary?:ProjectSummary[];stack?:string[];older?:number;total:number;tokens?:number;tokensIncomplete?:boolean}
export type AgentReply={view?:AgentView;error?:string;file?:string;accepted?:boolean;target?:string;project?:string}

/** 从 text（string，需求）开头移除 project（string，可选项目名），返回用于识别任务的正文。 */
function afterProject(text:string,project?:string) {
  const body=text.trim()
  if(!project||!body.toLowerCase().startsWith(project.toLowerCase()))return body
  const rest=body.slice(project.length)
  return /^[\s:：，,]/.test(rest)?rest.replace(/^[\s:：，,]+/,''):body
}

/** 从 text（string，已去掉目录的需求）和 project（可选项目名）识别显式新任务，返回任务正文或 undefined。 */
export function newTaskBody(text:string,project?:string) {
  return /^(?:新任务|新建任务|另开任务|开启新任务|\/new)(?:[\s:：，,]+|$)([\s\S]*)$/i.exec(afterProject(text,project))?.[1].trim()
}

/** 从 text（string，初始需求）提取列表标题，project（string）和分工已单独展示。原话始终随首轮保存。 */
export function taskTitle(text:string,project:string) {
  const body=afterProject(text,project).replace(/\s+/g,' ')
  const title=body.replace(/^(?:(?:请|这次|本次|用|使用|让|@|＠)*\s*(?:Antigravity|Gemini|Codex)\s*(?:进行|负责)?(?:代码)?(?:开发|审核|测试|审查|验证)[，,：:\s]+)+/i,'')
  return title||body
}

/** 从 task（string，用户原话，已去掉目录）识别任务点名。project（string，可选项目名）允许放在指令前。
 * 返回指定的客户端及可选验证分工、冲突提示或 undefined。只认指令句和 @ 点名，跳过引用、说明和否定句。 */
export function turnChoice(task:string,project?:string):TurnChoice|{error:string}|undefined {
  const text=afterProject(newTaskBody(task,project)??task,project)
  // 只在原文中匹配指令。避免说明文里的示例、引用内容和“不要再用 …”变成实际的客户端切换。
  const clauses=text.replace(/```[\s\S]*?(?:```|$)|“[^”]*”|"[^"\n]*"|`[^`\n]*`/g,'引文')
    .split(/[，,。；;\n]|然后|接着|(?<=开发|测试|验证|审核)再(?=让|用)/u)
  let choice:TurnChoice|undefined
  let implementation=false
  for(const clause of clauses) {
    const line=clause.trim()
    const instruction=line.replace(/^(?:(?:请|帮我|我想|我希望|这次需求|这次|本次|本轮|先|再|麻烦)\s*)+/,'')
    const match=/^(?:(使用|用|让|交给|指定|@|＠)\s*)?(antigravity|codex|gemini)(?![\w.-])\s*(.*)$/i.exec(instruction)
    if(!match) {
      if(/(?:修复|修改|实现|开发|新增|重构|写代码)/.test(line))implementation=true
      continue
    }
    if(!/^[@＠]/.test(match[1]??'')&&/(?:怎么|如何|为什么|什么区别|有什么|能否|吗[？?]?$|[？?]$)/.test(line))continue
    const engine=cliEngines.find(name=>name.toLowerCase()===match[2].toLowerCase())!
    const rest=match[3].replace(/^(?:(?:来|帮我|负责|进行|做|执行|一下|完成|代码)\s*)*/,'')
    let role:AgentStart['role']='auto'
    if(/^(?:审核|审查|复核|评审|review)/i.test(rest))role='review'
    else if(/^(?:测试|跑测试|验证)/.test(rest))role='test'
    else if(/^(?:分析|解释|看看|查看)/.test(rest))role='analysis'
    else if(/^(?:开发|实现|修复|修改|新增|重构|写代码|编程)/.test(rest))role='development'
    else if(/^(?:写文档|整理文档|更新文档)/.test(rest))role='docs'
    if(!match[1]&&role==='auto')continue
    if(!choice&&implementation&&(role==='review'||role==='test'))choice={role:'auto',[role]:engine}
    else if(!choice)choice={role,engine}
    else if((role==='review'||role==='test')&&choice.role!==role&&!choice[role])choice[role]=engine
    else return {error:'本次分工有重复，请分别写明由谁开发、测试或审核。'}
  }
  return choice
}

/** 将 choice（任务点名或冲突提示）转换为输入区可见的分工说明，返回 string。 */
export function turnHint(choice:NonNullable<ReturnType<typeof turnChoice>>) {
  if('error' in choice)return choice.error
  const parts=[choice.engine?(choice.role==='auto'?'处理':agentRoles[choice.role])+' · '+choice.engine:'自动分工']
  if(choice.test)parts.push('测试 · '+choice.test)
  if(choice.review)parts.push('审核 · '+choice.review)
  return parts.join('　→　')
}

/** 判断 Windows 草稿 body 中是否可能有本机绝对路径，返回值只用于阻止投递，不解析目录、不访问磁盘。
 * 盘符和文件地址可能紧接中文，网络共享和根路径还需区分网址、相对源码名与 /compact 指令。 */
export function containsWindowsPath(body:string):boolean {
  // Windows 必须经系统选框登记目录。直接套用 Finder 规则会把盘符和共享目录当作普通问题发给模型。
  if(/(?:(?:^|[^a-z0-9_])[a-z]:[\\/]|file:[\\/]|\\\\|%[^%\r\n]+%[\\/]|~[\\/])/i.test(body))return true
  // 兼顾正斜杠共享目录、根相对路径及从其他平台粘贴的完整路径，不把 URL 协议或项目内相对路径当作本机目录。
  return /(?:^|[\s"'“‘(\[{（，。；：=])(?:\\(?!\s)|\/\/[^\s/]|\/[^\s/]+\/)|\p{Script=Han}\/\/[^\s/]/u.test(body)
}

/** 识别主会话正文 body（string）中的本机目录，返回目录与余下任务、歧义提示或 undefined。
 * 只解析用户输入，不访问磁盘。路径可使用引号或 Finder 转义空格。 */
export function folderRequest(body:string):{path:string;task:string}|{error:string}|undefined {
  const text=body.trim()
  if(!text||text.startsWith('```'))return
  // 先按引号或词边界分段，避免把网址中间的 /Users/ 当成本机文件夹。
  const tokens=/"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|“[^”\n]+”|(?:\\ |[^\s，。！？、：；,;<>"'`“”()（）])+/gu
  let request:{path:string;task:string}|undefined
  for(const [word] of text.matchAll(tokens)) {
    const token=word.replace(/^[\p{Script=Han}]+(?=\/Users\/|\/Volumes\/|~\/)/u,'')
    const raw=/^["'`“]/.test(token)?token.slice(1,-1):token
    if(!/^(?:file:\/\/|~)?\/(?!\/)/.test(raw)||!raw.slice(1).includes('/'))continue
    if(request)return {error:'检测到多个目录，请只写一个执行目录，其他项目可在「参考项目」中选择。'}
    let path=raw.replaceAll('\\ ',' ')
    if(path.startsWith('file:///')) {
      try {path=decodeURIComponent(path.slice(7))}catch {return {error:'文件夹地址编码无效，请重新粘贴路径。'}}
    }
    const task=text.replace(token,' ').trim().replace(/^[，,:：。\s]+|[，,:：。\s]+$/g,'')
    request={path:path.replace(/\/+$/,''),task:task||'请阅读项目，介绍主要功能、技术栈和入口。'}
  }
  return request
}

/** 为 question（用户原话）选择单个执行角色。mode（显式用途）优先，写入和外发仍受本次权限约束。 */
export function resolveRole(question:string,mode:AgentStart['role']):Exclude<AgentStart['role'],'auto'> {
  if(mode!=='auto')return mode
  if(/^(?:帮我|请|先|再|给我|\s)*(?:审核|审查|review|复核)/i.test(question))return 'review'
  if(/^(?:帮我|请|先|再|\s)*(?:执行测试|运行测试|跑测试|测试一下)/.test(question))return 'test'
  if(/(?:写|更新|整理|生成)(?:一份|一下)?(?:文档|README|说明书)/i.test(question))return 'docs'
  if(/(?:分析|介绍|做什么|怎么用|如何使用|解释|看一下|看看|查看)/.test(question)&&!/(?:修改|实现|改造|修复|推送|提交|开发|新增|添加|删除|更新|调整|重构|优化|适配)/.test(question))return 'analysis'
  return 'development'
}
