import {z} from 'zod'

// edit 是已有项目的工作区写入档，不能把历史选择迁移成自动审批或完全访问。
export const agentPermission=z.enum(['read','ask','edit','auto','full','own'])
export type ExecutionPermission=z.infer<typeof agentPermission>
export const permissions:Record<ExecutionPermission,string>={
  read:'分析',ask:'开发 · 按需确认',edit:'自主 · 工作区可写',auto:'自动执行',full:'完全访问',own:'跟随智能体配置'
}
export const permissionHelp:Record<ExecutionPermission,string>={
  read:'只读分析，不批准写入或提权请求。',
  ask:'写入和命令按需确认。可在操作申请中只信任当前任务。',
  edit:'Codex 可在工作区内写入，额外权限仍询问。其他客户端沿用原生审批。',
  auto:'Codex 在工作区内执行并由客户端自动审核提权请求。Gemini 自动编辑，Antigravity 保留沙箱；仍需许可的操作可按任务授权。',
  full:'Codex 请求无沙箱执行；Gemini 和 Antigravity 自动允许可识别且支持单次授权的工具。智能体可能访问项目外文件、联网，或直接提交、推送和删除。仅用于可信项目。',
  own:'使用客户端自身的权限配置，可能等同于完全访问。客户端仍可要求确认。'
}

/** 项目是上限，本轮只能收紧。原生配置的实际权限未知，不能与任何托管档互相转换。 */
export function limitPermission(project:ExecutionPermission,requested:ExecutionPermission):ExecutionPermission {
  if(project===requested)return project
  if(project==='read'||requested==='read')return 'read'
  if(project==='own'||requested==='own'||project==='ask'||requested==='ask')return 'ask'
  if(project==='edit'||requested==='edit')return 'edit'
  return 'auto'
}

/** 只轮换该项目已准许的档位，不因点击普通按钮跨入新的信任范围。 */
export function availablePermissions(project:ExecutionPermission) {
  return agentPermission.options.filter(mode=>limitPermission(project,mode)===mode)
}

/** 完全访问和原生配置都可能不经宿主确认就执行命令。 */
export function needsTrust(mode:ExecutionPermission):mode is 'full'|'own' {
  return mode==='full'||mode==='own'
}

export const allowTaskTools='本任务始终允许工具'
export const taskToolNotice='本任务的开发、测试和返修可直接执行命令和改文件，可能访问项目外资源、删除文件、提交或推送。仅在当前工作台和工作目录复用授权，可随时撤销。'
