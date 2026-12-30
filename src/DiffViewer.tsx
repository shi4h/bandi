import {useMemo,useState} from 'react'
import {ChevronDown,ChevronRight,ExternalLink,FolderOpen} from 'lucide-react'
import {CodeBlock} from './MessageBody'

export type DiffFile={path:string;added:number;removed:number;content:string}

/** 解析标准 unified diff 文本为按文件分组的列表。无法识别标准文件头时返回空数组，调用方回退原始渲染。 */
export function parseDiffFiles(source:string):DiffFile[] {
  const text=source.replace(/\r\n/g,'\n')
  if(!/^diff --git /m.test(text))return []
  const parts=text.split(/(?=^diff --git )/m).filter(chunk=>chunk.trim().startsWith('diff --git '))
  return parts.map(chunk=>{
    const header=/^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk)
    const plus=/^\+\+\+ b\/(.+)$/m.exec(chunk)
    const path=(plus?.[1]??header?.[2]??header?.[1]??'未命名文件').trim()
    let added=0,removed=0
    for(const line of chunk.split('\n')) {
      if(line.startsWith('+++')||line.startsWith('---')||line.startsWith('diff --git'))continue
      if(line.startsWith('+'))added++
      else if(line.startsWith('-'))removed++
    }
    return {path,added,removed,content:chunk.trimEnd()}
  })
}

/** 按文件目录和折叠块展示 unified diff。onReveal 可选地提供在编辑器或 Finder 打开单文件。 */
export function DiffViewer({source,onReveal}:{source:string;onReveal?:(path:string,app:'finder'|'editor')=>void}) {
  const files=useMemo(()=>parseDiffFiles(source),[source])
  const [collapsed,setCollapsed]=useState<Set<string>>(()=>new Set())

  if(!files.length)return <CodeBlock source={source} lang="diff"/>

  const totalAdded=files.reduce((sum,item)=>sum+item.added,0)
  const totalRemoved=files.reduce((sum,item)=>sum+item.removed,0)
  const allCollapsed=files.every(item=>collapsed.has(item.path))

  function toggle(path:string) {
    setCollapsed(prev=>{
      const next=new Set(prev)
      if(next.has(path))next.delete(path)
      else next.add(path)
      return next
    })
  }

  function toggleAll() {
    setCollapsed(allCollapsed?new Set():new Set(files.map(item=>item.path)))
  }

  function jumpTo(path:string,index:number) {
    setCollapsed(prev=>{
      if(!prev.has(path))return prev
      const next=new Set(prev)
      next.delete(path)
      return next
    })
    requestAnimationFrame(()=>{
      document.getElementById('diff-file-'+index)?.scrollIntoView({behavior:'smooth',block:'start'})
    })
  }

  return <div className="diffViewer col">
    <div className="diffOverview spread">
      <span>共 <b>{files.length}</b> 个文件 · <em className="diffAdd">+{totalAdded}</em> <em className="diffDel">−{totalRemoved}</em></span>
      <button type="button" className="link" onClick={toggleAll}>{allCollapsed?'全部展开':'全部折叠'}</button>
    </div>
    {files.length>1&&<div className="diffToc" aria-label="变更文件目录">
      {files.map((item,index)=><button type="button" key={item.path+':'+index} className="diffTocItem spread"
        title={item.path} onClick={()=>jumpTo(item.path,index)}>
        <span className="diffPath">{item.path}</span>
        <small><em className="diffAdd">+{item.added}</em> <em className="diffDel">−{item.removed}</em></small>
      </button>)}
    </div>}
    {files.map((item,index)=>{
      const isClosed=collapsed.has(item.path)
      return <section id={'diff-file-'+index} key={item.path+':'+index} className="diffFileBlock">
        <div className="diffFileHead spread">
          <button type="button" className="diffFileToggle row flex" aria-expanded={!isClosed} onClick={()=>toggle(item.path)}>
            {isClosed?<ChevronRight size={14}/>:<ChevronDown size={14}/>}
            <span className="diffPath" title={item.path}>{item.path}</span>
            <small><em className="diffAdd">+{item.added}</em> <em className="diffDel">−{item.removed}</em></small>
          </button>
          {onReveal&&<div className="row diffFileActions">
            <button type="button" className="boardIcon" title="在编辑器中打开" aria-label={'在编辑器中打开 '+item.path}
              onClick={()=>onReveal(item.path,'editor')}><ExternalLink size={13}/></button>
            <button type="button" className="boardIcon" title="在 Finder 中显示" aria-label={'在 Finder 中显示 '+item.path}
              onClick={()=>onReveal(item.path,'finder')}><FolderOpen size={13}/></button>
          </div>}
        </div>
        {!isClosed&&<CodeBlock source={item.content} lang="diff"/>}
      </section>
    })}
  </div>
}
