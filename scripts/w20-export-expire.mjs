import {lstatSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {setTimeout as wait} from 'node:timers/promises'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {bind} from './w20-docdesk.mjs'
import {guardCount} from './w20-doc-history-frame.mjs'
import {expiryGuard} from './w20-expire-runtime.mjs'
import {observeExport,exportSnapshot} from './w20-export-expire-frame.mjs'
import {exportExpiryShots,exportExpiryFailureProof,exportExpiryProof} from './w20-export-expire-proof.mjs'
import {run as paper} from './w20-paper.mjs'

const modeName='export-expire',proofName='export-expire-proof.json'
const names=exportExpiryShots[modeName].split(' ').map(name=>name+'.png')

/** 只向主控制器报告固定阶段。不让外部内容、系统选框路径或内部核对号进入失败信息。 */
function check(ok,reason){
  if(!ok)throw Error('EXPORT_EXPIRE_'+reason)
}

/** 复用快捷问答、生成、退回、验收和首次取消新建。仅允许四个原定选框，独占造好虚构旧稿即结束该段。
 * 此处刻意不进入通用脚本后半段的改稿、确认覆盖或重新选址，不把早退当成原导出用例通过。 */
export async function seedOnly(ui,desk,output,drive=paper){
  const stop=Symbol(),phases=['question','review','redo','create']
  let ready=false
  /** 通用脚本不得代为选中已有文件。只有本次专项的单次观察器就绪后才能进入第二次系统选址。 */
  async function pick(current,phase){
    check(current===ui&&phases.length>0&&phase===phases.shift(),'PICK_ORDER')
    await desk.pick(current,phase)
  }
  /** 只认首次新建已取消且未写入的旧稿构造时点。原任务的其他终态、异常均不能当作提前交接。 */
  function seed(text){
    check(!ready&&!phases.length&&text==='旧虚构稿','SEED')
    desk.seed(text)
    ready=true
    throw stop
  }
  const deny=()=>{throw Error('EXPORT_EXPIRE_EARLY_WRITE')}
  try{
    await drive({ui,output,full:false,pick,desk:{...desk,pick,seed,alter:deny,saved:deny}})
  }catch(error){
    if(error!==stop||!ready)throw error
    desk.ledger(4)
    return
  }
  throw Error('EXPORT_EXPIRE_EARLY_WRITE')
}

/** 两张原窗图保持同一尺寸，遮住保存位置、收件标识、自由文本和模型正文。旧决定的状态与提示须原样可读。 */
async function shot({ui,output,desk},index){
  const {page,root}=ui
  desk.ledger(5)
  safeJson((await page.locator('body').innerText()).replaceAll(root,'').replaceAll('\\','/'))
  check(await page.evaluate(()=>innerWidth===1280&&innerHeight===900&&
    [document.documentElement,...document.querySelectorAll('dialog[open],.releaseDecision')]
      .every(node=>node.scrollWidth<=node.clientWidth+1)),'LAYOUT')
  // 不注入样式，不滚动面板，避免到期前后改变布局或刷新起初可见的操作区。
  const mask=[page.getByText(root),page.locator('.releaseDecision bdi,.releaseRecord > p:first-child,.history .user,'+
    '.history .msg,.delivery > div:nth-child(2),.reference .small,.docActions .small[title],.footer .small[title],'+
    'textarea,[aria-label="文档正文"],.reviewBox .pair small')]
  const bytes=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  desk.ledger(5)
  const path=join(output,names[index])
  writeFileSync(path,bytes,{flag:'wx'})
  checkImage(path,1280)
}

/** 原预览只读检查。按钮被移除或禁用都不可再点，不能把整个窗口被遮住、错误提示或文档切换算作到期。 */
async function controls(modal){
  check(await modal.isVisible()&&await modal.getByText('文档 v3 · 已验收').isVisible()&&
    !await modal.locator('[role=alert]:visible').count(),'PANEL')
  const confirm=button(modal,'确认覆盖'),cancel=button(modal,'取消导出')
  check(await confirm.count()<=1&&await cancel.count()<=1,'DUPLICATE')
  const notice=modal.getByRole('status').filter({hasText:'导出预览已到期，请重新选择目标文件。'})
  return {过期后确认可用:await confirm.isVisible()&&await confirm.isEnabled(),
    过期后取消可用:await cancel.isVisible()&&await cancel.isEnabled(),重新选择提示:await notice.isVisible()}
}

/** 原图为保护任务号遮住整个页脚，本批另裁取同窗提示。只读可见纯文本，绝不截图其他状态、路径或未脱敏页面。 */
async function noticeProof({ui,modal,desk}) {
  const text='导出预览已到期，请重新选择目标文件。'
  const notice=modal.getByRole('status').filter({hasText:text})
  const clip=await notice.evaluate((node,expected)=>{
    if(node.children.length||node.textContent?.trim()!==expected)return
    const {x,y,width,height}=node.getBoundingClientRect()
    // 严格限定在当前视口内的提示文本行，不注入样式、不滚动、不激活已经失效的操作。
    if(x<0||y<0||width<1||height<1||x+width>innerWidth||y+height>innerHeight)return
    for(const top of [y+1,y+height/2,y+height-1])
      for(const left of [x+1,x+width/2,x+width-1])
        if(document.elementFromPoint(left,top)!==node)return
    return {x,y,width,height}
  },text)
  check(clip,'NOTICE_AREA')
  const bytes=await ui.page.screenshot({clip,scale:'css'})
  // 只在前后状态与原目标一致后落到当批独占位置，目录内的整页图仍沿用原有遮罩与逐图校验。
  check((await notice.textContent())?.trim()===text&&await notice.isVisible(),'NOTICE_CHANGED')
  desk.ledger(5)
  writeFileSync(join(tmpdir(),'export-expire-notice.png'),bytes,{flag:'wx'})
}

/** 固定本次虚构目标的物理身份、内容和最后修改时间。重复选址或写回相同短稿均不计为未写入。 */
function freeze(ui,desk){
  const file=join(ui.root,'文档导出','文档-v3.md')
  desk.ledger(4)
  const stamp=lstatSync(file,{bigint:true}).mtimeNs
  return ()=>{
    const rows=desk.ledger(5)
    check(lstatSync(file,{bigint:true}).mtimeNs===stamp,'FILE_CHANGED')
    return rows
  }
}

/** 在固定原库、唯一保存框计数与同一任务绑定下只读核对旧账。只返回本次前后比较所需的内存摘要。 */
async function snapshot({ui,ledger},binding){
  const {app,profile,database}=ui
  ledger()
  check(await app.evaluate(guardCount,profile)===2,'PICK_COUNT')
  const stamp=await app.evaluate(exportSnapshot,{profile,database,binding})
  ledger()
  check(typeof stamp==='string'&&/^[a-f0-9]{64}$/.test(stamp),'SNAPSHOT')
  return stamp
}

/** 只通过安装版原按钮和系统选框实际选中第二份旧稿。观察器必须捕获原号，无号、空目标或换件均拒绝。 */
async function select(ctx,listener){
  const {ui,desk,modal}=ctx
  await button(modal,'导出 Markdown').click()
  await desk.pick(ui,'overwrite')
  const region=modal.getByRole('region',{name:'导出预览'})
  await region.waitFor()
  check(await region.locator('bdi').textContent()===join(ui.root,'文档导出','文档-v3.md')&&
    /^导出预览 · 文档 v3 · Markdown · UTF-8 · [1-9]\d* 字节$/.test(await region.locator('b').innerText()),'PREVIEW')
  await region.getByText('覆盖已有文件 · 原文件 '+Buffer.byteLength('旧虚构稿')+' 字节，覆盖后无法撤销。',{exact:true}).waitFor()
  // 到期前两个决定均应处于可操作状态；失败面板不能作为恢复成功的对照。
  const before=await controls(modal)
  check(before.过期后确认可用&&before.过期后取消可用&&!before.重新选择提示,'BEFORE')
  return listener.evaluate(state=>state.read())
}

/** 自原预览可用后自然静置五分钟余两秒。先观察、拍照再查同号取消；不能用主动刷新或拒绝回执改变原位证据。 */
async function observe(ctx,listener){
  const binding=await select(ctx,listener)
  const stamp=await snapshot(ctx,binding)
  const handle=await ctx.modal.elementHandle()
  await shot(ctx,8)
  const start=Date.now(),zero=performance.now()
  while(performance.now()-zero<302500)await wait(Math.ceil(302500-(performance.now()-zero)))
  const 自然等待毫秒=Math.floor(performance.now()-zero),墙钟毫秒=Date.now()-start
  check(await handle.evaluate(node=>node.isConnected&&node.open&&node.matches(':modal')),'REPLACED')
  const after=await controls(ctx.modal)
  await shot(ctx,9)
  if(after.重新选择提示)await noticeProof(ctx)
  // 核验前先留原界面和原文件，取消只允许原号一次；已经失效时服务必须拒绝且不能新增任何导出账。
  check(same(after,await controls(ctx.modal))&&stamp===await snapshot(ctx,binding),'CHANGED')
  const 原窗经过毫秒=await listener.evaluate(state=>state.cancel())
  check(stamp===await snapshot(ctx,binding),'WRITTEN')
  return {自然等待毫秒,墙钟毫秒,原窗经过毫秒,...after}
}

/** 入口只接受当批实装普通个人工作区。先验四个原生选框锁和零次保存，再发起一次快捷文档试验。 */
async function run(ui,output,guard){
  check(ui.git===true&&ui.acceptance==='desk'&&ui.project===undefined&&ui.projectDelivery===false,'ROLE')
  const watch=watchMainWindow(ui)
  try{
    const desk=bind(ui,guard)
    check(await ui.app.evaluate(guardCount,ui.profile)===0,'PICK_GUARD')
    ui.page.setDefaultTimeout(16000)
    await resize(ui,1440)
    await seedOnly(ui,desk,output)
    check(await ui.app.evaluate(guardCount,ui.profile)===1,'PICK_COUNT')
    const ledger=freeze(ui,desk),modal=ui.page.getByRole('dialog',{name:'文档预览'})
    // 只在单次旧稿选择前安装处理器，不干预原问答、文档审批或首次真实选址。
    const listener=await ui.app.evaluateHandle(observeExport,ui.profile)
    let facts
    try{facts=await observe({ui,output,desk,modal,ledger},listener)}
    finally{try{await listener.evaluate(state=>state.dispose())}finally{await listener.dispose()}}
    check(!ui.errors.length&&same(readdirSync(output).sort(),[...names].sort()),'END')
    ledger()
    return {ledger,facts,extra:watch.check()}
  }finally{watch.end()}
}

/** 仅对真实完成的原位观察制作回执。旧按钮滞留、未提示重选分别留独占失败旁证，不改写成通过。 */
export function conclude({facts,ledger,extra},save){
  const 结果={路径:'快捷核对',普通答复:1,选材:'本机系统选框',自建原件:2,三件选取:3,任务:1,生成:2,手工修改:1,
    交付版本:3,验收:1,原生保存选址:2,新建取消未写:1,覆盖预览:1,预览有效毫秒:300000,到期前可确认:true,
    原窗原文档:true,...facts,原号取消核验:1,拒绝原因:'REVISION_CONFLICT',预览后导出新增:0,点击覆盖:0,写入:0,
    原目标未变:true,验收及导出新增计量:0,额外窗口:extra,截图:[...names],实传:ledger()}
  const report={操作:'脚本代点',来源:'真实第三方 Codex',结果}
  const reason=结果.过期后确认可用?'STALE_ENABLED':结果.过期后取消可用?'STALE_CANCEL':!结果.重新选择提示?'STALE_NOTICE':''
  if(reason){
    exportExpiryFailureProof(modeName,report)
    save(safeJson(report))
    throw Error('EXPORT_EXPIRE_'+reason)
  }
  exportExpiryProof(modeName,report,()=>{})
  safeJson(report)
  return report
}

/** 仅外层一次性入口调用。退出后再次核对目标与计量，入口收尾、选框或关窗失败不补开也不记录过期结论。 */
export async function exportExpire({mode,launch,runtime,output,stage}){
  try{
    const guard=expiryGuard(modeName,{mode,output,runtime,stage})
    const ui=await launch({mode:'desk',runtime})
    let result
    try{result=await run(ui,output,guard)}
    finally{await ui.app.close();confirmTrialExit(ui.child)}
    return conclude(result,text=>{
      guard()
      writeFileSync(join(tmpdir(),proofName),text,{flag:'wx'})
    })
  }catch(error){
    // 只保留已定义的专项阶段和系统选框短码。绝不转出断言原文、系统异常、路径或临时请求号。
    const code=error?.message
    if(typeof code==='string'&&/^EXPORT_EXPIRE_[A-Z_]{2,30}$/.test(code))throw Error(code)
    if(typeof code==='string'&&/^PICKER_(?:[2-8][0-9]|CLOSED|UNAVAILABLE)$/.test(code))throw Error('EXPORT_EXPIRE_PICKER')
    throw Error('EXPORT_EXPIRE_UNVERIFIED')
  }
}
