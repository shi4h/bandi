import {readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {setTimeout as wait} from 'node:timers/promises'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {bind} from './w20-docdesk.mjs'
import {expiryFailureProof,expiryProof,expiryShots,expiryStages,validTime} from './w20-doc-expire-proof.mjs'
import {readDraft} from './w20-doc-expire-read.mjs'
import {question} from './w20-paper.mjs'
import {identity,expected} from './w20-project-originals.mjs'
import {expiryGuard} from './w20-expire-runtime.mjs'
import {usage} from './w20-window.mjs'

const modeName='doc-expire',proofName='doc-expire-proof.json'
const images=expiryShots[modeName].split(' ').map(step=>step+'.png')
const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']
const selected=['[1] 计划 6 月 18 日上线，周三再核对准备情况。','[2] 建议改到 6 月 20 日，等产品负责人确认。',
  '[3] A6  上线准备清单已完成首轮核对，最终日期待确认。']

/** 只传固定阶段短码给上层。窗口内容、正文、原件和内部身份不能用于构造异常。 */
function requireFact(ok,code){
  if(!ok)throw Error('DOC_EXPIRE_'+code)
}

/** 限定一组照片，只取受控宽度。等待前后不动窗口，遮住本机标识、题号、回复和草案中的答复副本。 */
function capture(ui,output,desk){
  const {page,root}=ui,shots=[]
  /** 先核原件和单窗，再核实际布局、遮罩和图片尺寸。任意额外调用都不能改写同批照片。 */
  async function shot(width,step){
    desk.check()
    requireFact(width===[1440,1280,1280,1024][shots.length]&&
      (shots.length?step===undefined:step==='本次选区'),'ORDER')
    safeJson((await page.locator('body').innerText()).replaceAll(root,'').replaceAll('\\','/'))
    // 只接受原尺寸、无横向截断的界面。不得通过截图注入样式替换显示结果。
    requireFact(await page.evaluate(size=>innerWidth===size&&innerHeight===900&&
      [document.documentElement,...document.querySelectorAll('dialog[open],.decision .choices,.taskOffer')]
        .every(node=>node.scrollWidth<=node.clientWidth+1),width),'LAYOUT')
    const mask=[page.getByText(root),page.locator('textarea,.history .user,.history .msg,.reference .small,.delivery > div:nth-child(2),'+
      '.reviewBox .pair small,.taskOffer .spread b,.questionBody p,.reviewBox .pair:nth-child(4) .excerpt')]
    // 限定被选片段可以展示，自由输入、模型返回及文件版本摘要不进入可审阅资料。
    const bytes=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
    desk.check()
    const name=images[shots.length],path=join(output,name)
    writeFileSync(path,bytes,{flag:'wx'})
    checkImage(path,width)
    shots.push(name)
  }
  return {shot,shots}
}

/** 核实普通四证、一答已结束，另行明确核验四题。冻结同一物理计量文件，后续连申请验证都不得新增一笔。 */
async function verify(ui,article,desk){
  const {page,profile}=ui,region=article.getByRole('region',{name:'只读文档验证'})
  const status=()=>page.evaluate(()=>window.bandi.documentCheck('status'))
  desk.check()
  usage(profile,expiryStages.slice(0,5))
  requireFact(same(await status(),{state:'idle'}),'PRIOR')
  await button(region,'验证文档生成').click()
  const ready=region.getByText(/文档生成已验证/)
  await ready.or(region.getByText(/上次核验不可用/)).waitFor({timeout:165000})
  // 采用文档宿主实际到期时间。问答自己的到期与重验不具备生成资格。
  const ticket=await status()
  requireFact(await ready.isVisible()&&ticket?.state==='ready'&&Number.isSafeInteger(ticket.expiresAt)&&
    ticket.expiresAt>Date.now()&&ticket.expiresAt<=Date.now()+120000,'VERIFY')
  const path=join(profile,'meter.jsonl'),id=identity(path,true),rows=usage(profile,expiryStages),bytes=readFileSync(path)
  /** 前后均核实原件和完整计量，既不重读另一批，也不截掉新增的末尾请求。 */
  function ledger(){
    desk.check()
    expected(path,bytes,id)
    requireFact(same(usage(profile,expiryStages),rows),'METER')
    return rows
  }
  ledger()
  return {ticket,status,ledger}
}

/** 打开来自唯一答复的快捷草案，仅执行重选原件。提交控件只做状态检查，整个驱动没有点击生成的通路。 */
async function review(ui,article,desk){
  await button(article,'转为任务').click()
  const draft=ui.page.getByRole('dialog',{name:'单步任务草案'})
  await draft.getByText('快捷核对 · 未保存',{exact:true}).waitFor()
  const submit=button(draft,'确认并生成初稿')
  requireFact(await submit.isVisible()&&await submit.isDisabled(),'EARLY')
  // 用第二次系统选框核对此次三件，不复用问答时的选择授权。
  await button(draft,'重选并核实原件').click()
  await desk.pick(ui,'review')
  await draft.getByText('原件已核实',{exact:true}).waitFor()
  const offer=draft.locator('.taskOffer'),text=await offer.innerText()
  requireFact(['第三方 HTTP 中转','任务额度 1 次','可能计费','独立只读生成一次'].every(part=>text.includes(part))&&
    same(await offer.locator('.delivery .excerpt').allTextContents(),selected),'OFFER')
  return draft
}

/** 比较任务摘要、问题和回答原文、三处引用、数据库同版本印记。仅返回内存印记，不回传任何聊天内容。 */
async function snapshot({ui,article,draft,desk}){
  const summary=draft.getByRole('region',{name:'任务摘要'})
  const [criteria,message]=await summary.locator('.pair .excerpt').allTextContents()
  const view={goal:await summary.locator('h3').textContent(),criteria,question:await article.locator('.user').textContent(),
    answer:await article.locator('.msg').textContent(),refs:await summary.locator('.pair .flex').allTextContents(),
    versions:await summary.locator('.pair small').allTextContents()}
  requireFact(await draft.getByText('草案 v1 · 未派发',{exact:true}).isVisible()&&
    view.goal==='整理带出处的周报'&&criteria==='引用全部选中片段，列出冲突和需要谁确认的事项。'&&
    view.answer&&view.answer===message&&view.question&&view.versions.length===3&&
    same(view.refs,desk.names.map((name,i)=>name+' · '+locations[i])),'CONTENT')
  // 只读本人本批个人工作区，不接受取消后新建的同文草案或仅在内存保留的历史答复。
  desk.check()
  const {profile,database}=ui
  const stamp=await ui.app.evaluate(readDraft,{profile,database,view})
  requireFact(/^[a-f0-9]{64}$/.test(stamp),'STAMP')
  return stamp
}

/** 在原面板内读取按钮状态和背景文档验证文案。只走 DOM，不在到期观测前主动向宿主要新状态。 */
async function controls(draft,article){
  const submit=button(draft,'确认并生成初稿')
  const verify=article.locator('[aria-label="只读文档验证"]')
  requireFact(await draft.isVisible()&&!await draft.locator('[role=alert]').count()&&await submit.count()<=1,'PANEL')
  const text=await verify.textContent()
  // 背景处于模态窗外，按控件内容区分未验证和校验失败，不把模态窗遮挡当成按钮撤下。
  return {enabled:await submit.isVisible()&&await submit.isEnabled(),
    label:await draft.getByText('原件已核实',{exact:true}).isVisible(),
    ready:text.includes('文档生成已验证'),idle:text.includes('验证文档生成')&&!text.includes('上次核验不可用')}
}

/** 接受前后两份只读观测。自然到期和旧按钮失效分开判断，旧资格滞留需要留下原状态，不能当成功。 */
export function observe(before,after,clock){
  requireFact(same(before,{enabled:true,label:true,ready:true,idle:false}),'BEFORE')
  requireFact(after?.idle===true&&after.ready===false&&typeof after.label==='boolean'&&
    typeof after.enabled==='boolean','NATURAL')
  const {remaining,elapsed,wall}=clock
  // 单调时钟与系统时间必须一致，睡眠或人为跳时不能替代在原窗等过实际期限。
  requireFact(validTime(remaining,elapsed)&&Number.isSafeInteger(wall)&&wall>=remaining&&Math.abs(elapsed-wall)<=1000,'CLOCK')
  return {到期前可确认:true,核对时剩余毫秒:remaining,自然等待毫秒:elapsed,原窗原面板:true,资格自然失效:true,
    过期后旧按钮可用:after.enabled,旧提示仍在:after.label}
}

/** 在同一主窗原面板等到真实过期，多留两轮轮询。等候期间不调桥接、不刷新、不按键、更不暂停任何回执。 */
async function expire(context,license,shot){
  const {draft,article,ui}=context
  const handle=await draft.elementHandle()
  const before=await controls(draft,article)
  requireFact(same(await license.status(),license.ticket),'TICKET')
  license.ledger()
  await shot(1280)
  // 自此至首次到期读数不请求宿主状态。用同一个面板实例防止换窗、重开或删除后重建造成误判。
  const start=Date.now(),zero=performance.now(),remaining=license.ticket.expiresAt-start
  requireFact(remaining>0&&remaining<=120000&&before.enabled&&before.label&&before.ready&&!before.idle,'BEFORE')
  while(performance.now()-zero<remaining+2500)
    await wait(Math.ceil(remaining+2500-(performance.now()-zero)))
  const elapsed=Math.floor(performance.now()-zero),wall=Date.now()-start
  requireFact(await handle.evaluate(node=>node.isConnected&&node.open&&node.matches(':modal')),'REPLACED')
  const after=await controls(draft,article)
  await shot(1280)
  // 截图时仍应为同一状态。拍照后才读取宿主，拒绝仅靠页面旧按钮消失或主动查询造成的失效。
  requireFact(same(await controls(draft,article),after)&&ui.errors.length===0,'CHANGED')
  requireFact(same(await license.status(),{state:'idle'}),'STATUS')
  license.ledger()
  return observe(before,after,{remaining,elapsed,wall})
}

/** 只点标题栏关闭，绝不点“取消草案”。重看同一历史答复，确认失效已生效且能按原摘要回查。 */
async function revisit(context,stamp,shot){
  const {draft,article,ui}=context
  requireFact(stamp===await snapshot(context),'LOST')
  await button(draft,'关闭单步任务草案').click()
  await draft.waitFor({state:'hidden'})
  await resize(ui,1024)
  await button(article,'转为任务').click()
  await draft.getByText('草案 v1 · 未派发',{exact:true}).waitFor()
  requireFact(await draft.getByText(/仅保存本地草案。引擎尚未通过验证/).isVisible()&&
    (await draft.locator('.taskOffer').count())===0&&await button(draft,'确认并生成初稿').isDisabled(),'REOPEN')
  // 即使旧按钮滞留也不触碰。只读回查与原库都要保留同版本，不能以重开后的正确状态覆盖原观察。
  requireFact(same(await controls(draft,article),{enabled:false,label:false,ready:false,idle:true})&&
    await snapshot(context)===stamp,'RESTORE')
  await shot(1024)
}

/** 驱动一库一启的原问题与到期核对。只向外部提交本人选过的虚构问答和两组验证，不申请文档生成。 */
async function run(ui,output,guard){
  requireFact(ui.git===true&&ui.acceptance==='desk'&&ui.project===undefined&&ui.projectDelivery===false,'ROLE')
  const watch=watchMainWindow(ui)
  try{
    const desk=bind(ui,guard)
    const {shot,shots}=capture(ui,output,desk)
    ui.page.setDefaultTimeout(16000)
    await resize(ui,1440)
    // 两个选框都只从本轮普通工作区取材。文档验证单列，不能拿个人问答资格代替。
    const article=await question(ui,shot,desk.pick,desk.names)
    const license=await verify(ui,article,desk)
    await resize(ui,1280)
    const draft=await review(ui,article,desk)
    const context={ui,desk,article,draft},stamp=await snapshot(context)
    const facts=await expire(context,license,shot)
    await revisit(context,stamp,shot)
    requireFact(!ui.errors.length&&same(shots,images)&&same(readdirSync(output).sort(),[...images].sort()),'END')
    license.ledger()
    return {facts,shots,extra:watch.check(),ledger:license.ledger}
  }finally{watch.end()}
}

/** 只对一次完整观测生成脱敏凭证。原按钮或核实提示滞留时先留独占失败证据，永不将其作为可归档的通过报告。 */
export function conclude({facts,shots,extra,ledger},save){
  const 结果={普通答复:1,选材:'本机系统选框',自建原件:2,三件选取:2,核实选段:3,草案版本:1,...facts,
    草案与来源未变:true,重看仅本地:true,生成点击:0,任务:0,生成:0,文档重验:0,核对后新增计量:0,
    额外窗口:extra,截图:shots,实传:ledger()}
  const report={操作:'脚本代点',来源:'真实第三方 Codex',结果}
  // 正式归档仅接收撤下旧决定的成功态。失败留件仍按同一白名单检查，禁止塞入自由字段或写回任何库表。
  requireFact(typeof 结果.过期后旧按钮可用==='boolean'&&typeof 结果.旧提示仍在==='boolean','RESULT')
  const stale=结果.过期后旧按钮可用||结果.旧提示仍在
  if(stale){
    expiryFailureProof(modeName,report)
    save(safeJson(report))
    throw Error(结果.过期后旧按钮可用?'DOC_EXPIRE_STALE_ENABLED':'DOC_EXPIRE_STALE_LABEL')
  }
  expiryProof(modeName,report,()=>{})
  safeJson(report)
  return report
}

/** 实装文档到期入口。先按文档模式核验运行时和原根，再独立核对选材与草案，返回本次观察，不重开或重试。 */
export async function docExpire({mode,launch,runtime,output,stage}){
  const guard=expiryGuard(modeName,{mode,output,runtime,stage})
  const ui=await launch({mode:'desk',runtime})
  let seen
  try{seen=await run(ui,output,guard)}
  finally{
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  // 退出后仍须重新核计量，含退出时的任何新增请求都会阻断成功、保留本批供复核。
  return conclude(seen,text=>{
    guard()
    writeFileSync(join(tmpdir(),proofName),text,{flag:'wx'})
  })
}
