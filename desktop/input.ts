import {questionEngine} from './admission'
import type {CliEngine} from '../shared/local'
import type {Address,Records} from './records'
import {resolveSelection} from './sources'
import {projectContext} from './projectContext'
import {containsWindowsPath} from './workbenchPlatform'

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
  if(containsWindowsPath(state.draft.body))throw Error('PROJECT_PATH')
  if(state.project&&!records.personalDefault)throw Error('PROJECT_LOCAL_ONLY')
  const sources=records.sources.saved(state).map(resolveSelection)
  const project=state.project?projectContext(state.project,state.draft.body):undefined
  // 文件读取不持数据库锁。若读取期间任职失效或草稿变动，整份作废而非混入其他版本。
  const latest=records.locate(address)
  if (validate(latest,state)!==engine || latest.draft.body!==state.draft.body || latest.title!==state.title) throw Error('REVISION_CONFLICT')
  const {scopeId,chatId,revision,botId,permission,skill,skillRevision}=state
  // 仅本机项目附带目录内相对路径与本题选段，不附带目录身份或其他聊天的内容。
  const role=records.personalDefault && (state.project||state.title==='主会话')?
    {questionRole:state.target.role??'general' as const,requestedModel:state.target.model}:{}
  return {scopeId,chatId,revision,botId,permission,skill,skillRevision,engine,question:state.draft.body,sources,...role,
    ...(project?{project}:{})} as const
}

export type PreparedInput=ReturnType<typeof prepareInput>
