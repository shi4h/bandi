import {useLayoutEffect} from 'react'
import type {ExitDrafts} from '../shared/exit'

type Reader=()=>number
const editors=new Map<Reader,keyof ExitDrafts>()

/** 只在当前窗口即将离开时读取已挂载编辑器及其隐藏稿件。各项独立统计，不跨窗口取正文或替用户保存。 */
function countDrafts():ExitDrafts {
  const counts={personal:0,organization:0,plan:0,document:0,queue:0,decision:0,reply:0,submitting:0}
  for(const [read,kind] of editors) counts[kind]+=read()
  return counts
}

/** 在根页面注册一次原生关闭调查。单纯重载没有主进程的关闭决定，仍须由浏览器阻止未保存的编辑静默丢失。 */
export function protectDrafts(retained:{queue:Reader,reply:Reader,submitting:Reader}){
  // 退出时按窗口原有容器即时计算。切换到另一项目已卸载旧面板，不能只查询当前页面的输入框。
  editors.set(retained.queue,'queue')
  editors.set(retained.reply,'reply')
  editors.set(retained.submitting,'submitting')
  window.bandi.inspectDrafts(countDrafts)
  // 每次离开重新计数。先前保存或丢弃的编辑不再拦截本次页面重载。
  window.addEventListener('beforeunload',event=>{
    if(!Object.values(countDrafts()).some(Boolean))return
    event.preventDefault()
    event.returnValue=true
  })
}

/** 以本窗口的最新已提交渲染或草稿容器为准。组件卸载立即移除计数，动态容器可继续跟踪切页后留存的编辑。 */
export function useExitDrafts(kind:keyof ExitDrafts,read:Reader){
  useLayoutEffect(()=>{
    // 同一计数函数可能用于不同编辑器。每个挂载单独登记，不能在另一组件卸载时误删。
    const reader=()=>read()
    editors.set(reader,kind)
    return ()=>{editors.delete(reader)}
  },[kind,read])
}
