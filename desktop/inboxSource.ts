import type {InboxInfo,InboxTarget} from '../shared/inbox'

// 内部决定号和失效依据只供本机服务生成不透明引用。返回窗口时逐字段投影，不暴露原始回执、输入或审批凭据。
export type InboxSource=InboxInfo&{
  decision:string,revision:string,target:InboxTarget,displayRevision?:number
  // 只有原步骤附带明确交接证据时才区分等外部与等用户，不从标题或一般排队推断。
  briefWait?:'external'|'user'
  // 交付来自整版核对，即使定位到某一条队列回合，也不能只凭该步骤权限展示整项事实。
  wholeTask?:true
}
