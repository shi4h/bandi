import {agentRoles,dispatchRoles,proposalBody,resolveRole,taskTitle,type AgentStart,type AgentTask,type ProposalBody} from '../shared/agent'
import {deskIntent} from '../shared/personalDesk'
import {redactSecrets} from './redaction'

/** 检查 text（已移除项目名的原话 string）是否是没有版本的同意表述，返回 boolean。 */
export function approvalText(text:string) {
  return /^(?:确认|同意)(?:当前)?(?:方案|执行|开发)?[。！!]*$/.test(text)
}

/** 从 text（string，用户原话）识别个人材料操作，返回 boolean。项目产品需求仍交给项目分析。 */
export function personalRequest(text:string) {
  if(deskIntent(text))return true
  if(/开发|实现|功能|模块|接口|代码|页面|组件|脚本|测试/.test(text))return false
  return /(?:清理|整理|归类|分类|清空).{0,12}(?:桌面|下载目录|下载文件夹|个人文件|照片|相册)|(?:照片|相册|图片).{0,15}(?:做成|制作|生成|剪成).{0,8}(?:视频|短片|影片)|(?:制作|剪辑|生成).{0,10}(?:视频|短片|分镜)/.test(text)
}

/** 由 task（用户原话 string）、project（项目名 string）、role（本次点名）判定用途。
 * 只读问法优先，返回实际专业角色，写入角色仍需先经过方案确认。 */
export function projectIntent(task:string,project:string,role:AgentStart['role']) {
  const body=taskTitle(task,project)
  if(/(?:只读|只分析|只看|仅咨询|不改代码|不要修改|无需改动)/.test(body))return 'analysis'
  if(/(?:如何|为什么|能否|能不能|怎么|哪些|什么意思|是什么|请问|[?？]$|吗[。！]?$)/.test(body)&&
    !/(?:然后|之后|并|再)(?:请|帮我)?(?:修改|实现|开发|修复|新增|更新|重构|优化)/.test(body))return 'analysis'
  if(role!=='auto')return role
  const member=dispatchRoles.find(id=>body.startsWith('@'+agentRoles[id]+' '))
  if(member)return member
  if(/(?:新增|添加|修改|实现|开发|调整|重构|优化|修复)/.test(body)&&!/文档|README|说明书/i.test(body))return 'development'
  return resolveRole(body,'auto')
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

export const proposalInstructions='只读检查当前项目和已有实现，拟定需求方案。不要改文件、执行有副作用的命令或派发开发。'+
  '仅返回一个 JSON 对象，四项均为非空文本，各不超过 1200 字符：'+
  '{"goal":"用户目标","logic":"主要流程和处理逻辑","scope":"修改范围及边界","acceptance":"具体验收方法"}。'+
  '禁止设置执行参数、审批、工具指令、命令、目录或交付授权。后续补充优先于旧要求。'

/** 对 answer（string 完整模型回复）作严格解析，再对各字段脱敏。返回 ProposalBody，超限或伪造字段直接拒绝。 */
export function parseProposal(answer:string):ProposalBody {
  try {
    const raw=answer.trim().replace(/^```json\s*([\s\S]*?)\s*```$/i,'$1')
    const body=proposalBody.parse(JSON.parse(raw))
    return {goal:redactSecrets(body.goal),logic:redactSecrets(body.logic),scope:redactSecrets(body.scope),acceptance:redactSecrets(body.acceptance)}
  } catch {throw Error('方案内容缺失、超限或格式无效，请重新分析。')}
}
