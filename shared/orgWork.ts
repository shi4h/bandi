/** 组织页只展示当前范围内的步骤及处置依据。许可编号、输入和执行记录均留在服务内。 */
export type WorkView = {
  id:string
  title:string
  postId:string
  status:'等待中'|'执行中'|'已完成'|'已暂停'|'待核实'|'已撤回'
  reason:string
  canWithdraw:boolean
  approvalExpired:boolean
}
