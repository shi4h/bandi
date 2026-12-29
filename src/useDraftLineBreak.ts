import {useLayoutEffect,useRef} from 'react'

type Selection=Pick<HTMLTextAreaElement,'value'|'selectionStart'|'selectionEnd'|'maxLength'>

/** 只替换当前选区。按输入框相同的 UTF-16 长度计算上限，满额时仍允许用一个换行替换选中文字。 */
export function draftLineBreak({value,selectionStart:start,selectionEnd:end,maxLength}:Selection) {
  if(maxLength>=0&&value.length-(end-start)>=maxLength)return
  return {body:value.slice(0,start)+'\n'+value.slice(end),caret:start+1}
}

/** 主会话和资料页共用 Alt+Enter。由原草稿入口更新正文，受控输入提交后只在原输入框恢复光标。 */
export function useDraftLineBreak(update:(draft:{body:string})=>void) {
  const pending=useRef<{input:HTMLTextAreaElement;body:string;caret:number}|undefined>(undefined)
  useLayoutEffect(()=>{
    const next=pending.current
    pending.current=undefined
    // 换页、失焦或已经有其他输入时，不把旧位置套到另一份草稿上。
    if(!next||next.input.ownerDocument.activeElement!==next.input||next.input.value!==next.body)return
    next.input.setSelectionRange(next.caret,next.caret)
  })
  /** 调用方先排除输入法选词、重复键和锁定状态。不得直接改原生值，否则撤掉换行时 React 会漏掉本次编辑。 */
  return function insert(input:HTMLTextAreaElement) {
    if(input.readOnly||input.disabled)return
    const next=draftLineBreak(input)
    if(!next)return
    // 只选中原换行再按同一快捷键时正文未变，没有新渲染可等待。仅折叠选区，不重复写入。
    if(next.body===input.value)return input.setSelectionRange(next.caret,next.caret)
    pending.current={input,...next}
    update({body:next.body})
  }
}
