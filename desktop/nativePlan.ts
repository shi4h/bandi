import {randomUUID} from 'node:crypto'
import {taskTitle,turnChoice,type TurnChoice} from '../shared/agent'
import type {PlanContext,PlanForm,PlanStep} from '../shared/planRules'
import {PlanRuleError} from './planRules'

type Skill=PlanStep['skill']
type Engine=PlanStep['override']
type Member=PlanContext['posts'][number]
type Proposed={skill:Skill;engine:Engine;title:string;input:string;parent?:PlanStep;independent?:boolean}
const skills:Record<TurnChoice['role'],Skill>={
  auto:'项目跟进',analysis:'需求分析',development:'代码开发',test:'测试验证',review:'代码复核',docs:'资料整理'
}

/** 点名的执行者、建议的角色和原提议人彼此独立。先按能力找在任成员，复核时排除实际开发者。 */
function assign(context:PlanContext,preferred:Member,suggestion:Proposed) {
  const {skill,engine,parent,independent}=suggestion
  const previous=context.posts.find(post=>post.id===parent?.postId)
  const options=context.posts.filter(post=>post.skills.includes(skill)&&(!independent||post.botId!==previous?.botId))
  const selected=options.find(p=>p.engine===engine)??options.find(p=>p.id===preferred.id)??options[0]
  // 缺能力或缺独立执行者时保留原建议并显示待选，不能把开发悄悄降级为普通文字。
  const executor=selected??preferred
  const step:PlanStep={key:randomUUID(),title:suggestion.title.slice(0,160),input:suggestion.input,
    postId:executor.id,skill,override:engine,resourceIds:[],dependsOn:parent?[parent.key]:[],
    independent:!!independent,requiresDelivery:true}
  return step
}

/** 从本段已选目标的原话生成可编辑建议。不会选中目录、读取其他项目、签发许可或直接执行。 */
export function suggestPlan(context:PlanContext,initial:PlanForm,preferred:Member):PlanForm {
  const {goal}=initial
  if(!goal.trim())return initial
  const choice=turnChoice(goal,context.scope.name)
  if(choice&&'error' in choice)throw new PlanRuleError(choice.error)
  if(choice?.engine==='Gemini'||choice?.test==='Gemini'||choice?.review==='Gemini')
    throw new PlanRuleError('项目队列仅支持本机 Codex 和 Antigravity，请调整点名后再核对。')
  const engine=choice?.engine??''
  // 仅明确开发指令且目标为项目时建议修改原件，普通问答和个人清单保持文字工作。
  const wantsCode=context.scope.kind==='project'&&
    (choice?.role==='development'||choice?.review&&/(?:开发|修复|修改|实现|重构)/.test(goal))
  const implied=wantsCode?'代码开发':choice?.role&&choice.role!=='auto'?skills[choice.role]:undefined
  const skill=implied??(preferred.skills.includes('项目跟进')?'项目跟进':preferred.skills[0])
  const title=taskTitle(goal,context.scope.name)||'完成本次要求'
  const first=assign(context,preferred,{skill,engine,title,input:goal})
  const steps=[first]
  // 只有用户提到测试或独立审核才添加该项，命令测试仍需针对真实命令另行授权。
  if(choice?.test)steps.push(assign(context,preferred,{skill:'测试验证',engine:choice.test,title:'核对测试范围与结果',
    input:'根据确认的要求列出测试覆盖和未验证项，不把建议当作已执行的测试。',parent:first}))
  if(choice?.review)steps.push(assign(context,preferred,{skill:'代码复核',engine:choice.review,title:'独立复核',
    input:'按验收条件独立复核，列明证据、问题及仍待验证的部分。',parent:first,independent:true}))
  return {...initial,steps}
}
