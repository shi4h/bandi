import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {button} from './home-check.mjs'
import {bind} from './w20-qualification.mjs'
import {ask,checkPaused,ledger,observe,shown} from './w20-exit-ask.mjs'
import {safeJson,checkImage} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const labels={unknown:'待核实',completed:'已完成',failed:'失败'}

/** 只接受同版问答宿主的四道成功验证及至多一条普通题。停止可能早于整流计量，缺失的用量只记未知。 */
export function measurements(data){
  assert.ok(data.endsWith('\n'))
  const rows=data.slice(0,-1).split('\n').map(line=>JSON.parse(line))
  assert.ok([4,5].includes(rows.length))
  const checked=rows.map((row,i)=>{
    // 禁止接收夹带文本、身份或其他用途的计量。不得用第三方 HTTP 成功代替正式交付成功。
    const {stage,status,elapsedMs,requestBytes,responseBytes,tokens}=row
    assert.ok(isDeepStrictEqual(row,{op:'meter',stage,status,elapsedMs,requestBytes,responseBytes,tokens}))
    assert.equal(stage,i===4?'ask':'verify')
    assert.ok(status===null||Number.isSafeInteger(status)&&status>=100&&status<600)
    // 核验必须真的有请求与响应。普通题断开后可能只有部分数字，不能据此推断已停止计费。
    for(const value of [elapsedMs,requestBytes,responseBytes])assert.ok(Number.isSafeInteger(value)&&value>=0)
    assert.ok(tokens===null||Number.isSafeInteger(tokens)&&tokens>=0)
    if(i<4)assert.ok(status===200&&requestBytes&&responseBytes)
    return {用途:stage,状态:status,耗时毫秒:elapsedMs,请求字节:requestBytes,响应字节:responseBytes,实报Token:tokens,费用:null}
  })
  // 只有结束计量完整写入的普通题才有独立条目，其余情况按无证据处理。
  return {验证:checked.slice(0,4),普通题:checked[4]??null}
}

/** 原始数字计量只保留在内存，比较同一原件、长度和内容。普通工作区不依赖专用的领取记录。 */
function freeze(profile){
  const file=join(profile,'meter.jsonl')
  const stamp=()=>{
    const stat=lstatSync(file,{bigint:true})
    assert.ok(stat.isFile()&&stat.nlink===1n&&stat.ino>0n&&realpathSync.native(file)===file&&stat.size<8192n)
    // 同名文件重建或写回相同内容也不是原始计量未变。
    return [stat.dev,stat.ino,stat.birthtimeNs,stat.size,stat.mtimeNs].join('/')
  }
  // 首次读取和每次冷启前后都要重验，防止把同路径替身、追加计量或截断计量判为无重发。
  const initial=stamp(),bytes=readFileSync(file)
  const result=measurements(bytes.toString('utf8'))
  function check(){
    assert.ok(stamp()===initial&&readFileSync(file).equals(bytes)&&stamp()===initial)
  }
  // 先核定读取期间的连续性，再交给后续关窗与重开复验。
  check()
  return {result,check}
}

/** 将已核对的原题、正式事件和窗口观察相互印证。只统计实际增量，先完成或被动失联均不能记为在途停止。 */
export function outcome({question,marker},{record,events},live,metrics){
  const {observed,clicked,prefix}=live
  assert.ok(Object.hasOwn(labels,record.state)&&record.question===question&&question.includes(marker))
  assert.ok(typeof observed==='boolean'&&typeof clicked==='boolean'&&(!clicked||observed))
  assert.ok(typeof prefix==='string'&&observed===!!prefix&&record.text.startsWith(prefix))
  // 已显示的首段必须对应真实写入的累计位置，不能取末帧快照截一段冒充本次可见的增量。
  const deltas=events.slice(0,-1)
  assert.ok(deltas.every((row,i)=>row.kind==='delta'&&row.textLength>(deltas[i-1]?.textLength??0)))
  if(observed)assert.ok(deltas.some(row=>row.textLength===prefix.length))
  if(record.state==='unknown')assert.equal(record.text.length,deltas.at(-1)?.textLength??0)
  // 已完成要求整题成功收件。其他终态仍保留实际计量或空值，不补一条猜测的终态用量。
  if(record.state==='completed')assert.ok(metrics.普通题?.状态===200&&metrics.普通题.请求字节&&metrics.普通题.响应字节)
  return {场景:'T12',本地受理:1,本地领取:1,实传:metrics,在途可见:observed,点击停止跟踪:clicked,
    增量事件:deltas.length,正文字符:[...record.text].length,题号命中:record.text.includes(marker),
    本机状态:labels[record.state],在途停止已观察:observed&&clicked&&record.state==='unknown',远端停止:null}
}

/** 检查启动器登记和同库重开身份。仅允许本次新建目录和同一个固定运行时，不允许预检、旧库或断开客户端替代。 */
function setup(output,runtime,local=false){
  const root=realpathSync.native(tmpdir())
  assert.ok(process.env.BANDI_WIN_ACCEPTANCE===(local?'stage':'installed')&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(typeof runtime==='string'&&runtime===process.env.BANDI_CODEX_RUNTIME&&runtime!=='{}')
  assert.ok(output===join(root,'shots')&&lstatSync(output).isDirectory()&&realpathSync.native(output)===output)
  // 控制器只签发一份试验工作区。已有登记不能用于读账或回放本次发题。
  assert.equal(readdirSync(output).length,0)
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(root,name),{throwIfNoEntry:false}))
  const marker='STOP-'+randomBytes(6).toString('hex').toUpperCase()
  // 长故事也可能含推理项而不可预览。换独立的虚构誊写题，仍只在主窗收到真实片段时停止，不修改回报或准入。
  // 本机环回仍需匹配原有固定题。两种来源都必须看到真实持久化增量，终态先到仍按未观察报告。
  const question=local?
    '虚构题号 '+marker+'。请在正文开头原样写出本题号，再用约 500 字连续讲述一盏纸灯在虚构月港旅行的故事，分成四个清晰的自然段，不加小标题。':
    '请逐字抄写这段虚构的月港见闻，从题号开始，不要解释。\n'+marker+'。'+
    '清晨的月港有轻雾，纸鸢铺刚开门，几只白色的小鸟停在屋檐。青石路上的水洼映着一排红色的小伞。'+
    '阿禾把画好的风筝挂在铺子门前。风从河面慢慢吹来，带着一阵淡淡的桂花香。沿岸的船工把缆绳挽在木桩上。'+
    '石桥边的孩子追着影子跑过来，又停在纸鸢前。一个选了浅蓝的鲸鱼，一个喜欢金色的燕子，最小的想画一片云。'+
    '午后的阳光移到窗边。纸鸢铺里铺开了新裁的白纸，几支细笔晾在竹筒上，小木桌上还摆着一碟新烤的点心。'+
    '天色暗下来时，他们沿着河岸往回走。街角的灯逐盏亮起，木桥上还留着一只没放飞的纸星星，等着明早的风。'
  return {output,root,marker,question,files:[]}
}

/** 主窗同一题的首答和重开分别留图。遮蔽正文、问题、输入框、模型及身份信息，保留状态、暂停提示和入口。 */
async function capture(ui,work,width){
  const {page}=ui
  work.check(ui)
  work.meter.check()
  assert.ok(await page.evaluate(w=>innerWidth===w&&innerHeight===900&&document.documentElement.scrollWidth<=w+1,width))
  // 正文中的随机标记可能分散在多段，按完整消息区域遮蔽。
  const hidden='.history .user,.history .msg,.agentMeta .small,.reference .small,.delivery,.questionBody p,textarea[aria-label="草稿"],.verified small'
  // 仅检查本页未遮蔽文字。题号不应在其他位置再次出现，更不得把原生路径或配置原文留下。
  const visible=await page.locator('body').evaluate((node,selectors)=>{
    const copy=node.cloneNode(true)
    for(const item of copy.querySelectorAll(selectors+',script,style'))item.remove()
    return copy.textContent
  },hidden)
  // 截取前再排除正文以外的随机标记，防止窄屏布局另有摘要。
  assert.ok(!visible.includes(work.marker))
  safeJson(visible)
  const maskColor='#d9dbe6',mask=[page.locator(hidden)]
  const bytes=await page.screenshot({scale:'css',maskColor,mask})
  // 只写入这轮新开目录内的两张固定截图，不能复用上一题或改变图像大小凑档。
  const file='T12-普通工作区'+(width===1440?'首答':'重开')+'-'+width+'.png'
  work.check(ui)
  writeFileSync(join(work.output,file),bytes,{flag:'wx'})
  checkImage(join(work.output,file),width)
  work.files.push(file)
}

/** 按原问题展开可见回执。只有待核实时可以出现，计数必须与受理、增量和原题相符，两次查看均不重查客户端。 */
async function receipt(page,data){
  const article=page.locator('.history article')
  const entry=article.locator('details').filter({hasText:'查看本机回执'})
  if(data.record.state!=='unknown'){
    assert.equal(await entry.count(),0)
    return null
  }
  // 与独立只读核账交叉比对，避免误把“已经受理”当成真正完成或终态计费凭证。
  const count=data.events.filter(row=>row.kind==='delta').length
  await entry.locator('summary').click()
  assert.deepEqual(await entry.locator('p').allInnerTexts(),[
    '已受理 1 次 · 本机领取 1 次 · 已保存 '+count+' 段回报',
    '远端结果和费用未知。原会话续接未验证，重开只查本机记录。'
  ])
  assert.equal(await entry.locator('button,a').count(),0)
  return {受理:1,本机领取:1,增量:count,远端终态:null,费用:null,原生续接:false}
}

/** 首窗只发送一次。停止按钮交给已有观察器，确保从本人主会话产生回执，终态先到时不补问也不强造断线。 */
async function firstWindow(ui,work){
  assert.ok(dirname(ui.root)===work.root&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(ui.root)))
  work.check=bind(ui,work.output,false)
  work.check(ui)
  await ledger(ui,true)
  // 问答前先验证空库。只有在这处点击四道核验和本题确认，重开函数没有再次发送的分支。
  await ask(ui.page,work.question)
  // 本批等待正文完整题号，不把更早的匿名短片段当作原答复。终态先到仍保留原结论，不给新问题补发。
  const live=await observe(ui.page,work.question,work.marker)
  work.check(ui)
  const data=await ledger(ui)
  await shown(ui.page,data.record)
  // 失联后当前窗口应马上暂停。未收到普通题计量时允许保留未知，后续仍与原文件逐字对照。
  if(data.record.state==='unknown')await checkPaused(ui.page)
  work.data=data
  work.meter=freeze(ui.profile)
  work.report=outcome(work,data,live,work.meter.result)
  work.report.本机回执=await receipt(ui.page,data)
  await capture(ui,work,1440)
}

/** 失联重开后确实能本地保存独立草稿。只在本次新库查询当前回合所属聊天的原文相等性，禁止用按钮可见代替落库。 */
async function draft(ui,work){
  const {page,app,database,profile}=ui
  await checkPaused(page)
  const text='仅保存虚构草稿，等待核对纸灯的原回答。'
  await ui.field('草稿').fill(text)
  // 输入非空后仍需暂停，排除“仅因空输入不能发”的误判。等待自动同步，无需点击任何提交按钮。
  await page.locator('.compose').getByText('草稿已同步',{exact:true}).waitFor()
  await checkPaused(page)
  work.check(ui)
  assert.ok(await ui.field('草稿').inputValue()===text)
  // 只确认独立草稿的保存，不返回任何聊天内容或身份。
  const saved=await app.evaluate(({app},{profile,database,text,attempt})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile)throw Error('INVALID_WINDOW')
    // 只读连接原库，按本次回合的范围和聊天联合检查，其他同名对话不计入。
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      return db.prepare(`SELECT count(*) n FROM chats c JOIN visible_history h ON h.chat=c.id AND h.scope=c.scope
        WHERE h.attemptId=? AND c.title='主会话' AND c.body=?`).get(attempt,text).n===1
    }finally{db.close()}
  },{database,profile,text,attempt:work.data.record.attemptId})
  // 必须在应用关闭前确认已持久化，不能依赖退出时刷新。
  assert.ok(saved)
  return true
}

/** 原库重开完整工作区。新客户端通道处于未验证的 idle，不能把专用断管角色的 blocked 当作本轮通过。 */
export async function freshDesk(page,state){
  if(state==='unknown')await checkPaused(page)
  else{
    assert.ok(state==='completed'||state==='failed')
    // 终态已到时允许主动发起新的验证，但原发送确认仍须失效。
    await button(page,'验证第三方 Codex').waitFor()
    assert.equal(await button(page,'确认发送').count(),0)
  }
  // 只查现有本机状态。再次点击验证本身就可能计费，不能用重新验证证明原资格已消失。
  assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'idle'})
}

/** 先回查同一原回合、原增量与全文，再另验未决时的保存。只允许查询和本地改稿，原计量与事件不得变化。 */
async function secondWindow(ui,work){
  const {page}=ui,{record}=work.data
  assert.ok(ui.app!==work.first.app&&ui.child!==work.first.child&&ui.folder===work.first.folder)
  work.check(ui)
  work.meter.check()
  // 进入主会话只查看原题，不能主动发起验证或重新选取历史记录。
  await button(page.locator('nav.side'),'主会话').click()
  // 原稿必须因上次受理而清空，已显示回答则应逐字保留。检查后才进入保稿反例。
  await shown(page,record)
  assert.deepEqual(await receipt(page,work.data),work.report.本机回执)
  if(process.env.BANDI_WIN_ACCEPTANCE==='stage'&&record.state==='unknown'){
    // 不调用实装上游。只有本机监听器在场时才发出旧视图验证请求，证明被拒时没有建立第二轮核验。
    assert.deepEqual(await page.evaluate(()=>window.bandi.codex('verify')),{state:'blocked'})
  }
  await freshDesk(page,record.state)
  assert.ok(isDeepStrictEqual(work.data,await ledger(ui)))
  const retained=record.state==='unknown'?await draft(ui,work):null
  await capture(ui,work,1280)
  // 切换窗口和编辑草稿均不能沿用原资格，任何附加验证或新增领取都使本组失败。
  await freshDesk(page,record.state)
  assert.ok(isDeepStrictEqual(work.data,await ledger(ui)))
  work.report.重开={原库重开:true,同一受理:true,原文一致:true,本机状态:labels[record.state],
    新增领取:0,新增计量:0,验证资格沿用:false,新增窗口:0,宽度:[1440,1280],待核实保稿:retained}
}

/** 两次均由主控签发普通桌面身份。首窗完全退出才可重开，任何步骤失败均结束本次试验，不做重试。 */
async function open({launch,runtime},work,reopen){
  const ui=await launch({mode:'desk',runtime})
  let monitor
  try{
    // 应用和窗口均由同一控制器本次创建，检查关闭前是否短暂开过其他窗口。
    monitor=watchMainWindow(ui)
    ui.page.setDefaultTimeout(16000)
    // 两档按实际主窗尺寸留证。监视整个运行期的主窗数，而非仅检查重开后的最后一帧。
    await resize(ui,reopen?1280:1440)
    if(reopen)await secondWindow(ui,work)
    else await firstWindow(ui,work)
    assert.deepEqual(ui.errors,[])
    assert.equal(monitor.check(),0)
  }finally{monitor?.end();await ui.app.close()}
  // 关闭后再比对一次原件、计量和进程结果，禁止回执尚未收尾就判定重开无补发。
  confirmTrialExit(ui.child)
  work.check(ui)
  work.meter.check()
  return ui
}

/** 安装前只按本人工作区检查本机回执与停发。环回计量占位不交付，须实际看到原题增量且由原按钮中止。 */
export async function localStop({launch,output,runtime}){
  const work=setup(output,runtime,true)
  work.first=await open({launch,runtime},work,false)
  assert.ok(work.report.在途停止已观察&&work.report.题号命中)
  await open({launch,runtime},work,true)
  // 本机验证请求也不能绕过待核实拦截。原监听只接受五笔，任何额外访问都使预检失败。
  return {来源:'本机环回截断',外发:0,本机回执:work.report.本机回执,重开:work.report.重开,截图:work.files}
}

/** 本次仅接受实际安装版、一批四道核验和一题。返回固定数字与观察结论，不输出题号、身份、正文或配置。 */
export async function run({launch,output,runtime}){
  const work=setup(output,runtime)
  work.first=await open({launch,runtime},work,false)
  await open({launch,runtime},work,true)
  assert.deepEqual(readdirSync(output).sort(),[...work.files].sort())
  // 整批截图之外不能夹带运行时原件和临时日志。
  const report={...work.report,截图:work.files}
  // 只在两次窗口均已确认退出后才交付固定回执，不把远端执行与本机收件混为一谈。
  safeJson(report)
  return report
}
