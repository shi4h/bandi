import {calls,facts} from './auth-proof.mjs'
import {ledger} from './review-proof.mjs'
import {holdView} from './w20-stale-view-frame.mjs'
import {viewFacts} from './w20-stale-view-proof.mjs'

/** 只在已获同窗双仓操作资格的变化反例执行。预检与实装不得互冒，重开的是面板，程序和任务都不能更换。 */
function original({ui,interactive,preflight,drift}){
  if(!interactive||!drift||ui.staleView!==true||ui.projectDelivery!==true||
    process.env.BANDI_W20_CANDIDATE!=='1'||process.env.BANDI_WIN_ACCEPTANCE!==(preflight?'stage':'installed')||
    ui.app.windows().length!==1||ui.app.windows()[0]!==ui.page||ui.errors.length)throw Error('STALE_VIEW_MODE')
}

/** 在同一个面板节点监听实际内容和权限变化。若先闪回再恢复，单看末帧会漏报，故连中途的解锁或替换也拒绝。 */
export function monitor(node){
  let changed=false
  const observer=new MutationObserver(()=>{changed=true})
  observer.observe(node,{subtree:true,childList:true,characterData:true,attributes:true,
    attributeFilter:['open','disabled','aria-disabled']})
  return {
    /** 给迟到回包和可能触发的本地绘制留出两帧，保持监视直至服务复读和页面复查均完成。 */
    async frames(){
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
    },
    /** 额外检查尚未投递的变化及原对象是否已移除，禁止换窗或换组件后仍沿用原观察。 */
    unchanged:()=>!changed&&!observer.takeRecords().length&&node.isConnected&&node.open,
    dispose:()=>observer.disconnect()
  }
}

/** 二版唯一应当开放的下一项是运行本版测试；未运行的说明、尚未核对的第二项以及旧测试不显示须同时成立。 */
async function untested(p){
  await p.state(2,'testing','运行本版测试')
  await p.absent('核对意见 01','核对意见 02','退回修改','模拟独立复核','允许两次验证和一次复核','提交本版验收','验收此版本')
  const opinions=p.body.locator('.opinions')
  if(await p.body.locator('.deliveryCheck,.deliveryChecks').count()||
    !await p.body.getByText('未执行，尚无本版测试回执。',{exact:true}).isVisible()||
    !/意见 01.*已核对/.test(await opinions.locator('details:not([open]) summary').innerText())||
    !(await opinions.locator('details[open] summary').innerText()).includes('意见 02'))throw Error('STALE_VIEW_PANEL')
}

/** 读取本批新库及原工作台执行计数；原始回执只由已有限定查询核对，不复制库、不改表。 */
async function evidence(ui){
  const {导出:task}=await ledger(ui)
  return {task,auth:await facts(ui,true),calls:calls(ui)}
}

/** 二版已核第一条后首次交还原响应。前后分别复核服务、页面和原始账本，任何变化均停止后续补测和交接。 */
async function finish(context,wire){
  original(context)
  const {ui,p}=context
  await untested(p)
  const before=await evidence(ui)
  const watch=await p.dialog.evaluateHandle(monitor)
  try{
    // 接收者仍是原来那次只读请求。不能把它作为新请求的答复，也不主动发送业务决定或触发刷新。
    await wire.evaluate(state=>state.release())
    await watch.evaluate(observer=>observer.frames())
    const counts=await wire.evaluate(state=>state.evidence())
    await untested(p)
    const after=await evidence(ui)
    // 二版响应不得靠程序重启或临时重绘纠正。只在原组件持续稳定时生成脱敏证明。
    original(context)
    if(!await watch.evaluate(observer=>observer.unchanged()))throw Error('STALE_VIEW_RENDER')
    return viewFacts(before,after,counts)
  }finally{
    try{await watch.evaluate(observer=>observer.dispose())}finally{await watch.dispose()}
  }
}

/** 暂存首版“重新核对”的真实只读答复。关闭交付面板后从同一任务重进；真实退回、补样及补测仍由原脚本逐项操作。 */
export async function staleView(context){
  original(context)
  const {ui,p,target:{scopeId,taskId,version}}=context
  await p.state(1,'ready','退回修改')
  const wire=await ui.app.evaluateHandle(holdView,{profile:ui.profile,target:{scopeId,taskId,version}})
  /** 异常也拆除当次监听；不向已失效的窗口继续投送，更不发第二条请求来弥补失败。 */
  async function dispose(){
    try{await wire.evaluate(state=>state.dispose())}finally{await wire.dispose()}
  }
  try{
    // 原面板的通用 click 会等待读取结束。本处刻意等待原服务应答而保持 UI 未决，核实“正在核对”才准关面板。
    await p.dialog.getByRole('button',{name:'重新核对',exact:true}).click()
    await wire.evaluate(state=>state.captured())
    const pending=p.dialog.getByText('正在核对交付记录…',{exact:true})
    // 主进程读取可能早于下一次绘制。仅等候现有提示渲染，不再次点击或另造读取。
    await pending.waitFor({state:'visible'})
    if(await p.body.count())throw Error('STALE_VIEW_WAIT')
    await p.close()
    await p.open(1,'ready','退回修改')
    original(context)
    return {finish:()=>finish(context,wire),dispose}
  }catch(error){
    await dispose()
    throw error
  }
}
