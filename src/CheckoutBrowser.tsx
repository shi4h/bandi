import {ArrowUp,FileCode2,FileText,Folder,GitBranch,GitCompare,RefreshCw} from 'lucide-react'
import type {CheckoutOrigin} from '../shared/checkout'
import type {CheckoutChange,CheckoutPatch} from '../shared/checkoutGit'
import type {CheckoutResource as Resource} from '../shared/checkout'
import {useCheckoutFiles,type FileDesk} from './useCheckout'

const codes:Record<string,string>={A:'新增',M:'修改',D:'删除',T:'类型改变',U:'冲突','?':'未跟踪'}

/** Git 同一文件可同时有两类变化。只展示已核对的状态，未知标记原样保留，不推断提交人或执行结果。 */
function describe({staged,unstaged}:CheckoutChange) {
  const labels=[]
  if (staged) labels.push('已暂存'+(codes[staged]??staged))
  if (unstaged) labels.push(unstaged==='?'?'未跟踪':'未暂存'+(codes[unstaged]??unstaged))
  return labels.join(' · ')
}

/** 只展开用户选择的一层，返回上级不超出绑定根。嵌套检出只展示边界，不把它当普通目录继续展开。 */
function Files({desk}:{desk:FileDesk}) {
  const {layer,error,loading}=desk.index
  if (loading) return <p role="status">正在读取目录…</p>
  if (!layer) return <p className="warm" role="alert">{error}</p>
  const parent=layer.path.split('/').slice(0,-1).join('/')
  return <>
    {layer.path&&<button className="link row upFolder" onClick={()=>void desk.list(parent)}><ArrowUp/>上一级</button>}
    <div className="fileCrumb small">{layer.path||'根目录'}</div>
    {!layer.entries.length&&<p>这里没有可预览的文件。</p>}
    {layer.entries.map(entry=>{
      const file=entry.kind==='file',boundary=entry.kind==='nested'
      return <button key={entry.path} className="fileRow row" disabled={boundary}
        aria-current={desk.detail?.path===entry.path?'true':undefined}
        onClick={()=>desk.select(entry)}>
        {file?<FileText/>:boundary?<GitBranch/>:<Folder/>}
        <span><bdi>{entry.name}</bdi>{boundary&&<small>嵌套仓库，需单独关联</small>}</span>
      </button>
    })}
    {layer.skipped>0&&<p className="small">已跳过 {layer.skipped} 个受限项</p>}
  </>
}

/** 文件与变更使用同一目录标识。只列已核准的相对路径，无仓库或工具不可用时不显示虚假的零变更。 */
function Changes({desk}:{desk:FileDesk}) {
  const {git,gitError}=desk.index
  if (!git) return <p className={gitError?'warm':''}>{gitError||'正在核对检出…'}</p>
  if (git.state!=='ready') return <p>{git.reason}</p>
  if (!git.changes.length) return <p>可见范围内暂无变更。</p>
  return <>{git.changes.map(row=>
    <button key={row.path} className="fileRow row" aria-label={'查看差异 '+row.path}
      aria-current={desk.detail?.path===row.path?'true':undefined} onClick={()=>desk.diff(row.path)}>
      <GitCompare/><span><bdi>{row.path}</bdi><small>{describe(row)}</small></span>
    </button>)}</>
}

/** 逐段突出增删行，路径与块头仍以纯文本呈现。大段落直接展示原文，避免为超长差异创建海量节点。 */
function PatchText({body}:{body:string}) {
  if (body.length>60000) return <pre>{body}</pre>
  return <pre>{body.split(/(?<=\n)/u).map((line,index)=>{
    const tone=/^(\+\+\+ |--- |@@|diff --git|index )/.test(line)?'header':line.startsWith('+')?'add':line.startsWith('-')?'remove':''
    return <span className={tone} key={index}>{line}</span>
  })}</pre>
}

/** 两层基线独立显示，没有差异正文的状态采用原解释，不把遗漏或二进制文件计为验证完成。 */
function Patch({patch}:{patch:CheckoutPatch}) {
  return <div className="filePatch">
    <p className="small">{patch.source}</p>
    {patch.reason&&<p className="warm">{patch.reason}</p>}
    {patch.staged!==undefined&&<><h4>已暂存</h4><PatchText body={patch.staged}/></>}
    {patch.unstaged!==undefined&&<><h4>未暂存</h4><PatchText body={patch.unstaged}/></>}
  </div>
}

/** 展示当前路径和这一次实际读取的版本。只有明确打开的项目文件会进入此只读视图，正文不会作为 HTML 执行。 */
function Content({desk}:{desk:FileDesk}) {
  const {detail,changes}=desk
  if (!detail) return <section className="fileEmpty center col">
    {changes?<GitCompare/>:<FileCode2/>}
    <h3>{changes?'选择一项变更查看差异':'选择文件进行预览'}</h3>
    <p className="explain">{changes?'未关联任务基线，现有改动不归属任何执行者。':'只读打开 1 MiB 以内的 UTF-8 文本。'}</p>
  </section>
  const {path,preview,patch,error,loading}=detail
  const version=preview?.version??patch?.stamp
  return <section className="fileDetail col" aria-label={changes?'工作区差异':'文件预览'} key={path}>
    <div className="fileName row"><b className="flex"><bdi>{path}</bdi></b>
      {version&&<small title={version}>{changes?'核对号':'版本'} {version.slice(0,10)}</small>}</div>
    <div className="fileDocument" tabIndex={0}>
      {loading&&<p role="status">正在核对原件…</p>}
      {error&&<p className="warm" role="alert">{error}</p>}
      {preview&&(preview.text?<pre>{preview.text}</pre>:<p>这是空文件。</p>)}
      {patch&&<Patch patch={patch}/>}
    </div>
  </section>
}

/** 每份绑定独立挂载浏览状态。切换检出清空文件与变更详情，底部的手动终端仍属于原会话。 */
export function CheckoutBrowser({origin,resource,unavailable}:{origin:CheckoutOrigin,resource:Resource,unavailable:()=>void}) {
  const desk=useCheckoutFiles({...origin,resourceId:resource.id},unavailable)
  const {git,gitError,loading}=desk.index
  const ready=git?.state==='ready'
  const info=ready?git.branch+' · '+(git.head?.slice(0,10)??'尚无提交'):gitError||git?.reason||'正在核对 Git…'
  return <section className="checkoutBrowser col" aria-label="检出内容" data-resource={resource.id}>
    <div className="fileStatus spread">
      <span className="row flex"><GitBranch/><span className={gitError?'warm':''} data-git={git?.state??(gitError?'error':'busy')}>{info}</span></span>
      <button className="link row" disabled={loading} onClick={desk.refresh}><RefreshCw/>刷新文件</button>
    </div>
    <div className="fileSplit">
      <section className="fileTree col" aria-label="查看文件和变更">
        <div className="tabs row">
          <button className={!desk.changes?'on':''} aria-pressed={!desk.changes} onClick={()=>desk.tab(false)}>文件</button>
          <button className={desk.changes?'on':''} aria-pressed={desk.changes} aria-label="工作区变更"
            onClick={()=>desk.tab(true)}>变更{ready?' '+git.changes.length:''}</button>
        </div>
        <div className="fileRows" key={desk.changes?'changes':desk.index.layer?.path}>
          {desk.changes?<Changes desk={desk}/>:<Files desk={desk}/>}
        </div>
      </section>
      <Content desk={desk}/>
    </div>
  </section>
}
