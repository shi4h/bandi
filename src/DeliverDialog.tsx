import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {AlertTriangle,CheckCircle2,GitBranch,GitCommitHorizontal,RefreshCw,Upload,X} from 'lucide-react'
import type {AgentCommand,AgentReply,AgentTask,GitCommitResult,GitFileChange,GitInspectResult,GitRepoSummary} from '../shared/agent'

type Props={
  task:AgentTask
  projectName:string
  hasDraft:boolean
  initialPush:boolean
  onCommitted:()=>void
  agent:(cmd:AgentCommand)=>Promise<AgentReply>
  onFillDraft:()=>void
  close:()=>void
}

const statusLabels:Record<GitFileChange['status'],string>={M:'修改',A:'新增',D:'删除','?':'新建',U:'冲突'}

function fileKey(file:{repo:string;path:string}) {
  return file.repo+'::'+file.path
}

/** 渲染文件确认窗，返回 React 元素。Props 中 task（AgentTask）与 projectName（string）指定目标，
 * hasDraft、initialPush（boolean）控制草稿提示和初始推送选项，agent 为宿主异步调用，
 * onCommitted、onFillDraft、close 为无参回调，分别处理提交成功、返回编辑和关闭。 */
export function DeliverDialog({task,projectName,hasDraft,initialPush,agent,onCommitted,onFillDraft,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [inspecting,setInspecting]=useState(true)
  const [info,setInfo]=useState<GitInspectResult>()
  const [selected,setSelected]=useState<Set<string>>(()=>new Set())
  const [message,setMessage]=useState(()=>((task.displayTitle??task.title)||'更新代码').slice(0,120))
  const [push,setPush]=useState(initialPush)
  const [busy,setBusy]=useState(false)
  const [pushingRepo,setPushingRepo]=useState('')
  const [error,setError]=useState('')
  const [done,setDone]=useState<GitCommitResult>()

  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])

  /** 重新读取任务文件与本地待推送记录，返回 Promise<void>。失败时丢弃过期选择。 */
  async function scan() {
    setInspecting(true)
    setDone(undefined)
    setInfo(undefined)
    setSelected(new Set())
    setError('')
    try {
      const reply=await agent({kind:'gitInspect',project:task.project,taskId:task.id,tree:task.tree})
      if(reply.error||!reply.gitInspect) {
        setError(reply.error??'未能读取本地 Git 状态，请检查仓库目录。')
        return
      }
      setInfo(reply.gitInspect)
      if(reply.gitInspect.suggestedMessage)setMessage(reply.gitInspect.suggestedMessage.slice(0,120))
      // 默认只勾选本任务修改的业务代码文件（自动排除 .scratch 临时笔记与无关改动）
      const allFiles=reply.gitInspect.repos.flatMap(repo=>repo.files)
      const taskCode=allFiles.filter(file=>file.fromTask&&!file.scratch&&file.status!=='U')
      setSelected(new Set(taskCode.map(fileKey)))
    } catch(cause) {
      setError(cause instanceof Error?cause.message:'读取本地 Git 状态失败，请重试。')
    } finally {setInspecting(false)}
  }

  useEffect(()=>{void scan()},[])

  function toggleFile(file:GitFileChange) {
    const key=fileKey(file)
    setSelected(prev=>{
      const next=new Set(prev)
      if(next.has(key))next.delete(key)
      else next.add(key)
      return next
    })
  }

  /** repo（可选 GitRepoSummary）存在时仅推送用户核对过的提交，否则提交当前勾选项。
   * 返回 Promise<void>，回执按仓库展示，失败时保留重试信息。 */
  async function submit(repo?:GitRepoSummary) {
    if(busy||!info||(!repo&&(!selected.size||!message.trim())))return
    if(repo&&(!repo.pendingPush||!repo.upstream||repo.conflicts))return
    setPushingRepo(repo?.repo??'')
    setBusy(true)
    setError('')
    try {
      const target={project:task.project,taskId:task.id,tree:task.tree,preview:info.preview}
      const reply=repo?await agent({kind:'gitPush',...target,repo:repo.repo,branch:repo.branch,
        upstream:repo.upstream!,head:repo.pendingPush!.head}):await agent({kind:'gitCommit',...target,
        message:message.trim(),push,files:info.repos.flatMap(item=>item.files)
          .filter(file=>selected.has(fileKey(file))).map(file=>({repo:file.repo,path:file.path}))})
      if(reply.error||!reply.gitCommit) {
        setError(reply.error??'操作失败，请重新扫描仓库状态。')
        return
      }
      // 单仓重试只更新本仓回执，保留同任务其余仓库待处理的结果和原始草稿。
      const updated=reply.gitCommit.results
      const pending=info.receipts?.filter(row=>row.warning&&!updated.some(item=>item.repo===row.repo))??[]
      setDone({results:[...updated,...pending]})
      if(!pending.length&&updated.length&&updated.every(row=>!!row.commit&&!row.warning))onCommitted()
    } catch(cause) {
      setError(cause instanceof Error?cause.message:'提交失败，请重试。')
    } finally {setBusy(false);setPushingRepo('')}
  }

  const incomplete=done?.results.some(row=>!row.commit||row.warning)
  const allFiles=info?.repos.flatMap(repo=>repo.files)??[]
  const totalSelected=allFiles.filter(file=>selected.has(fileKey(file))).length
  const hasBlockingConflict=!!info?.repos.some(repo=>repo.conflicts>0&&repo.files.some(file=>selected.has(fileKey(file))))

  return <dialog ref={dialog} className="engineSettings deliverDialog" aria-label="快捷交付确认"
    onCancel={event=>{event.preventDefault();if(!busy)close()}}>
    <div className="spread">
      <h2 className="row"><GitCommitHorizontal size={18}/>提交代码</h2>
      <div className="row">
        {!done&&<button type="button" className="boardIcon" aria-label="重新扫描 Git 改动" title="重新扫描" disabled={inspecting||busy} onClick={()=>void scan()}><RefreshCw size={14}/></button>}
        <button className="center" aria-label="关闭交付确认" disabled={busy} onClick={close}><X/></button>
      </div>
    </div>

    {done?<div className="deliverDone col">
      {done.results.map(row=><section key={row.repo} className={'deliverResultCard'+(row.warning?' warn':' ok')}>
        <div className="spread">
          <b className="row">{row.warning?<AlertTriangle size={15}/>:<CheckCircle2 size={15}/>}
            {row.repo==='.'?projectName:row.repo} · {row.branch}</b>
          {row.commit&&<code title={row.commit}>{row.commit.slice(0,8)}</code>}
        </div>
        {row.commit&&<p>本地已提交 {row.files} 个文件{row.reconciled?'，远端已有该提交，已补回执':row.pushed?'，已推送至远端':''}。</p>}
        {row.warning&&<p className="warm">{row.warning}</p>}
      </section>)}
      <div className="engineDone row">
        {incomplete&&<button type="button" className="btn" onClick={()=>void scan()}>重新扫描待处理仓库</button>}
        <button type="button" className="btn primary" onClick={close}>{incomplete?'关闭':'完成'}</button>
      </div>
    </div>:<>
      <section className="deliverSummary">
        <div className="spread">
          <b>{projectName}</b>
          <small className="deliverBadge">本地直提 · 0 Token</small>
        </div>
        <p>{task.displayTitle??task.title}</p>
        <small className="deliverHint">{info?.editionVersion?<>已签收第 {info.editionVersion} 版，请按仓库勾选本版全部文件。</>:
          '按预览版本提交勾选的整个文件，包含文件内的其他修改。'}{hasDraft&&'保留输入框草稿。'}</small>
      </section>

      {!!info?.receipts?.length&&<section className="deliverSummary" aria-label="本任务交付记录">
        <b>本任务交付记录</b>
        {info.receipts.map(row=><p key={row.repo} className={row.warning?'warm':''}>
          {row.repo==='.'?projectName:row.repo} · {row.branch} {row.commit.slice(0,8)} · {row.warning||(row.reconciled?'远端已核实':row.pushed?'已推送':'已本地提交')}
        </p>)}
      </section>}
      {inspecting?<p className="deliverLoading" role="status">正在扫描本地 Git 改动与分支状态…</p>:
      !info?.repos.length?<p className="deliverLoading">{info?.editionVersion?'本版没有可提交的改动或可核实的待推送记录。':'当前工作区没有检测到未提交的 Git 改动。'}</p>:
      <div className="deliverRepos col">
        {info.repos.map(repo=>{
          const primary=repo.files.filter(file=>file.fromTask&&!file.scratch)
          const others=repo.files.filter(file=>!file.fromTask||file.scratch)
          const displayPrimary=primary.length||repo.pendingPush?primary:repo.files.filter(file=>!file.scratch)
          const displayOthers=primary.length||repo.pendingPush?others:repo.files.filter(file=>file.scratch)
          return <section key={repo.repo} className="deliverRepoCard">
            <div className="spread deliverRepoHead">
              <span className="row"><GitBranch size={13}/><b>{repo.repo==='.'?projectName:repo.repo}</b><code>{repo.branch}{repo.upstream&&` → ${repo.upstream}`}</code></span>
              <small className={repo.conflicts?'warm':repo.behind?'':'deliverOk'}>
                {repo.conflicts?`存在 ${repo.conflicts} 处未解决冲突`
                  :repo.behind?`远端新增 ${repo.behind} 次提交（请先核对）`
                  :'本地无未解决冲突'}
              </small>
            </div>
            {repo.pendingPush&&repo.upstream&&<section className="deliverPending">
              <div className="spread"><b>本地已提交 · {repo.pendingPush.head.slice(0,8)}</b>
                <button type="button" className="btn primary" disabled={busy||!!repo.conflicts}
                  onClick={()=>void submit(repo)}>{pushingRepo===repo.repo?'正在核实…':repo.pendingPush.verifyOnly?'核实远端':'仅推送'}</button>
              </div>
              <small>核实 {repo.upstream}，{repo.pendingPush.verifyOnly?'仅查询并更新回执':'已达只补回执，仍在直接父提交时补推以下改动'}</small>
              {repo.pendingPush.paths.map(path=><code key={path}>{path}</code>)}
            </section>}
            {!!displayPrimary.length&&<div className="deliverFileList">
              {displayPrimary.map(file=>{
                const checked=selected.has(fileKey(file))
                return <label key={file.path} className="row deliverFileRow">
                  <input type="checkbox" disabled={busy||file.status==='U'} checked={checked} onChange={()=>toggleFile(file)}/>
                  <span className={'fileStatusTag st-'+file.status}>{statusLabels[file.status]}</span>
                  <span className="diffPath flex" title={file.path}>{file.path}</span>
                  {(file.added!==undefined||file.removed!==undefined)&&<small className="deliverStat">
                    <em className="diffAdd">+{file.added??0}</em> <em className="diffDel">−{file.removed??0}</em>
                  </small>}
                </label>
              })}
            </div>}
            {!!displayOthers.length&&<details className="deliverOtherFiles" open={!displayPrimary.length&&!repo.pendingPush}>
              <summary>其他改动与临时笔记（{displayOthers.length} 个，默认不提交）</summary>
              <div className="deliverFileList">
                {displayOthers.map(file=>{
                  const checked=selected.has(fileKey(file))
                  return <label key={file.path} className="row deliverFileRow">
                    <input type="checkbox" disabled={busy||file.status==='U'} checked={checked} onChange={()=>toggleFile(file)}/>
                    <span className={'fileStatusTag st-'+file.status}>{file.scratch?'笔记':statusLabels[file.status]}</span>
                    <span className="diffPath flex" title={file.path}>{file.path}</span>
                    {(file.added!==undefined||file.removed!==undefined)&&<small className="deliverStat">
                      <em className="diffAdd">+{file.added??0}</em> <em className="diffDel">−{file.removed??0}</em>
                    </small>}
                  </label>
                })}
              </div>
            </details>}
          </section>
        })}
      </div>}

      <label className="deliverBranch">
        <span>提交说明（Commit Message）</span>
        <input value={message} disabled={busy} maxLength={300} placeholder="简述本次修改内容…"
          onChange={event=>{setMessage(event.target.value);setError('')}}/>
      </label>

      <div className="deliverChoices" role="radiogroup" aria-label="交付方式">
        <button type="button" role="radio" aria-checked={!push} className={'deliverOption'+(push?'':' active')} disabled={busy} onClick={()=>setPush(false)}>
          <GitCommitHorizontal size={16}/>
          <div><b>仅本地提交</b><small>只提交勾选的文件，不改动其他文件</small></div>
        </button>
        <button type="button" role="radio" aria-checked={push} className={'deliverOption'+(push?' active':'')} disabled={busy} onClick={()=>setPush(true)}>
          <Upload size={16}/>
          <div><b>提交并推送</b><small>只快进一笔，缺少上游或远端变化时保留本地提交</small></div>
        </button>
      </div>

      {hasBlockingConflict&&<p role="alert" className="warm">请先解决所选仓库的 Git 冲突，或取消勾选该仓库的文件。</p>}
      {error&&<p role="alert" className="warm">{error}</p>}
      <div className="engineDone row">
        {task.edition!=='accepted'&&<button type="button" className="link" disabled={busy} onClick={()=>{close();onFillDraft()}}>改用草稿自定义</button>}
        <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="btn primary" disabled={busy||inspecting||!totalSelected||!message.trim()||hasBlockingConflict}
          onClick={()=>void submit()}>
          {busy&&!pushingRepo?(push?'正在提交并推送…':'正在提交…'):(push?`提交并推送 (${totalSelected} 个文件)`:`仅本地提交 (${totalSelected} 个文件)`)}
        </button>
      </div>
    </>}
  </dialog>
}
