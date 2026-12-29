import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {button} from './home-check.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {safeJson} from './win-report.mjs'

const pending=new WeakMap()
const labels={unknown:'待核实',completed:'已完成',failed:'失败'}

/** 仅限当前安装驱动持有的全新只读试验工作区。核实文件本体，禁止替换根、同名副本及链接混入重开证据。 */
function identity({root,profile,database},output) {
  const parent=realpathSync.native(tmpdir())
  assert.ok(/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&dirname(root)===parent)
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite')&&output===join(parent,'shots'))
  return [root,profile,output,database].map((file,i)=>{
    const info=lstatSync(file,{bigint:true})
    assert.ok(realpathSync.native(file)===file&&info.ino>0n)
    assert.ok(i===3?info.isFile()&&info.nlink===1n:info.isDirectory())
    return [info.dev,info.ino,info.birthtimeNs].join('/')
  }).join('|')
}

/** 仅核对本题相邻的本机授权与数字计量。停止可能发生在计量前，此时请求用量未知，绝不能记为零或补发。 */
function usage(profile) {
  function local(name) {
    const path=join(profile,name),info=lstatSync(path)
    assert.ok(path===realpathSync.native(path)&&info.isFile()&&info.nlink===1&&info.size>0&&info.size<8192)
    return readFileSync(path,'utf8')
  }
  const permit=JSON.parse(local('exit.json'))
  assert.ok(permit.checks===4&&permit.asked===1&&Number.isSafeInteger(permit.bytes)&&permit.bytes>0)
  const meters=local('meter.jsonl').trim().split('\n').map(line=>JSON.parse(line))
  assert.ok([4,5].includes(meters.length))
  const rows=meters.map(({stage,status,elapsedMs,requestBytes,responseBytes,tokens},i)=>{
    assert.equal(stage,i===4?'ask':'verify')
    assert.ok(status===null||Number.isSafeInteger(status)&&status>=100&&status<600)
    for(const value of [elapsedMs,requestBytes,responseBytes])assert.ok(Number.isSafeInteger(value)&&value>=0)
    if(i<4)assert.ok(status===200&&requestBytes&&responseBytes)
    assert.ok(tokens===null||Number.isSafeInteger(tokens)&&tokens>=0)
    return {用途:stage,状态:status,耗时毫秒:elapsedMs,请求字节:requestBytes,响应字节:responseBytes,实报Token:tokens,费用:null}
  })
  return {验证:rows.slice(0,4),普通题:rows[4]??null,普通题投影字节:permit.bytes,普通题许可:1}
}

/** 只读原受理、领取和有序回执。题文、身份、答复留在内存用于逐次比对，结果中禁止带出。 */
export async function ledger({app,profile,database},empty=false) {
  const result=await app.evaluate(({app},{profile,database,empty})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)throw Error('INVALID_WINDOW')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try {
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233)throw Error('INVALID_STORE')
      const totals=['attempts','chat_history','queue_calls','auth_actions'].map(table=>db.prepare('SELECT count(*) n FROM '+table).get().n)
      // 启动前若库非空只传计数，不去查询原来的聊天。核对时仍要求唯一受理、一次领取且有原请求回执。
      if(empty||totals[0]!==1||totals[1]!==1)return {totals}
      const record=db.prepare(`SELECT h.requestId,h.attemptId,h.sessionId,h.turnId,h.seq,h.question,h.text,a.state
        FROM visible_history h JOIN attempts a ON a.id=h.attemptId AND a.scope=h.scope AND a.chat=h.chat
        JOIN receipts r ON r.id=h.requestId AND r.scope=h.scope AND r.chat=h.chat
        WHERE h.bot='research' AND h.engine='Codex' AND a.calls=1 AND h.selection='[]' AND h.sources='[]'`).get()
      const events=db.prepare('SELECT attemptId,seq,kind,state,textLength FROM chat_events ORDER BY seq').all()
      return {totals,record,events}
    }finally{db.close()}
  },{profile,database,empty})
  assert.deepEqual(result.totals,empty?[0,0,0,0]:[1,1,0,0])
  if(empty)return
  const {record,events}=result
  assert.ok(record&&Object.hasOwn(labels,record.state)&&events.length>0&&events.length===record.seq)
  assert.ok(events.every((event,i)=>event.attemptId===record.attemptId&&event.seq===i+1&&
    (i===events.length-1||event.kind==='delta'&&event.state==='running'&&event.textLength>0)))
  const end=events.at(-1)
  assert.ok(end.state===record.state&&end.textLength===record.text.length)
  assert.equal(end.kind,({unknown:'unknown',failed:'finished',completed:'snapshot'})[record.state])
  return {record,events}
}

/** 主会话验证只点一次。展示的收件人、四证、正文、资料和记忆必须满足独立虚构题投递要求。 */
export async function ask(page,question) {
  await button(page.locator('nav.side'),'主会话').click()
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  await button(panel,'验证第三方 Codex').waitFor()
  assert.ok((await panel.innerText()).includes('4 道虚构题')&&(await panel.innerText()).includes('可能计费'))
  await button(panel,'验证第三方 Codex').click()
  const ready=panel.getByText('第三方 Codex 已验证',{exact:true})
  await ready.or(panel.getByText(/验证不可用/)).waitFor({timeout:170000})
  assert.ok(await ready.isVisible())
  const draft=page.getByRole('textbox',{name:'草稿',exact:true})
  assert.ok(await draft.inputValue()===''&&!await page.locator('.history article,.compose .chip').count())
  await draft.fill(question)
  await button(page,'核对发送内容').click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await button(review,'确认发送').waitFor()
  assert.ok(await review.getByRole('group',{name:'本次消息'}).locator('p').textContent()===question)
  assert.deepEqual(await review.locator(':scope > .pair .mute').allInnerTexts(),Array(4).fill('当前配置已核实'))
  const body=await review.innerText()
  assert.ok(body.includes('本机已选第三方中转')&&body.includes('资料 0 字')&&body.includes('不含历史消息和记忆'))
  // 核验身份不证明系统强隔离。原窗须同时标明只读、禁止执行与未验证系统隔离，避免伪装成受控操作。
  for(const word of ['原生只读','禁止写入和执行命令','未验证系统级目录与网络隔离'])assert.ok(body.includes(word))
  await button(review,'确认发送').click()
}

/** 在指定页面核对原题，按可选的本题标识等到首段或终态。返回唯一一次停止观察，抢先完成不重试。 */
export async function observe(page,question,marker) {
  // 普通窗口有时在 13 字时就出现停止按钮，尚无法确认 17 字的完整题号。专用断管观察继续核对首个真实片段。
  const exact=marker!==undefined
  if(exact)assert.ok(typeof marker==='string'&&/^STOP-[A-F0-9]{12}$/.test(marker)&&question.split(marker).length===2)
  const article=page.locator('.history article')
  const terminal=article.locator('.pill').filter({hasText:/^(已完成|失败|待核实)$/})
  await article.locator('.user').waitFor()
  assert.ok(await article.locator('.user').textContent()===question)
  // 题号已限定为固定长度的安全字符。仅检查当前答复开头，问题、历史或后文提及的同号均不算。
  const body=article.locator('.msg')
  const ready=exact?body.filter({hasText:new RegExp('^'+marker)}):body
  await ready.or(terminal).first().waitFor({timeout:115000})
  const live=await article.evaluate(node=>({state:node.querySelector('.pill')?.textContent,text:node.querySelector('.msg')?.textContent??''}))
  // 读回时再次核题号和在途状态，封住终态先到与短片段覆盖的竞态。
  const observed=live.state==='回答中'&&!!live.text&&(!exact||live.text.startsWith(marker))
  let clicked=false
  if(observed) {
    // 停止跟踪只影响本机收件，无法保证远端中止或不计费。点击期间可能已完成，仅接受已见真实终态的竞态。
    const stop=button(article,'停止跟踪')
    try{await stop.click({timeout:1700});clicked=true}
    catch(error){if(error.name!=='TimeoutError'||!await terminal.isVisible())throw error}
  }
  await terminal.waitFor({timeout:115000})
  return {clicked,observed,prefix:observed?live.text:''}
}

/** 对照同一份已入库文本。窗口重开后同样必须保留原题及收到的片段，未决记录不能拥有新任务或可继续的控制项。 */
export async function shown(page,record) {
  const article=page.locator('.history article')
  await article.locator('.pill').filter({hasText:labels[record.state]}).waitFor()
  const text=await article.locator('.msg').allTextContents()
  assert.ok(await article.count()===1&&await article.locator('.user').textContent()===record.question)
  assert.ok(text.length===Number(!!record.text)&&(text[0]??'')===record.text)
  assert.equal(await button(article,'停止跟踪').count(),0)
  if(record.state==='unknown')assert.equal(await button(article,'转为任务').count(),0)
  assert.ok(await page.getByRole('textbox',{name:'草稿',exact:true}).inputValue()==='')
}

/** 安装版只接收一批四证和一道新虚构题。失联、先完成和未观察到首段三种情况分别记录，不能用本机许可代替真实增量。 */
export async function run({ui,output}) {
  const {app,page,profile}=ui,id=identity(ui,output)
  assert.ok(!pending.has(app)&&readdirSync(output).length===0)
  for(const name of ['meter.jsonl','exit.json'])assert.ok(!lstatSync(join(profile,name),{throwIfNoEntry:false}))
  await ledger(ui,true)
  await resize(ui,1440)
  const marker='LOST-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构题号 '+marker+'。正文开头先原样写出本题号，再用约 360 字连续讲述虚构灯会中一只纸船的旅行，不列小标题。'
  await ask(page,question)
  const {clicked,observed,prefix}=await observe(page,question)
  const data=await ledger(ui),{record,events}=data
  assert.ok(record.question===question&&record.text.startsWith(prefix)&&identity(ui,output)===id)
  if(observed)assert.ok(events.length>1)
  await shown(page,record)
  // 保留截断前的实际数字，不复制正文和模型标识。只有原尝试有增量及失联事件且按下原按钮才计算本项通过。
  const metrics=usage(profile)
  const report={场景:'T12',本地受理:1,本地领取:1,实传:metrics,在途可见:observed,点击停止跟踪:clicked,
    增量事件:events.length-1,正文字符:[...record.text].length,题号命中:record.text.includes(marker),
    本机状态:labels[record.state],在途停止已观察:observed&&clicked&&record.state==='unknown',远端停止:null}
  safeJson(report)
  pending.set(app,{id,output,data,metrics})
  return report
}

/** 未决时只核对同窗暂停提示和输入保护。普通工作区和专用断线入口的后台资格不同，各自另查精确状态。 */
export async function checkPaused(page){
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  // 待核实时新版将验证区替换成暂停说明。旧验收只等区域内错误文案，导致真实停止成功后反而超时。
  await page.getByText('有 1 项尝试待核实，未重新执行。',{exact:true}).waitFor()
  await page.getByText('本次对话有待核实的回答，已暂停发送。可继续保存草稿。',{exact:true}).waitFor()
  assert.equal(await panel.count(),0)
  for(const label of ['验证第三方 Codex','确认发送'])assert.equal(await button(page,label).count(),0)
  // 未知占用只锁付费入口，原聊天仍允许编辑并保存本机草稿。
  assert.ok(await page.getByRole('textbox',{name:'草稿',exact:true}).isEditable())
  assert.ok(await button(page,'发送').isDisabled())
}

/** 专用断线入口重开时没有问答实例。无论是否显示暂停说明，都须核对后台确为 blocked。 */
export async function checkAfterStop(page,state){
  if(state==='unknown')await checkPaused(page)
  else{
    const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
    assert.ok(state==='completed'||state==='failed')
    await panel.getByText(/验证不可用/).waitFor()
  }
  assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'blocked'})
}

/** 外层退出后仅核查原尝试和同一组计量。不申请新验证，重开不能新增回合、改写旧正文或产生新的调用。 */
export async function afterReopen({ui,app}) {
  const saved=pending.get(ui.app)
  pending.delete(ui.app)
  assert.ok(saved&&app!==ui.app&&app.process()!==ui.child&&identity(ui,saved.output)===saved.id)
  confirmTrialExit(ui.child)
  const page=await app.firstWindow(),watch=watchMainWindow({app,page}),errors=[]
  try {
    page.on('pageerror',error=>errors.push(error.name))
    page.setDefaultTimeout(12000)
    await resize({page,app},1280)
    await button(page.locator('nav.side'),'主会话').click()
    await shown(page,saved.data.record)
    await checkAfterStop(page,saved.data.record.state)
    // 比对所有身份、正文及序号后仅返回数字与核对结论。旧许可和计量都不能成为重开后的下一次出站资格。
    assert.ok(isDeepStrictEqual(saved.data,await ledger({...ui,app}))&&isDeepStrictEqual(saved.metrics,usage(ui.profile)))
    assert.ok(!errors.length&&identity(ui,saved.output)===saved.id)
    return {原库重开:true,同一受理:true,原文一致:true,本机状态:labels[saved.data.record.state],
      新增领取:0,新增计量:0,验证资格沿用:false,新增窗口:watch.check(),宽度:[1440,1280]}
  }finally{watch.end()}
}
