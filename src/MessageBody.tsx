import {memo,useState,type ReactNode} from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {Check,Copy} from 'lucide-react'
import hljs from 'highlight.js/lib/core'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import java from 'highlight.js/lib/languages/java'
import json from 'highlight.js/lib/languages/json'
import diff from 'highlight.js/lib/languages/diff'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'

for(const [name,syntax] of Object.entries({typescript,python,bash,java,json,diff,css,xml}))hljs.registerLanguage(name,syntax)
hljs.registerAliases(['js','jsx','javascript','tsx'],{languageName:'typescript'})

/** 高亮并复制 source（代码字符串），lang（语言标识）未识别时以纯文本显示，返回代码块。 */
export function CodeBlock({source,lang}:{source:string;lang:string}) {
  const [copied,set]=useState('')
  const formatted=source.length<=40000&&hljs.getLanguage(lang)?hljs.highlight(source,{language:lang,ignoreIllegals:true}).value:undefined
  return <div className="codeBlock"><div className="spread"><small>{lang||'文本'}</small>
    <button className="row" onClick={async()=>{
      try {await navigator.clipboard.writeText(source);set('已复制')}catch {set('复制失败')}
      setTimeout(()=>set(''),1800)
    }}>{copied?<Check/>:<Copy/>}{copied||'复制'}</button></div>
    {/* 唯一 HTML 来源为 highlight.js 对纯文本转义后生成的高亮标记。 */}
    <pre>{formatted?<code dangerouslySetInnerHTML={{__html:formatted}}/>:<code>{source}</code>}</pre></div>
}

/** 渲染 text（模型 Markdown），file（可选路径回调）只接收点击，主进程重新校验路径。禁用外部资源加载。 */
export const MessageBody=memo(function MessageBody({text,file}:{text:string;file?:(path:string)=>void}) {
  /** 将 path（文本）或 children（链接标题）展示为相对文件入口，返回 React 节点。 */
  function location(path:string,children?:ReactNode) {
    if(!file||!path||path.includes('://'))return children??<code>{path}</code>
    return <button className="inlinePath" onClick={()=>file(path)}>{children??path}</button>
  }
  return <div className="msg markdown"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
    img:({alt})=><span>{alt}</span>,
    a:({href,children})=>location(href??'',children),
    table:({children})=><div className="mdTable"><table>{children}</table></div>,
    pre:({children})=><>{children}</>,
    code:({children,className})=>{
      const code=String(children??'')
      if(code.includes('\n')||className)return <CodeBlock lang={className?.replace('language-','')??''} source={code.replace(/\n$/,'')}/>
      return /^[^\s]+\.[a-z0-9]{1,10}(?::\d+)?$/i.test(code)?location(code):<code>{code}</code>
    }
  }}>{text}</Markdown></div>
})
