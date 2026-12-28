import {useEffect,useRef,useState} from 'react'
import type {CheckoutAnswer,CheckoutCommand,CheckoutEntry,CheckoutLayer,CheckoutOrigin,CheckoutText} from '../shared/checkout'
import type {CheckoutGit,CheckoutPatch} from '../shared/checkoutGit'

type Location=CheckoutOrigin&{resourceId:string}
type Request=Extract<CheckoutCommand,{kind:'diff'|'preview'}>
type Detail={path:string,preview?:CheckoutText,patch?:CheckoutPatch,loading?:boolean,error?:string}
type Index={layer?:CheckoutLayer,git?:CheckoutGit,loading:boolean,gitError?:string,error?:string}
const warnings:Record<string,string>={
  SOURCE_CHANGED:'原位置或内容已变化。请刷新文件，目录已移动时请返回项目重新关联。',
  REVISION_CONFLICT:'项目已更新，请返回项目重新核对目录。',
  SCOPE_DENIED:'当前目录或查看权限已失效，请返回项目核对关联。',
  SOURCE_UNSUPPORTED:'此文件无法完整预览。仅支持 1 MiB 以内的 UTF-8 文本。',
  SOURCE_LIMIT:'文件或目录数量超过本次上限，未显示不完整的结果。',
  OFFLINE:'本地服务已断开，请重新连接。'
}

/** 只接受原页面和原目录的响应。切换检出、失联和主进程拒绝时都不能拿历史正文占位。 */
async function request(command:CheckoutCommand):Promise<CheckoutAnswer> {
  const reply=await window.checkout!(command)
  if (!reply||reply.viewId!==command.viewId) throw Error('OFFLINE')
  if ('resourceId' in command&&reply.invalidRoot&&reply.resourceId===command.resourceId) throw Error('ROOT_CHANGED')
  if (reply.error) throw Error(reply.error)
  if ('resourceId' in command&&reply.resourceId!==command.resourceId) throw Error('SCOPE_DENIED')
  return reply
}

/** 只显示本机固定文案，不能把宿主异常、工具路径、目录内容或未经授权的文件名带到界面。 */
function warning(error:unknown) {
  return error instanceof Error&&warnings[error.message]||'未能核对原位置，请返回项目后重试。'
}

/** 一次进入对应一份短期查看。成功前不挂载手动终端，离开只释放页面资格，终端仍由原项目持有。 */
export function useCheckout(scopeId:string,revision:number) {
  const [origin,accept]=useState<CheckoutOrigin>()
  const [error,fail]=useState('')
  useEffect(()=>{
    const key={scopeId,revision,viewId:crypto.randomUUID()}
    let closed=false
    void request({...key,kind:'begin'}).then(()=>{
      if (!closed) accept(key)
    },cause=>{if (!closed) fail(warning(cause))})
    return ()=>{
      closed=true
      void request({...key,kind:'leave'}).catch(()=>{})
    }
  },[scopeId,revision])
  return {origin:origin?.scopeId===scopeId&&origin.revision===revision?origin:undefined,error}
}

/** 仅以选中的检出为根取得当前一层和 Git 状态。两条读取独立完成，Git 不可用仍可浏览获准文本。 */
export function useCheckoutFiles(location:Location,unavailable:()=>void) {
  const [index,change]=useState<Index>({loading:true})
  const [detail,show]=useState<Detail>()
  const [changes,switchTab]=useState(false)
  const reading=useRef(0),browsing=useRef(0),checking=useRef(0)
  const opened=useRef<Request|undefined>(undefined)

  /** 切换后晚到的正文必须丢弃，但宿主已撤销原根时须同步撤下对应终端。回调固定原资源，不影响新选目录。 */
  function explain(cause:unknown) {
    if (cause instanceof Error&&cause.message==='ROOT_CHANGED') {
      unavailable()
      return warnings.SOURCE_CHANGED
    }
    return warning(cause)
  }

  /** 先移除原文件并作废未完成的读取，防止新内容沿用旧标题或旧版本。 */
  function clear(){
    reading.current++
    opened.current=undefined
    show(undefined)
  }
  /** 目录只从当前层选择。翻层不影响同一检出的分支与手动会话，不能借文件名切到其他仓库。 */
  async function list(path:string){
    const order=++browsing.current
    clear()
    change(old=>({...old,layer:undefined,error:'',loading:true}))
    try {
      const {layer}=await request({...location,kind:'list',path})
      if (!layer||layer.path!==path) throw Error('SOURCE_CHANGED')
      if (order===browsing.current) change(old=>({...old,layer,loading:false}))
    } catch (error) {
      const message=explain(error)
      if (order===browsing.current) change(old=>({...old,error:message,loading:false}))
    }
  }
  /** 每次显式刷新都重新核对文件和检出位置。原有变更不沿用到新版本，失败也不能显示为零变更。 */
  function refresh() {
    const order=++checking.current
    void list(index.layer?.path??'')
    change(old=>({...old,git:undefined,gitError:''}))
    void request({...location,kind:'status'}).then(({git})=>{
      if (!git) throw Error('SOURCE_CHANGED')
      if (order===checking.current) change(old=>({...old,git}))
    }).catch(error=>{
      const message=explain(error)
      if (order===checking.current) change(old=>({...old,gitError:message}))
    })
  }
  /** 只展开指定文件或指定版本差异。从其他软件返回时沿用原印记复核，禁止用新版正文替换已过期的原件。 */
  async function read(command:Request){
    const ticket=++reading.current
    const {path,kind}=command
    opened.current=command
    show({path,loading:true})
    try {
      const {preview,patch}=await request(command)
      if (ticket!==reading.current) return
      if (kind==='preview'?!preview:patch?.path!==path||patch.stamp!==command.stamp) throw Error('SOURCE_CHANGED')
      show({path,preview,patch})
    } catch (error) {
      const message=explain(error)
      if (ticket===reading.current) show({path,error:message})
    }
  }
  // 切换目录后父组件按资源编号卸载本页，过期结果不会被转交给同名文件。只在明确回到窗口时复核。
  useEffect(()=>{
    refresh()
    const focus=()=>{if (opened.current) void read(opened.current)}
    window.addEventListener('focus',focus)
    return ()=>{
      reading.current++
      browsing.current++
      checking.current++
      window.removeEventListener('focus',focus)
    }
  },[location.resourceId,location.viewId])

  /** 嵌套仓只显示边界。普通子目录继续按层展开，文本使用该列表刚核准的印记。 */
  function select({kind,path,stamp}:CheckoutEntry) {
    if (kind==='folder') void list(path)
    if (kind==='file') void read({...location,kind:'preview',path,stamp})
  }
  /** 变更清单和精确差异必须来自同一份 Git 检查。未执行测试的状态不会因查看差异改变。 */
  function diff(path:string) {
    if (index.git?.state!=='ready') return
    void read({...location,kind:'diff',path,stamp:index.git.stamp})
  }
  /** 两个列表共用文件查看区，切页时移除原内容，保持目录位置和终端生命周期。 */
  function tab(next:boolean) {
    if (next===changes) return
    clear()
    switchTab(next)
  }
  return {index,detail,changes,list,refresh,select,diff,tab}
}

export type FileDesk=ReturnType<typeof useCheckoutFiles>
