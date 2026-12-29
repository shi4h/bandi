import {containsWindowsPath,type AgentCommand,type AgentPolicy,type AgentStart} from '../shared/agent'

/** 验证 Windows 项目保存或重新读到的 policy。编辑、定时派发和外部工具不属于原审批，拒绝整个变更，不默默降权执行。 */
export function checkWindowsPolicy(policy:AgentPolicy) {
  if(policy.permission==='edit'||policy.mcp||policy.interval!=='off'||policy.schedule||policy.fixes!==0)
    throw Error('当前工作台仅支持只读或逐次确认，不允许自动返修、定时执行或外接工具。')
}

/** 在读项目或保存原稿前按 command 核权。body 是本次选中的原文，禁止将本机目录地址随任务或补充发往引擎。 */
export function checkWindowsCommand(command:AgentCommand,body:string) {
  if(command.kind==='save')checkWindowsPolicy(command.policy)
  if(command.kind==='start')checkWindowsStart(command,body)
  // 即使绕过界面调用主进程，追加和选树命令也不得扩大原授权。
  if(command.kind==='steer'&&containsWindowsPath(body))throw Error('请移除本机路径后再追加要求。')
  if(command.kind==='file'&&command.tree)throw Error('请通过添加项目选择当前检出目录。')
}

/** 直接发送、总管另行派发时均对 start 与原始 question 执行同样的限制。目录只能由系统选框关联。 */
export function checkWindowsStart(start:AgentStart,question:string) {
  // 个人引用无权带入项目、资料、独立工作树或点名角色。旧页面混合两个目标时必须保稿。
  if(start.replyTo&&(start.project!=='manager'||start.reference||start.taskId||start.fresh||start.engine||start.role!=='auto'))
    throw Error('接着问只能用于同一总管对话，请移除引用或切回主会话。')
  if(start.project==='draft'||start.worktree||start.tree||containsWindowsPath(question))
    throw Error('请先通过添加项目选择目录，并从要求中移除本机路径。')
  // 已确认任务保留本机上下文。临时线程无法在下一轮压缩或续接，不能新开一轮冒充已续接。
  if(question.trim()==='/compact')throw Error('当前平台只开启临时会话，不能压缩其他线程。')
  if(start.permission==='edit')throw Error('当前工作台需要逐次确认操作。')
}
