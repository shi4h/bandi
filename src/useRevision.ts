import {useRef,useState} from 'react'
import type {TaskStatus} from '../shared/local'
import type {DocumentVersion} from '../desktop/document'
import type {Workspace} from './DecisionPanel'
import type {Change} from './DocumentReview'
import {VersionConflict} from './useWorkspace'
import {useExitDrafts} from './useExitDrafts'

export type PreviewProps={
  workspace:Workspace;work:NonNullable<TaskStatus['work']>;document:DocumentVersion
  close:()=>void;update:(next:TaskStatus)=>void
}
type Operation=Parameters<Workspace['card']>[0]

/** 固定当前任务和所见版本。人工输入仅留在本窗口，写入失败或收到新版后仍保留原始基准和文字。 */
export function useRevision({workspace:w,work,document:doc,update,close}:PreviewProps) {
  const {confirmationId,history}=work
  const edition={confirmationId,version:doc.version}
  const [change,setChange]=useState<Change>()
  const [comparing,setComparing]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [stale,setStale]=useState(false)
  const [leaving,setLeaving]=useState(false)
  const lock=useRef(false)
  // 旧版本、已退回和执行未结束时都只能阅读。并发冲突不能靠改下拉框直接跨过。
  const current=history?.latest===doc.version
  // 独立验证只核对首版成功和来源。不开放编辑、退回或验收，服务端也单独检查试验身份。
  const editable=current&&!work.trial&&!history.returned&&work.state==='submitted'&&!stale&&!work.review?.accepted
  const diverged=!!change&&change.base.version!==doc.version
  // 原关闭保护仅覆盖弹窗内部，直接关桌面窗口会丢掉正文和退回意见。比较编辑开始时的基准，避免空编辑误报。
  useExitDrafts('document',()=>Number(change?.kind==='edit'?change.body!==change.base.body:
    !!change?.items.some(item=>item.text||item.required)))

  /** 所有版本决定串行发送一次。始终按原任务及确认标识接收，不能用旧页的回执覆盖别的任务。 */
  async function apply(operation:Operation) {
    if (lock.current || w.busy) return
    lock.current=true
    setError('')
    setNotice('')
    try {
      const {status}=await w.card(operation)
      const next=status?.work
      if (!status || !next?.document || next.confirmationId!==confirmationId || next.document.taskId!==doc.taskId)
        throw Error('无法核实原任务的文档状态，请重新查看。')
      // 只有服务回执能推进版本。取消系统选框仍是同一版，不能自动生成或重试。
      update(status)
      if (operation.op==='task.redo' && next.document.version===doc.version && !next.reason &&
          !next.history?.retrySave && next.history?.remaining===history?.remaining)
        setNotice('未收到新版，请核对任务状态与所选原件。')
      return next
    } catch (cause) {
      if (cause instanceof VersionConflict) setStale(true)
      setError(cause instanceof Error?cause.message:'未收到版本回执，请查看最新版。')
    } finally {lock.current=false}
  }

  /** 读取不会提交修改。编辑中只允许主动查看最新版，比较后还需明确决定是否改用新的基准。 */
  async function view(version?:number,compare=false) {
    if (change && version!==undefined) return
    const next=await apply({op:'task.version',confirmationId,version})
    if (!next) return
    setStale(false)
    setComparing(compare&&!!next.history?.comparison)
  }

  /** 本地切换编辑模式不保存版本、不创建任务，也不改变已分配给意见的编号。 */
  function begin(kind:'edit'|'return') {
    if (!editable || w.busy || change) return
    setNotice('')
    setError('')
    setComparing(false)
    setChange(kind==='edit'?{kind,base:doc,body:doc.body}:{kind,base:doc,items:[{text:'',required:false}]})
  }

  /** 只允许提交明确核对过的基准版。确认成功后清除对应的本地稿，冲突和校验失败均保留。 */
  async function save() {
    if (!change || !editable || diverged) return
    const next=change.kind==='edit'?await apply({op:'task.edit',...edition,body:change.body}):
      await apply({op:'task.return',...edition,items:change.items})
    if (next) setChange(undefined)
  }

  /** 回应和依据不是用户决定。意见编号绑定所见版本，旧版或已退回版本不得再次决定。 */
  function decide(id:number,decision:'resolved'|'pending') {
    if (editable&&!change) void apply({op:'task.decide',...edition,id,decision})
  }

  /** 仅更新所见任务的预算，追加不触发下一次模拟调用，也不改变授权范围。 */
  function allow() {
    if (history?.canRedo && current && !stale && !work.review?.accepted && !history.remaining)
      void apply({op:'task.allow',...edition,budgetRevision:history.budgetRevision})
  }

  /** 重做须重选原件。已有候选仅保存当前结果，两个操作不共用提交入口。 */
  function redo(store:boolean) {
    if (!current || stale || !history?.returned || work.review?.accepted) return
    if (store && history.retrySave) void apply({op:'task.store',...edition})
    else if (!store && history.canRedo && history.remaining>0) void apply({op:'task.redo',...edition})
  }

  /** 显式放弃只影响窗口内尚未提交的草稿，不删除现有文档或反馈。 */
  function discard() {
    setChange(undefined)
    setError('')
    setLeaving(false)
  }
  /** 关闭与 Esc 同样保留编辑，直到用户明确决定放弃并关闭。 */
  function dismiss() {
    if (change) setLeaving(true)
    else close()
  }
  return {current,editable,diverged,change,setChange,comparing,setComparing,stale,setStale,leaving,setLeaving,
    error,notice,view,begin,save,decide,allow,redo,discard,dismiss}
}
