import {useLayoutEffect,useRef,useState} from 'react'
import {Terminal} from '@xterm/xterm'
import {FitAddon} from '@xterm/addon-fit'
import type {TerminalAnswer,TerminalCommand,TerminalEvent,TerminalView} from '../shared/manualTerminal'
import '@xterm/xterm/css/xterm.css'

type Target=Pick<TerminalView,'scopeId'|'resourceId'|'sessionId'>
type Report=(code:string)=>void

/** 所有终端操作只走主窗专属桥。通信失败不能确定按键或结束请求是否已生效，返回待核实且绝不重发。 */
export async function terminalRequest(command:TerminalCommand):Promise<TerminalAnswer> {
  try {
    return await window.manualTerminal?.(command)??{error:'TERMINAL_UNAVAILABLE'}
  } catch {return {error:'OUTCOME_UNKNOWN'}}
}

/** 从会话提取不可变目标。传回的显示路径和状态均不能作为用户提交的命令参数。 */
export function terminalTarget({scopeId,resourceId,sessionId}:TerminalView):Target {
  return {scopeId,resourceId,sessionId}
}

/** 目录和会话必须同时匹配。原目录重新开启后，旧进程的最后一段输出不能接到新屏幕上。 */
function matches(target:Target,session?:TerminalView) {
  return session?.scopeId===target.scopeId&&session.resourceId===target.resourceId&&session.sessionId===target.sessionId
}

/** 只接收当前文本框的可信按键与输入法提交。xterm 的 onData 会混入设备查询应答、鼠标报告等，不能连到进程。 */
function manualKeys(term:Terminal,write:(data:string)=>void) {
  const input=term.textarea!
  input.setAttribute('aria-label','手动终端输入')
  // 留出键盘离开路径。粘贴、拖放不属于逐键输入，也不能借浏览器默认行为带入隐藏换行。
  term.attachCustomKeyEventHandler(event=>{
    if (!event.isTrusted||event.isComposing||event.shiftKey&&event.key==='Tab') return false
    if ((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='v'||event.shiftKey&&event.key==='Insert') {
      event.preventDefault()
      return false
    }
    return true
  })
  // 由 xterm 负责方向键、回车和中断键编码。阻止浏览器给同一个可打印按键再插入一次文本。
  term.onKey(({key,domEvent})=>{
    if (!domEvent.isTrusted||domEvent.isComposing||document.activeElement!==input||input.readOnly) return
    domEvent.preventDefault()
    write(key)
  })
  // 中文候选仅在提交时转发一次。输入法与无独立按键的文本插入只能输入文字，不由此提交命令。
  function text(event:CompositionEvent|InputEvent) {
    if (!event.isTrusted||!event.data||input.readOnly||document.activeElement!==input) return
    if ('inputType' in event&&(event.isComposing||event.inputType!=='insertText')) return
    if (!/[\x00-\x1f\x7f-\x9f]/.test(event.data)) write(event.data)
  }
  input.addEventListener('compositionend',text)
  input.addEventListener('beforeinput',text)
}

/** 新屏幕先只读，拿到原会话快照后再放开键盘。屏蔽输出提供的系统链接与剪贴板指令。 */
function screen(host:HTMLElement) {
  const term=new Terminal({
    disableStdin:true,scrollback:1500,fontSize:13,fontFamily:'Consolas, "Microsoft YaHei UI", monospace',
    theme:{background:'#20222c',foreground:'#f7f8fb',cursor:'#dcd5ff',selectionBackground:'#6551d9'},
    linkHandler:{activate:()=>{}}
  })
  const fit=new FitAddon()
  term.loadAddon(fit)
  term.open(host)
  // OSC 8 和 52 只作丢弃处理。即便以后装载其他扩展，也不能从输出触发链接或读写系统剪贴板。
  for (const id of [8,52]) term.parser.registerOscHandler(id,()=>true)
  return {term,fit}
}

/** 根据实际可见区域同步字符尺寸。收起与离开均解除观察，布局变化不产生按键，也不变更目录。 */
function watchSize(host:HTMLElement,fit:FitAddon,term:Terminal,resize:(cols:number,rows:number)=>void) {
  const observer=new ResizeObserver(()=>{
    if (!host.clientWidth||!host.clientHeight) return
    const size=fit.proposeDimensions()
    if (!size) return
    // 和主进程的窗口约束一致，避免极宽屏超出协议导致中断。
    const cols=Math.min(size.cols,500),rows=Math.min(size.rows,250)
    if (cols===term.cols&&rows===term.rows) return
    term.resize(cols,rows)
    if (!term.options.disableStdin) resize(cols,rows)
  })
  observer.observe(host)
  return observer
}

/** 逐项核权并依次发送。首键入队就锁定会话选择，直到最后一个输入回执，避免收起时只送出半条命令。 */
function inputQueue(term:Terminal,fail:Report,waiting:(pending:boolean)=>void) {
  let previous=Promise.resolve(),inputs=0,closed=false
  /** 缩放和输入共享顺序，但仅缩放时仍能收起。等待前一项的按键不允许跨项目或在失权后继续发送。 */
  function send(command:Extract<TerminalCommand,{kind:'input'|'resize'}>) {
    if (closed||term.options.disableStdin) return
    const input=command.kind==='input'
    if (input&&++inputs===1) waiting(true)
    previous=previous.then(async()=>{
      // 每次轮到此项都重新核对显示端是否仍有权发送。回执未到时离开，旧回执也不能解锁新屏幕。
      if (closed) return
      if (!term.options.disableStdin) {
        const reply=await terminalRequest(command)
        if (closed) return
        // 关窗中断也必须走整批取消。若只忽略这一键，用户取消关闭后排队的回车可能直接执行半条命令。
        if (reply.error) return fail(reply.error)
      }
      // 进程已退出时队列中未发送的字符作废，绝不重新投给下一个会话。
      if (input&&--inputs===0) waiting(false)
    })
  }
  /** 离开、失权或通信失败立即取消未发按键，不能为了等回执阻塞页面卸载，也不缓存输入用于重试。 */
  function cancel() {
    closed=true
    if (inputs) waiting(false)
    inputs=0
  }
  return {send,cancel}
}

/** 展开时按会话序号衔接快照与增量。waiting 只通知本面板有输入待核实，不向上层传递按键正文。 */
export function useManualTerminal(session:TerminalView,report:Report,waiting:(pending:boolean)=>void) {
  const {scopeId,resourceId,sessionId}=session
  const host=useRef<HTMLDivElement>(null)
  const [truncated,setTruncated]=useState(false)
  useLayoutEffect(()=>{
    const target={scopeId,resourceId,sessionId}
    const node=host.current!
    const focused=document.activeElement
    const {term,fit}=screen(node)
    const pending:TerminalEvent[]=[]
    const queue=inputQueue(term,fail,waiting)
    let sequence=-1,closed=false,observer:ResizeObserver|undefined

    /** 失去权限、连接中断和输入失败都先封闭当前屏幕。调用方收起以便用户主动重新核对。 */
    function fail(code:string) {
      if (closed) return
      closed=true
      queue.cancel()
      term.options.disableStdin=true
      report(code)
    }
    /** 只将本次匹配的增量写到显示端，收到结束状态后立即禁止键入，保留最后一屏供本人核对。 */
    function append(event:TerminalEvent) {
      if (closed||event.sequence<=sequence) return
      // 漏掉任一段控制序列可能使后续回显与真实命令不符，重新展开取快照后再继续。
      if (event.sequence!==sequence+1) return fail('OUTCOME_UNKNOWN')
      sequence=event.sequence
      if (event.session.status!=='running') term.options.disableStdin=true
      if (event.data) term.write(event.data)
    }
    // 服务先回传的增量需等快照序号确定后再筛选，避免重复显示或错误裁掉末尾字符。
    const release=window.onManualTerminal?.(event=>{
      if (closed||!matches(target,event.session)) return
      if (sequence<0) pending.push(event)
      else append(event)
    })
    // 在原窗口尺寸下回放快照，再按当前宽度调整。未完成权限核对时键盘、窗口调整均不送入进程。
    void terminalRequest({kind:'attach',...target}).then(reply=>{
      if (closed) return
      const current=reply.session
      if (reply.error||!current||!matches(target,current)||reply.sequence===undefined) return fail(reply.error??'OUTCOME_UNKNOWN')
      sequence=reply.sequence
      // 截断的快照必须明示，避免把缺失的早期输出当作从来没有执行。
      setTruncated(!!reply.truncated)
      term.resize(current.cols,current.rows)
      if (reply.output) term.write(reply.output)
      // 初始输入权由附着回执给出，排队中的结束事件可以进一步收紧它。
      term.options.disableStdin=current.status!=='running'
      pending.splice(0).forEach(append)
      manualKeys(term,data=>queue.send({kind:'input',...target,data}))
      observer=watchSize(node,fit,term,(cols,rows)=>queue.send({kind:'resize',...target,cols,rows}))
      // 若用户在等待期间已经点到其他区域，不能把接下来的正文误当作终端命令。
      if (!term.options.disableStdin&&document.activeElement===focused) term.focus()
    })
    // 未返回的旧回复也要作废，防止快速切换目录或项目后重绘上一个会话。
    return ()=>{closed=true;queue.cancel();release?.();observer?.disconnect();term.dispose()}
  },[scopeId,resourceId,sessionId,report,waiting])
  return {host,truncated}
}
