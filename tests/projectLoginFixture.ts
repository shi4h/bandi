import type {DatabaseSync} from 'node:sqlite'
import type {AuthKey} from '../desktop/authContext'
import {bindLoginSample} from '../desktop/projectChange'
import {loginProposalInput} from '../desktop/projectCodex'
import {confirmRecordedChange,fresh,mapping,plan,plans,project,recordAuthChange,windowFor} from './authFixture'

/** 复用 W17 的 B 订单原要求，独立任职和单步计划只在本机确认，不绑定目录、不分配调用额度。 */
function orders(db:DatabaseSync) {
  const send=windowFor(db),root=send({op:'open'}).view!.scope
  const view=send({op:'project',scopeId:root.id,revision:root.revision,name:'B 订单',selection:[],
    botName:'小谭',engine:'Codex',skills:['项目跟进']}).view!
  const scopeId=view.scope.id,{submit,edit}=plans(send,scopeId)
  // 不使用 A 的窗口、任务或资源。B 的分页条件只留在本项目，不能成为 A 的第三方题目。
  const model=submit({kind:'new',scopeId,entry:'project',body:'B 订单修复分页'}).model!
  const form={...model.form,acceptance:'翻到第二页时保留筛选条件'}
  const checked=edit(model,{kind:'review',form}).model!
  const {taskId,version}=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
  if (!taskId||version!==1) throw Error('分页原任务未确认')
  return {scopeId,taskId,version}
}

/** 仅对新建隔离审批库确认 A 登录和 B 分页；先保存两项基线，返回尚未领取的 A 原步骤。 */
export function seedLoginProposal(db:DatabaseSync,home:string):AuthKey {
  fresh(db,home)
  const send=windowFor(db),{scopeId,resourceId}=project(send,home,'login')
  const task=plan(send,scopeId,resourceId,'login',loginProposalInput)
  const stepId=mapping(db,task).get('login')
  if (!stepId) throw Error('缺少登录表单原步骤')
  // 两次预算仅限 A 的首轮提议和补充接收；本处不派发，不产生原生或模拟启动事实。
  send({op:'queue',command:{kind:'capacity',expected:0,capacity:1}})
  send({op:'queue',command:{kind:'budget',...task,revision:0,amount:2}})
  const key={...task,stepId}
  const other=orders(db)
  // 旧夹具的模拟接收助手不在这条路径上。按同一草案调用真实分工服务，确认前由宿主再核查两项凭证。
  bindLoginSample(db,key,other,{
    record:()=>recordAuthChange(db,key),
    confirm:(id,verify)=>confirmRecordedChange(db,key,id,verify)
  })
  return {...key}
}
