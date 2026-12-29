import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,readdirSync,realpathSync,lstatSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {persistedDraft} from './win-accept-draft.mjs'
import {safeJson} from './win-report.mjs'
import {bind,measure,shot} from './w20-qualification.mjs'

const title='本机草稿 1'
const pause='本对话要求系统级隔离。缺少证明，已暂停验证和发送，可在本机保存草稿。'
const create='新建对话并要求系统级隔离'

/** 只对本轮新建库核对计数、所属策略和原稿相等性。当前草稿与主会话必须是不同编号，不记录任何原文或地址。 */
async function evidence(ui,work){
  const {profile,database,app}=ui
  work.check(ui)
  assert.deepEqual(await persistedDraft(ui,work.primary),{draft:1,attempts:0,messages:0,runs:0,calls:0})
  const ok=await app.evaluate(({app},{profile,database,question,title})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile)return false
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      // 这里检查的是当前聊天实体与策略的范围外键，绝不依赖对话名近似匹配或聊天列表的显示次序。
      const count=db.prepare(`SELECT count(*) n FROM chat_isolation i JOIN chats c ON c.scope=i.scope AND c.id=i.chat
        JOIN last_view v ON v.scope=i.scope AND v.chat=i.chat WHERE i.mode='system' AND c.title=? AND c.body=?
        AND c.id<>(SELECT id FROM chats WHERE scope=c.scope AND title='主会话')`).get(title,question)
      return count.n===1&&db.prepare("SELECT count(*) n FROM chat_isolation WHERE mode='system'").get().n===1
    }finally{db.close()}
  },{profile,database,question:work.question,title})
  assert.ok(ok)
  work.meter.check()
}

/** 为原主会话核对准确的四证和收件人，只开预览不发送原题。离线预检绝不模拟通过的验证。 */
async function primary(ui,work){
  const {page}=ui
  await button(page.locator('nav.side'),'主会话').click()
  await button(page,'验证第三方 Codex').waitFor()
  work.check=bind(ui,work.output,false)
  assert.ok(await ui.field('草稿').inputValue()==='')
  await ui.field('草稿').fill(work.primary)
  if(work.real){
    // 唯一可能外发的一次点击只允许四道原生核验题。不能用前次凭证或人工改时间代替。
    await button(page,'验证第三方 Codex').click()
    const ready=page.getByText('第三方 Codex 已验证',{exact:true})
    await ready.or(page.getByText(/第三方 Codex 验证不可用/)).waitFor({timeout:165000})
    assert.ok(await ready.isVisible())
    work.meter=measure(ui.profile)
  }else{
    work.meter={check:()=>assert.ok(!existsSync(join(ui.profile,'meter.jsonl')))}
  }
  await button(page,'核对发送内容').click()
  const panel=page.getByRole('region',{name:'发送前核对'})
  await panel.waitFor()
  assert.ok(await panel.getByRole('group',{name:'本次消息'}).locator('p').textContent()===work.primary)
  if(work.real){
    assert.deepEqual(await panel.locator(':scope > .pair .mute').allInnerTexts(),Array(4).fill('当前配置已核实'))
    assert.ok(await button(panel,'确认发送').isEnabled())
  }else assert.equal(await button(panel,'确认发送').count(),0)
  await shot(ui,work,1440,'原会话核对')
  await button(panel,'关闭核对').click()
  work.meter.check()
}

/** 仅读取状态，不调用验证。即使刚从可发送的会话切换过来，受限对话也不能存在可用的确认、付费或直接发送入口。 */
async function blocked(ui,work,width,label){
  const {page}=ui
  await page.getByRole('heading',{name:title,exact:true}).waitFor()
  await page.getByText(pause,{exact:true}).waitFor()
  assert.ok(await ui.field('草稿').inputValue()===work.question)
  assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'blocked'})
  // 文档与问答使用独立预检。实装只问状态，未配任何客户端的安装前窗口再反查两种验证动作，避免测试自身发题。
  assert.deepEqual(await page.evaluate(()=>window.bandi.documentCheck('status')),{state:'blocked'})
  if(!work.real){
    assert.deepEqual(await page.evaluate(()=>window.bandi.codex('verify')),{state:'blocked'})
    assert.deepEqual(await page.evaluate(()=>window.bandi.documentCheck('verify')),{state:'blocked'})
  }
  // 换引擎后仍是同一份草稿，不能变成本题允许投递。未核实的部分保持明确拒绝。
  await button(page,'核对发送内容').click()
  const panel=page.getByRole('region',{name:'发送前核对'})
  await panel.waitFor()
  assert.ok(await panel.getByRole('group',{name:'本次消息'}).locator('p').textContent()===work.question)
  assert.equal(await panel.locator(':scope > .pair .mute').nth(1).textContent(),'当前个人模式未验证系统级隔离')
  for(const key of ['验证第三方 Codex','确认发送'])assert.equal(await button(page,key).count(),0)
  assert.ok(await button(page,'发送').isDisabled()&&await panel.locator('.delivery').count()===0)
  await evidence(ui,work)
  await shot(ui,work,width,label)
  await button(panel,'关闭核对').click()
}

/** 新建入口沿用详情卡，在首次当前主窗完成切换、换引擎及回查。重开只查原策略，不触发验证或另建对话。 */
async function exercise(ui,work,reopen){
  const {page}=ui
  if(reopen){
    work.check(ui)
    await resize(ui,1024)
    await button(page.locator('nav.side'),title).click()
    await blocked(ui,work,1024,'重开仍隔离')
    return
  }
  await resize(ui,1440)
  await primary(ui,work)
  await button(page.locator('aside.right'),create).click()
  // 不把上页文本变成新会话草稿。先等独立编号的空画面出现，再填另一份全新虚构稿。
  await page.getByText(pause,{exact:true}).waitFor()
  assert.ok(await ui.field('草稿').inputValue()==='')
  await ui.field('草稿').fill(work.question)
  await blocked(ui,work,1440,'拒绝沿用')
  await resize(ui,1280)
  await ui.field('本次引擎').selectOption('Antigravity')
  await blocked(ui,work,1280,'切换仍隔离')
  await ui.field('本次引擎').selectOption('Codex')
  await page.locator('.compose').getByText('草稿已同步',{exact:true}).waitFor()
  // 最后留在原受限聊天，普通会话仍保有独立稿件。测量到真实守卫继续有效，排除资格自然过期造成假阳性。
  if(work.real){
    await button(page.locator('nav.side'),'主会话').click()
    await page.getByText('第三方 Codex 已验证',{exact:true}).waitFor()
    assert.ok(await ui.field('草稿').inputValue()===work.primary)
    await button(page.locator('nav.side'),title).click()
    await page.getByText(pause,{exact:true}).waitFor()
  }
  await evidence(ui,work)
}

/** 第三候选普通入口一库两启。实装必须持有指定真实运行时，预检只允许空环境，不修改系统权限和配置。 */
export async function isolation({launch,output,runtime,real}){
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE===(real?'installed':'stage'))
  assert.ok(real?typeof runtime==='string'&&runtime===process.env.BANDI_CODEX_RUNTIME&&runtime!=='{}':runtime==='{}')
  assert.ok(output===join(tmpdir(),'shots')&&lstatSync(output).isDirectory()&&realpathSync.native(output)===output&&!readdirSync(output).length)
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!existsSync(join(tmpdir(),name)))
  const token=()=>randomBytes(6).toString('hex').toUpperCase()
  const work={real,output,files:[],primary:'虚构未发送清单 '+token(),question:'仅作本地保存的虚构笔记 '+token()}
  for(const reopen of [false,true]){
    const ui=await launch({mode:'desk',runtime})
    const monitor=watchMainWindow(ui)
    try{
      ui.page.setDefaultTimeout(15000)
      await exercise(ui,work,reopen)
      assert.deepEqual(ui.errors,[])
      assert.equal(monitor.check(),0)
    }finally{monitor.end();await ui.app.close()}
    confirmTrialExit(ui.child)
    work.meter.check()
  }
  const result={场景:'T08',要求系统隔离:true,强隔离已验证:false,普通四证:real,原会话保稿:true,受限草稿重开:true,
    切换引擎仍拒绝:true,实传:real?work.meter.rows:[],受限验证:0,普通题外发:0,受理:0,重开新增计量:0,额外窗口:0,截图:work.files}
  safeJson(result)
  return result
}
