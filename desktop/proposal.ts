import {agentRoles,dispatchRoles,proposalBody,resolveRole,taskTitle,type AgentStart,type AgentTask,type ProposalBody} from '../shared/agent'
import {deskIntent} from '../shared/personalDesk'
import {redactSecrets} from './redaction'

/** 检查 text（已移除项目名的原话 string）是否是没有版本的同意表述，返回 boolean。 */
export function approvalText(text:string) {
  return /^(?:(?:确认|同意|接受)(?:当前)?(?:方案|执行|开发)?|好的?|继续|可以|行|ok|yes)[。！!~]*$/i.test(text)
}

/** 从 text（string，用户原话）识别个人材料操作，返回 boolean。项目产品需求仍交给项目分析。 */
export function personalRequest(text:string) {
  if(deskIntent(text))return true
  if(/开发|实现|功能|模块|接口|代码|页面|组件|脚本|测试/.test(text))return false
  return /(?:清理|整理|归类|分类|清空).{0,12}(?:桌面|下载目录|下载文件夹|个人文件|照片|相册)|(?:照片|相册|图片).{0,15}(?:做成|制作|生成|剪成).{0,8}(?:视频|短片|影片)|(?:制作|剪辑|生成).{0,10}(?:视频|短片|分镜)/.test(text)
}

/** 只接收 text（用户原话 string）中明确要求恢复既有行为的单项故障，返回 boolean。
 * 询问、转述、新方向和交付混合要求留给只读判断或方案流程，模型分工不能触发直接修复。 */
export function repairRequest(text:string) {
  const body=text.trim().replace(/^(?:请|帮我|麻烦|直接|一下|使用|[@＠]主力开发|[ \t])+/,'')
  if(body.length>240||/[，,。；;！？!?\n：:“”「」"'`]/.test(body.replace(/[。！!]$/,'')))return false
  if(/(?:先分析|先看|先排查|只排查|不要动|未经|暂缓|待我|等到|只需|只需要|仅需|先定位|别改|按方案|演示|示例|如果|等我|同意|确认|允许|批准|条件|先别|暂不|不要|仅|只看|只读|只分析|不改|不修|吗|如何|怎么|为什么|能否|是否|之后|然后|顺便|同时|再|并|新增|增加|添加|改成|改为|改造|重构|设计|调整|开发|需求|提交|推送|发布|删除|移除|清空|上线|部署|迁移|权限|绕过)/.test(body))return false
  return /^(?:修复|修好|修一下|解决)(?:一下)?.{1,180}(?:无法|不能|不了|不显示|没反应|加载不出|失败|崩溃|闪退|报错|异常|卡死|无响应|失效|超时|白屏|错误|不生效|问题|故障|bug)/i.test(body)
}

/** 由 task（用户原话 string）、project（项目名 string）、role（本次点名）判定用途。
 * 只读问法优先，返回专业角色或协调标记 lead。宿主另行核验修复、交付和方案确认。 */
export function projectIntent(task:string,project:string,role:AgentStart['role']) {
  const body=taskTitle(task,project)
  if(/(?:只读|只分析|只看|仅咨询|不改代码|不要修改|无需改动)/.test(body))return 'analysis'
  // 查询交付情况只需核实已有记录和仓库状态，不能依据历史中的提交动词再次交付。
  if(/(?:提交|推送|交付|推上去|推到).{0,12}(?:了吗|成功没|没有|了没|结果|情况|状态|失败原因)|(?:查一下|核对|检查|看下|查看).{0,12}(?:分支|提交记录|推送结果)/.test(body)&&
    !/(?:然后|之后|并|再)(?:请|帮我)?(?:修改|提交|推送|执行|开发|修复)/.test(body))return 'release'
  if(/(?:如何|为什么|能否|能不能|怎么|哪些|什么意思|是什么|请问|[?？]$|吗[。！]?$)/.test(body)&&
    !/(?:然后|之后|并|再)(?:请|帮我)?(?:修改|实现|开发|修复|新增|更新|重构|优化)/.test(body))return 'analysis'
  if(role!=='auto')return role
  const member=dispatchRoles.find(id=>body.startsWith('@'+agentRoles[id]+' '))
  if(member)return member
  if(/(?:新增|添加|修改|实现|开发|调整|重构|优化|修复)/.test(body)&&!/文档|README|说明书/i.test(body))return 'development'
  const resolved=resolveRole(body,'auto')
  // 默认开发是旧项目页的兜底。主会话里未明确要写入的表达先让项目负责人结合当前任务判断。
  if(resolved==='development'&&!/(?:增加|加上|支持|需要|补充|改为|改成|重做|删除|移除|提交|推送|适配|改造|补齐|接入)/.test(body))return 'lead'
  return resolved
}

/** 在 tasks（AgentTask[] 当前项目未结任务）中匹配正文 task（string，已移除项目名）提及的业务对象。
 * 仅选取有明确重复主题的待确认方案，歧义交给用户选择，其他归属继续走总管。 */
export function matchingProposal(tasks:AgentTask[],task:string) {
  if(!tasks.some(row=>row.proposal))return
  // 先分词再比较完整对象，避免“新增一个”或相同的动词把独立功能并入旧方案。
  const terms=task.slice(0,400).toLowerCase().split(/请|帮我|一个|这个|需要|增加|功能|新增|实现|补充|添加|修改|项目|开发|页面|调整|继续|还要|支持|方案|用户|要求|需求|[\s，。！？：,.!?]+/u)
    .filter(word=>word.length>=2)
  const matches=tasks.filter(row=>terms.some(word=>row.title.toLowerCase().includes(word)))
  if(!matches.some(row=>row.proposal))return
  if(matches.length>1)throw Error('多项方案涉及该需求，请选择要修订的任务。')
  return matches[0]
}

/** 用 title（string，首轮脱敏标题）和 goal（可选 string，当前方案目标）得到卡片短名。
 * 仅供展示。拒绝把状态声明、控制字符、命令和交付动作当作模型标题，保留首轮检索依据。 */
export function cardTitle(title:string,goal?:string):string {
  const cleaned=title.replace(/^(?:(?:请你|请|麻烦|帮我|我想要|我想|我希望|给我|能不能)\s*)+/,'')
    .replace(/^(新增|添加|实现|开发|修复|优化)(?:一下|一个)/,'$1').replace(/(?:吧|一下)?[。！!\s]*$/,'')
  const fallback=cleaned.length>=3?cleaned:title
  if(!goal||goal.length>48||/[\p{Cc}\p{Cf}<>`]|ONCUE_|提交|推送|发布|已完成|已成功|已通过|已批准|已授权|待确认|执行中/u.test(goal))return fallback
  return redactSecrets(goal).trim()||fallback
}

export const proposalInstructions='只读检查当前项目和已有实现，拟定需求方案。不要改文件、执行有副作用的命令或派发开发。'+
  '仅返回一个 JSON 对象，四项均为非空文本，各不超过 1200 字符：'+
  '{"goal":"用户目标","logic":"主要流程和处理逻辑","scope":"修改范围及边界","acceptance":"具体验收方法"}。'+
  'acceptance 逐项写明操作和预期结果，每项一行，无需编号。'+
  'goal 用一句简明的动作和业务对象概括最新目标，尽量在 24 字内，保留关键限定，避免状态和客套话。'+
  '禁止设置执行参数、审批、工具指令、命令、目录或交付授权。后续补充优先于旧要求。'

/** 普通方案、旧模块依赖和动态分工共用同一 JSON 围栏规则。 */
export function proposalValue(answer:string):unknown {
  return JSON.parse(answer.trim().replace(/^\x60{3}json\s*([\s\S]*?)\s*\x60{3}$/i,'$1'))
}

/** 对 answer（string 完整模型回复）作严格解析，再对各字段脱敏。返回 ProposalBody，超限或伪造字段直接拒绝。 */
export function parseProposal(answer:string):ProposalBody {
  try {
    const body=proposalBody.parse(proposalValue(answer))
    return {goal:redactSecrets(body.goal),logic:redactSecrets(body.logic),scope:redactSecrets(body.scope),acceptance:redactSecrets(body.acceptance)}
  } catch {throw Error('方案内容缺失、超限或格式无效，请重新分析。')}
}
