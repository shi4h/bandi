import {nativeTools,nativeWindows} from './nativeMode'
import {questionEngine} from './admission'
import {containsWindowsPath} from '../shared/agent'
import type {CliEngine} from '../shared/local'
import type {Address,Records} from './records'
import {resolveSelection} from './sources'
import {projectContext} from './projectContext'

type Target=Address & Partial<{revision:number; permission:number; skillRevision:number}>
type State=ReturnType<Records['locate']>

/** 核对界面预览时的修订、任职及能力版本。原草稿待核实或内容为空时不读取文件。 */
function validate(state:State,target:Target):CliEngine {
  for (const key of ['revision','permission','skillRevision'] as const) {
    if (target[key]!==undefined && target[key]!==state[key]) throw Error('REVISION_CONFLICT')
  }
  if (state.pending) throw Error('OUTCOME_UNKNOWN')
  // 旧库用同一任职授予个人只读权限。问答角色由服务按聊天选择，不能由窗口指定或借此更换任务权限。
  if (!state.draft.body.trim()) throw Error('EMPTY_INPUT')
  if (state.skill!=='organize') throw Error('CAPABILITY_UNVERIFIED')
  const engine=questionEngine.safeParse(state.target.engine)
  if (!engine.success) throw Error('CAPABILITY_UNVERIFIED')
  return engine.data
}

/** 按个人范围和聊天重新装配本地输入。返回值含选区正文，仅供服务使用，不等同于已获发送许可。 */
export function prepareInput(records:Records,address:Target) {
  // locate 无参会打开主会话；问答必须显式指定归属，不允许此默认行为。
  if (!address?.scopeId || !address.chatId) throw Error('SCOPE_DENIED')
  const state=records.locate(address)
  const engine=validate(state,address)
  // 未注册本机分工时，未知引擎或指定模型必须保稿，不许忽略原目标继续用中转。校验早于任何资料读取。
  if(!records.personalDefault&&(engine==='Gemini'||state.target.role||state.target.model||state.project))
    throw Error('CAPABILITY_UNVERIFIED')
  // Windows 的项目授权只来自系统选框。草稿中粘贴的本机位置不能被当作一般问题转送给模型。
  if(nativeWindows&&containsWindowsPath(state.draft.body))throw Error('PROJECT_LOCAL_ONLY')
  if(state.project&&(!nativeTools||!records.projects))throw Error('PROJECT_LOCAL_ONLY')
  const sources=records.sources.saved(state).map(resolveSelection)
  const project=state.project?projectContext(state.project,state.draft.body):undefined
  // 文件读取不持数据库锁。若读取期间任职失效或草稿变动，整份作废而非混入其他版本。
  const latest=records.locate(address)
  if (validate(latest,state)!==engine || latest.draft.body!==state.draft.body || latest.title!==state.title) throw Error('REVISION_CONFLICT')
  const {scopeId,chatId,revision,botId,permission,skill,skillRevision}=state
  // 仅本机项目附带目录内相对路径与本题选段，不附带目录身份或其他聊天的内容。
  const role=records.personalDefault && (state.project||state.title==='主会话')?
    {questionRole:state.target.role??'general' as const,requestedModel:state.target.model}:{}
  // 只有当前已绑定的强隔离对话携带本地限制。保持普通题投影不变，策略不传给引擎或工具。
  if(latest.isolation!==state.isolation)throw Error('REVISION_CONFLICT')
  const constraint=state.isolation==='system'?{requireSystemIsolation:true as const}:{}
  return {scopeId,chatId,revision,botId,permission,skill,skillRevision,engine,question:state.draft.body,sources,...role,...constraint,
    ...(project?{project}:{})} as const
}

// 只有专门核实用户选择的问答入口可附加一条确认版本。原回答、时间与编号只用于本地核验。
export type PreparedInput=ReturnType<typeof prepareInput>&{
  memory?:{id:string;revision:number;attemptId:string;decidedAt:number;kind:string;body:string}
}
