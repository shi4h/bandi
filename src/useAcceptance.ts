import {useEffect,useRef,useState} from 'react'
import type {Answer} from '../shared/local'
import type {PreviewProps,useRevision} from './useRevision'
import {UnconfirmedExport,VersionConflict} from './useWorkspace'

type Preview=NonNullable<Answer['preview']>
type Action='task.accept'|'task.exportPrepare'|'task.exportConfirm'|'task.exportCancel'

/** 验收只针对用户正在看的版本。系统选框返回的目标仅供核对，窗口不能指定路径或替换待写正文。 */
export function useAcceptance({workspace:w,work,document:doc,update}:PreviewProps,r:ReturnType<typeof useRevision>) {
  const {review,lastExport,history}=work
  const target={confirmationId:work.confirmationId,version:doc.version,deliveryId:doc.deliveryId,digest:doc.digest}
  const [checking,setChecking]=useState(false)
  const [preview,setPreview]=useState<Preview>()
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [uncertain,setUncertain]=useState<string>()
  const [revealError,setRevealError]=useState('')
  // 人工另存只改变当前版作者，交付责任仍归原任务确定的负责人。
  const owner=work.owner===w.data?.botId?w.data?.bot:work.owner
  const lock=useRef(false)
  // 同版主动重查也会返回新的任务记录，撤下已失效的决定和提示。未知回执只认原导出编号的明确结果。
  useEffect(()=>{
    setChecking(false)
    setPreview(undefined)
    setError('')
    setNotice('')
    setRevealError('')
    // 丢失回执后若查回同一笔确定结果，解除该笔限制，避免后续合法导出被旧编号再次误锁。
    const latest=work.lastExport
    if (latest&&latest.state!=='unknown') setUncertain(id=>id===latest.exportId?undefined:id)
  },[work])
  // 没有查到本笔记录时，上一笔成功或另一个窗口的结果都不能解锁。
  const unknown=lastExport?.state==='unknown'||!!(uncertain&&lastExport?.exportId!==uncertain)
  const accepted=r.current&&!!review?.accepted
  const canAccept=r.editable&&!r.change&&!r.comparing&&!!review?.canAccept&&
    !history?.items.some(item=>item.needsReview || !item.decision || (item.required&&item.decision!=='resolved'))
  const canExport=accepted&&!unknown&&!r.change&&!r.stale&&!r.comparing
  // 只认当前服务发放的位置许可。历史成功、另选取消或重载后的同名文件都不能替代原目标。
  const canReveal=accepted&&!unknown&&!r.stale&&!preview&&!error&&!notice&&!revealError&&
    lastExport?.version===doc.version&&lastExport.state==='succeeded'&&lastExport.canReveal===true

  /** 由服务依据最近的成功记录解析位置。窗口不提交路径，文件变化不撤销验收和原写入记录。 */
  async function reveal() {
    if (!canReveal || w.busy || lock.current) return
    lock.current=true
    try {
      await w.card({op:'task.exportReveal',...target,exportId:lastExport.exportId})
    } catch {
      // 不能把定位失败解读成导出失败。用户可以在历史中继续核对当时的结果。
      setRevealError('文件或位置不可用')
    } finally {lock.current=false}
  }

  /** 校验本次导出的准备回执。取消没有预览，目标仅在当前确认区存活，不进入历史或浏览器存储。 */
  function prepared(next?:Preview) {
    if (!next) return setNotice('已取消导出，未写入文件。')
    if (next.version!==doc.version||next.digest!==doc.digest||!next.exportId||!next.path)
      throw new VersionConflict('导出预览与当前版本不符，请查看最新版。')
    setPreview(next)
  }

  /** 一次只允许一个明确操作。先核对任务和版本，再显示真实的验收或写入结果，拒绝回执错配。 */
  async function run(op:Action) {
    if (lock.current||w.busy) return
    lock.current=true
    setError('')
    setNotice('')
    setRevealError('')
    try {
      const result=op==='task.exportConfirm'||op==='task.exportCancel'
        ?await w.card({op,...target,exportId:preview!.exportId})
        :await w.card({op,...target})
      // 已知取消不会写入，即使没有更新后的任务记录，也不允许旧目标继续确认。
      if (op==='task.exportCancel'&&!result.status) return setNotice('已取消导出，未写入文件。')
      const {status}=result,next=status?.work
      const saved=next?.document
      const same=saved?.taskId===doc.taskId&&saved.deliveryId===doc.deliveryId&&
        saved.version===doc.version&&saved.digest===doc.digest&&next?.confirmationId===work.confirmationId&&
        (!review?.reviewId || next.review?.reviewId===review.reviewId)
      // 未收到本次导出的结果时不能展示上次成功记录，也不能再写一遍来探测。
      if (op==='task.exportConfirm' && (!same || !next?.review?.accepted ||
          next.lastExport?.exportId!==preview?.exportId || next.lastExport?.version!==doc.version))
        throw new UnconfirmedExport('导出结果待核实，请重新打开文档查看记录。')
      if (!same || !status || !next?.review?.accepted)
        throw new VersionConflict('验收记录已变化，请查看最新版。')
      // 只有同一验收决定对应的目标才可预览。预览期间不替换所见记录，以免误将其视为一次已完成的决定。
      if (op==='task.exportPrepare') return prepared(result.preview)
      update(status)
      if (op==='task.exportCancel' && next.lastExport?.exportId!==preview?.exportId)
        setNotice('已取消导出，未写入文件。')
    } catch (cause) {
      // 版本冲突需主动重查，未知占用不能用旧版或重新选择目标来绕过。
      if (cause instanceof VersionConflict) r.setStale(true)
      if (cause instanceof UnconfirmedExport) return setUncertain(preview?.exportId)
      setError(cause instanceof Error?cause.message:'未收到操作回执，请重新核对。')
    } finally {
      // 任何一次确认或取消都消费本地预览，失败时也必须重新选择。
      if (op!=='task.exportPrepare') {setChecking(false);setPreview(undefined)}
      lock.current=false
    }
  }

  /** 展示验收范围不提交决定。逐条意见完成后仍需独立点选当前版本。 */
  function begin() {
    if (!canAccept || w.busy || preview) return
    setError('')
    setChecking(true)
  }
  /** 导出入口只打开系统选择器。选择前后均不可沿用另一版本的预览。 */
  function choose() {
    if (canExport&&!checking&&!preview) void run('task.exportPrepare')
  }
  /** 确认按钮仅作用于当前可见的一项决定，不能由验收串联触发写入。 */
  function confirm() {
    if (checking&&canAccept) void run('task.accept')
    else if (preview&&canExport) void run('task.exportConfirm')
  }
  /** Esc 或关闭先离开当前决定层。放弃目标时仅吊销本次导出标识。 */
  function cancel() {
    if (preview) void run('task.exportCancel')
    else if (checking) setChecking(false)
    else r.dismiss()
  }
  return {checking,preview,accepted,canAccept,canExport,unknown,error,notice,begin,choose,confirm,cancel,
    owner,canReveal,reveal,revealError}
}

export type Acceptance=ReturnType<typeof useAcceptance>
