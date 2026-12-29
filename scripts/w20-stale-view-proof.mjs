import {isDeepStrictEqual as same} from 'node:util'

/** 只接收二版补测前的固定观察值。模拟的是展示响应的送达，不能登记成服务首次收到旧测试或额外一次命令。 */
export function staleViewProof(value){
  const expected={模拟展示延迟:true,首版实测项:1,只读转交:1,二版后释放:1,同窗同任务:true,
    关重开交付面板:true,旧测试未沿用:true,二版待测项已通过:0,新增尝试:0,新增决定:0}
  if(!same(value,expected))throw Error('STALE_VIEW_PROOF')
  return true
}

/** 比对释放前后的同库账本和审批宿主计数。仅在一版原批准命令有效、二版已核第一条且仍无补测时返回本次增量。 */
export function viewFacts(before,after,wire){
  const {task,auth,calls}=before
  if(!same(before,after)||!same(calls,{写入:1,命令启动:1,命令正常退出:1})||
    !same([auth.允许,auth.拒绝,auth.已领取,auth.回执,auth.计量数,auth.模拟事件],[2,0,2,2,1,0]))
    throw Error('STALE_VIEW_COUNTS')
  // 凭证来自原尝试和本版取证。即使两次快照相同，也不能把错误任务或已复核的现场当作迟到未生效。
  if(task.分工版!==1||!task.负责人不变||!task.独立任职||task.尝试总数!==1||task.未结束!==0||
    task.复核次数!==0||task.版本.length!==2||!same(task.决定.map(row=>row.动作),['准备','退回','准备','核对01']))
    throw Error('STALE_VIEW_ORDER')
  const [old,current]=task.版本
  // 原批准后态、测试类型及尝试绑定需全部吻合。不能仅凭显示了一行“通过”认领首版实际结果。
  if(old.版!==1||old.阶段!=='已退回'||!old.决定||!old.原操作?.原写入回执及后态一致||!old.尝试绑定||
    old.测试来源!=='工作台固定命令'||old.测试项!==1||!same(old.测试观察,[{通过:true,观察:'字段顺序正确'}]))
    throw Error('STALE_VIEW_ORIGINAL')
  // 未补测时连未通过的测试记录也不应存在；避免按“成功数为零”掩盖错误落账。
  if(current.版!==2||current.阶段!=='未测试'||!same(current.意见核对,['01'])||current.测试项!==0||
    !same(current.测试观察,[])||[current.测试,current.测试开始,current.测试来源,current.尝试绑定,
      current.复核,current.提交,current.决定].some(item=>item!==null))throw Error('STALE_VIEW_UNTESTED')
  const value={模拟展示延迟:true,首版实测项:old.测试项,只读转交:wire.forwarded,二版后释放:wire.released,
    同窗同任务:wire.bound,关重开交付面板:true,旧测试未沿用:true,二版待测项已通过:current.测试项,
    新增尝试:after.task.尝试总数-task.尝试总数,新增决定:after.task.决定.length-task.决定.length}
  staleViewProof(value)
  return value
}
