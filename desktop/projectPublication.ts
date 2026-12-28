import type {DatabaseSync} from 'node:sqlite'
import {isIsolatedProject} from './queueState'

type Target={scope:string,taskId:string,baseVersion:number,draftId:string,original:string}
type Permit=Target&{verify:()=>boolean}

// 只在当前宿主的同步确认栈内存在。窗口请求、持久化信号和重开后的连接均拿不到这份许可。
const active=new WeakMap<DatabaseSync,Permit>()

/** 仅在 W17 原服务核实本次两笔原生凭证后开放一次指定草案发布。确认异常或未实际消费都撤销许可。 */
export function confirmProjectDraft<T>(db:DatabaseSync,permit:Permit,publish:()=>T):T {
  if (!isIsolatedProject(db)||db.isTransaction||active.has(db)) throw Error('SCOPE_DENIED')
  if (permit.verify()!==true) throw Error('OUTCOME_UNKNOWN')
  active.set(db,permit)
  try {
    // 只有分工入账事务中消费过本次许可才可返回；异步等待不得跨越原确认调用。
    const result=publish()
    if (result instanceof Promise||active.has(db)) throw Error('REVISION_CONFLICT')
    return result
  } finally {
    active.delete(db)
  }
}

/** 仅供计划发布事务使用。逐项匹配原任务、基线和原补充，锁内只重查数据库及本轮内存凭证，不碰文件或客户端。 */
export function consumeProjectDraft(db:DatabaseSync,target:Target) {
  const permit=active.get(db)
  if (!db.isTransaction||!permit||permit.scope!==target.scope||permit.taskId!==target.taskId||
      permit.baseVersion!==target.baseVersion||permit.draftId!==target.draftId||permit.original!==target.original)
    throw Error('SCOPE_DENIED')
  // 同一窗口重送、另一窗口抢答和核对期间发生的变化均不得凭一份接收事实重复发布。
  active.delete(db)
  if (permit.verify()!==true) throw Error('OUTCOME_UNKNOWN')
}
