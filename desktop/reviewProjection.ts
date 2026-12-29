import type {ReviewAction,ReviewDesk,ReviewEdition,ReviewIssue,ReviewRun} from '../shared/review'
import {fingerprint} from './queueRecords'
import type {ReviewBinding,Evidence} from './reviewRecords'
import type {CheckName,ReviewTest} from './reviewChecks'

const titles:Record<CheckName,string>={
  columns:'导出列顺序',empty:'空房间号',login:'正确输入',wrong:'错误输入',
  before:'到期前一秒',expiry:'恰好到期',after:'到期后一秒',resend:'重发与旧码失效'
}

/** 输出只含当前尝试的实际观察。未运行时不生成测试行，也不接受上一版的成功数作为缺省值。 */
function displayTest(test:ReviewTest):ReviewRun {
  const {attemptId,source,startedAt,finishedAt,checks}=test
  return {attemptId,source,startedAt,finishedAt,checks:checks.map(({name,passed,observed})=>({
    title:titles[name],passed,observed
  }))}
}

/** 回应、证据和用户核对分开记录。先核对列顺序也不能跳过两项测试与独立复核，文件变化后不得沿用原核对。 */
export function opinions(source:ReviewBinding,row:Evidence):ReviewIssue[] {
  if (source.kind!=='export'||row.version===1) return []
  const checked=row.stage!=='stale'&&row.session?.passed===true
  const result=(name:CheckName)=>!!row.test?.checks.some(check=>check.name===name&&check.passed)
  return [
    {item:'01',title:'核对电话与房间列顺序',reply:'模板首行已对照前端差异与服务端字段约定。',
      verified:checked&&result('columns'),resolvedAt:row.resolved['01']},
    {item:'02',title:'补充房间号为空的测试',
      reply:row.test?'已在本版运行虚构用例，见下方观察。':'用例已补，测试未运行。',
      verified:checked&&result('empty'),resolvedAt:row.resolved['02']}
  ]
}

/** 显示交接前将收到的内容和排除项。历史回执只列当时的观察和局限，不输出授权路径、聊天、终端或程序参数。 */
function display(source:ReviewBinding,row:Evidence):ReviewEdition {
  const {id,version,stage,stamp,createdAt,session,test,submittedAt,decidedAt,reason}=row
  const login=source.kind==='login'
  const files=row.snapshot?.repos.flatMap(repo=>repo.files.map(file=>({
    repo:repo.name,base:repo.head,checkout:repo.checkout,...file
  })))??[]
  const project=source.origin==='project'
  const inputs=login?['本任务模拟登录，验证码 5 分钟有效','正确与错误输入、过期边界、重发失效']:
    ['前端首行差异与服务端约定',...(project?[]:['两份检出及各自基线']),...(version>1?['虚构用户提供的空房间号用例']:[])]
  // 受控模式仅投递第二版两项观察，程序号、检出位置和版本摘要只留在宿主核对。
  inputs.push(test?(project?'本版测试观察摘要':'本版测试记录及实际观察'):'本版测试记录尚缺')
  // 已有的用户行参与本机文件校验，交给复核人的仅为指定首行差异。模拟登录绝不传送号码或短信。
  const excluded=login?['旧版结果、原会话、其他项目','真实账号、号码和短信服务']:
    ['开发会话、终端、其他项目','用户备注、未选文件与其他工作区改动']
  if (project) excluded.push('两仓位置、基线、文件标识和审批记录')
  const unverified=login?['未验证真实短信发送、送达或实际账号登录。']:
    ['未运行实际导出程序，未覆盖其他模块。',...(!test?.checks.some(check=>check.name==='empty')?['本版未运行空房间号用例。']:[])]
  const summary=login?'本次仅模拟登录。项目默认仍为 10 分钟。':
    '导出顺序调整为姓名、房间、电话。'+(version>1?'本版另核对空列和电话位置。':'本版只核对列顺序。')
  // 计算用的内部完整性摘要不发送给窗口；会话只读结论不能被用作用户已验收的标记。
  // 只有与本版尝试匹配的两项原生答复才显示引擎名。分工里选择了引擎本身不能证明它实际参与。
  const actual=project&&row.attemptId&&session?.native?.attemptId===row.attemptId&&
    session.native.columns===true&&session.native.empty===true
  const receipt=session&&{receiptId:session.receiptId,sessionId:session.sessionId,at:session.at,inputStamp:session.inputStamp,
    passed:session.passed,conclusion:session.conclusion,seen:session.seen,...(actual?{engine:'Antigravity' as const}:{})}
  // 变化原因随本次取证保留。待测试页已在顶部说明，之后转为可回看的事实，避免误导用户重复测试。
  const change=row.change&&stage!=='testing'?'重新取证原因　'+row.change:''
  return {id,version,stage,stamp,createdAt,summary:summary+change,files,inputs,excluded,unverified:session?.unverified??unverified,
    // 先核对时展示本版两份实际观察。原件变化则不再提供可用依据，保留历史决定时间。
    ...(row.columns&&stage!=='stale'?{columnCheck:{front:row.columns.front,agreement:row.columns.agreement}}:{}),
    issues:opinions(source,row),test:test&&displayTest(test),minutes:login?5:undefined,session:receipt,submittedAt,decidedAt,reason}
}

/** 十分钟的原测试仅供本人并排核对。没有旧版独立复核或验收事实，不产生可提交的当前版本。 */
function oldLogin(legacy:NonNullable<ReviewBinding['legacy']>):ReviewEdition {
  return {id:legacy.attemptId,version:legacy.version,stage:'stale',minutes:10,stamp:fingerprint(legacy),
    createdAt:legacy.test.startedAt,summary:'项目原规则为 10 分钟。旧结果不适用于本任务的 5 分钟要求。',
    files:[],inputs:['原版模拟登录与 10 分钟边界'],excluded:['本次复核、真实账号和短信服务'],
    unverified:['未验证真实短信发送、送达或实际账号登录。'],issues:[],test:displayTest(legacy.test)}
}

/** 根据当前动作列出下一步。只有受复核的必需项全被本人逐条核对后才显示提交，提交后再决定整版。 */
function actions(source:ReviewBinding,row:Evidence|undefined,proof:string):ReviewAction[] {
  if (!row) return proof?['prepare']:[]
  switch (row.stage) {
    // 只有本版列依据完整时先核对第一项。第二项仍只能在补测和独立复核后核对。
    case 'testing':return row.columns&&!row.resolved['01']?['resolve']:['test']
    // 首版本人要求补测，不能把本地初测当作已获准送给外部复核的完整材料。
    case 'ready':return source.origin==='project'&&row.version===1?['return']:['handoff']
    case 'reviewed':
      if (!row.session?.passed) return []
      return opinions(source,row).some(item=>!item.resolvedAt)?['resolve']:['submit']
    case 'submitted':return ['accept','return']
    case 'returned':return ['prepare']
    case 'stale':return ['rebase']
    case 'accepted':return []
  }
}

/** 交付页只给当前还需处理的提示。重新取证后的复测提示若沿用到已复核阶段，会把旧要求误作新动作。 */
function notice(row:Evidence|undefined,proof:string,project:boolean) {
  if (project&&!row&&proof) return '开发回合已核实。准备首版只核对本次写入与命令回执。'
  if (project&&row?.version===1&&row.stage==='ready') return '首版只测了列顺序。请退回原任务补测，首版内容不会外发。'
  if (project&&row?.stage==='testing'&&row.columns) return row.resolved['01']?
    '意见 01 已核对。请运行本版测试，独立复核通过后再核对意见 02。':
    '请先按本版两仓对照核对意见 01。整版仍须另行补测和独立复核。'
  // 原滚动区的提示在查看末尾测试时消失。把目标与权限留在当前版固定头部，历史和已交付版不再提示发送。
  if (project&&row?.version===2&&row.stage==='ready')
    return '用本机已登录的 Antigravity 只读复核下列虚构内容。无工具、无目录授权，可能计费。未提供系统级隔离。'
  if (!row) return proof?'准备首版会结束本次开发回合，原操作转为只读。':
    '请先在“调整导出模板”中分别核准写入和测试，等待两份实际回执。'
  if (row.stage==='stale') return '文件或基线已变化。原结论仅适用于旧版，请核对原件后重新取证。'
  if (row.stage==='accepted') return '已验收所示版本，后续文件变化不属于本次验收。'
  // 复测范围仅随本样本实际选入的用例变化。首版没有空房间号用例，不能要求或推断它已通过。
  if (row.stage!=='testing'||!row.change) return ''
  return row.change+(row.version===1?'请重新测试列顺序。':'请重新验证列顺序和空房间号，并重新核对两项意见。')
}

/** 在原窗口展示精确版本，核对号同时绑定全部证据、原任职与首次收件依据。相同决定只认这一版。 */
export function reviewPage(source:ReviewBinding,items:Evidence[],owner:string,proof='',block=''):ReviewDesk {
  const row=items.at(-1),versions=items.map(item=>display(source,item))
  if (source.legacy) versions.unshift(oldLogin(source.legacy))
  // 重开后两份审批回执仍可能完整，但原开发回合已待核实。撤回、冻结和名额不足也要撤下失效按钮。
  const available=block?[]:actions(source,row,proof)
  const stamp=fingerprint([owner,source,items,proof,available,block])
  // 执行受阻时优先解释原因，不展示当前无法操作的阶段要求。
  const {target,kind,taskTitle,owner:delivery,reviewerName:reviewer}=source
  const project=source.origin==='project'
  return {target,kind,taskTitle,owner:delivery,reviewer,stamp,notice:block||notice(row,proof,project),available,versions,
    ...(project?{project:true}:{})}
}
