import type {MessageBoxSyncOptions} from 'electron'
import type {ExitDrafts} from '../shared/exit'
import type {ExitImpact} from './exitImpact'

type Report={edits?:ExitDrafts,terminals:number,impact?:ExitImpact,unsettled:boolean}
const labels:Record<Exclude<keyof ExitDrafts,'submitting'>,string>={
  personal:'个人草稿',organization:'项目草稿',document:'文档与意见',plan:'分工编辑',
  reply:'任务回复',queue:'队列草稿',decision:'待提交决定'
}

/** 仅使用原窗口的分类计数。页面损坏、超时或刷新时明确提示未能核实，不能推断本窗没有编辑。 */
function editsOf(edits?:ExitDrafts){
  const name='主窗口'
  if (!edits) return [name+'的未保存内容无法核实，离开可能丢失编辑。']
  const fields=(Object.keys(labels) as (keyof typeof labels)[]).filter(key=>edits[key])
  const result=fields.length?[name+'未保存 · '+fields.map(key=>labels[key]+' '+edits[key]).join('，')]:[]
  // 发送的受理记录可能在服务端，而本窗仍未收到回执。不能把它算成一次额外执行。
  if (edits.submitting) result.push(name+'有 '+edits.submitting+' 项请求尚未收到受理回执，重开请先核对原请求。')
  return result
}

/** 分开解释会话、队列、待决定和操作。一次回合可能等待同一项授权，跨类别相加会夸大工作数。 */
function describe(report:Report){
  const {impact,terminals,edits,unsettled}=report
  const title:string[]=[],detail:string[]=[]
  if (terminals) title.push('还有 '+terminals+' 个手动终端未结束。')
  // 退出必须查工作。服务失联时明确提示未知，不能按空清单静默退出。
  if (!impact) title.push('本地服务未能核实未完成工作。')
  if (impact) {
    const {reserved,running,stopping,unknown,queued,paused,decisions,approvals,operations,unknownOperations}=impact
    const rounds=reserved+running+stopping+unknown,actions=approvals+operations+unknownOperations
    // 回合与操作分别给出最近状态。停止请求绝不等同于停止回执。
    if (rounds||actions) title.push('还有 '+rounds+' 个任务回合未结束或待核实，'+actions+' 项操作待处理或待核实。')
    if (rounds) detail.push('回合 · 已预留 '+reserved+'，运行中 '+running+'，停止中 '+stopping+'，待核实 '+unknown)
    if (queued||paused) detail.push('队列 · 排队 '+queued+'，暂停 '+paused)
    if (actions) detail.push('操作 · 待授权 '+approvals+'，已批准待结果 '+operations+'，待核实 '+unknownOperations)
    // 个人导出与项目操作依据不同，未收到写入回执不能提示成功。
    if (impact.exports) detail.push('文档导出待核实 '+impact.exports)
    if (decisions) detail.push('其他待处理事项 '+decisions)
  }
  detail.push(...editsOf(edits))
  if (unsettled) detail.push('还有本机请求未返回，请先核对原记录。')
  return {title,detail}
}

/** 构造一次可取消的原生决定。只有同时核实工作台编辑、工作和终端都无风险时才允许静默关闭。 */
export function exitPrompt(report:Report):MessageBoxSyncOptions|undefined {
  const {terminals,edits,impact}=report
  const {title,detail}=describe(report)
  if(!title.length&&!detail.length)return
  if(!title.length) title.push('退出前请核对未完成的事项。')
  if(terminals)detail.push('确认后将结束这些手动终端并等待退出回执。')
  // 受理回执迟到时，正文可能已经保存。只在有本地编辑时提醒丢失，申报失败已在对应窗口单独说明。
  if(edits&&Object.entries(edits).some(([key,n])=>key!=='submitting'&&n>0))
    detail.push('关闭后未保存的文字可能丢失。')
  // 退出后必须重查未消费的许可，避免重开时重复发起操作。
  if(!impact||impact.approvals||impact.operations) detail.push('退出会使未使用的许可失效。')
  detail.push('退出后工作不保证继续。重开时请先核对待核实结果，不会自动重跑。')
  return {type:'warning',title:'关闭工作空间',message:title.join(''),detail:detail.join('\n'),
    buttons:['取消',terminals?'结束终端并关闭':'仍然退出'],defaultId:0,cancelId:0,noLink:true}
}
