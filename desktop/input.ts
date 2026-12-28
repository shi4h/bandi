import {engineName} from './admission'
import type {Address,Records} from './records'
import {resolveSelection} from './sources'

type Target=Address & Partial<{revision:number; permission:number; skillRevision:number}>
type State=ReturnType<Records['locate']>

/** 核对界面预览时的修订、任职及能力版本。原草稿待核实或内容为空时不读取文件。 */
function validate(state:State,target:Target):Exclude<State['draft']['engine'],''> {
  for (const key of ['revision','permission','skillRevision'] as const) {
    if (target[key]!==undefined && target[key]!==state[key]) throw Error('REVISION_CONFLICT')
  }
  if (state.pending) throw Error('OUTCOME_UNKNOWN')
  // 只接受资料整理的现有输入边界，不能因配置失效自动换一个目标。
  if (!state.draft.body.trim()) throw Error('EMPTY_INPUT')
  if (state.skill!=='organize') throw Error('CAPABILITY_UNVERIFIED')
  const engine=engineName.safeParse(state.draft.engine||state.defaultEngine)
  if (!engine.success) throw Error('CAPABILITY_UNVERIFIED')
  return engine.data
}

/** 按个人范围和聊天重新装配本地输入。返回值含选区正文，仅供服务使用，不等同于已获发送许可。 */
export function prepareInput(records:Records,address:Target) {
  // locate 无参会打开主会话；问答必须显式指定归属，不允许此默认行为。
  if (!address?.scopeId || !address.chatId) throw Error('SCOPE_DENIED')
  const state=records.locate(address)
  const engine=validate(state,address)
  const sources=records.sources.saved(state).map(resolveSelection)
  // 文件读取不持数据库锁。若读取期间任职失效或草稿变动，整份作废而非混入其他版本。
  const latest=records.locate(address)
  if (validate(latest,state)!==engine || latest.draft.body!==state.draft.body) throw Error('REVISION_CONFLICT')
  const {scopeId,chatId,revision,botId,permission,skill,skillRevision}=state
  // 严格枚举字段，不携带草稿之外的历史、记忆、文件路径或其他聊天标题。
  return {scopeId,chatId,revision,botId,permission,skill,skillRevision,engine,question:state.draft.body,sources} as const
}

export type PreparedInput=ReturnType<typeof prepareInput>
