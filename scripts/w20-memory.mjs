import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {resize} from './win-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {run as projectRules} from './w20-memory-project.mjs'
import {remember,recovered} from './w20-context-reopen.mjs'

export {ask,decide,fresh,list,revoke}

/** 本轮真实回答只作为人工提议的依据。取消和确认操作各点一次，问题、回答或验收本身不产生可用偏好。 */
async function decide(page,body,confirm) {
  const article=page.locator('.history article')
  assert.equal(await article.count(),1)
  await button(article,'提议记忆').click()
  const modal=page.getByRole('dialog',{name:'提议记忆'})
  const field=modal.getByRole('textbox',{name:'记忆内容'})
  assert.ok(await field.inputValue()===''&&await button(modal,'核对记忆').isDisabled())
  assert.ok(await modal.locator('.excerpt').textContent()===await article.locator('.msg').textContent())
  await field.fill(body)
  await button(modal,'核对记忆').click()
  await button(modal,'确认记忆').waitFor()
  // 待确认卡片仍须显示原范围及正文，不能拿来源摘要充当本人决定。
  assert.ok(await modal.locator('.reviewBox .msg').textContent()===body)
  for(const label of ['个人空间','资料 Bot','用户偏好','待确认'])assert.ok((await modal.innerText()).includes(label))
  await button(modal,confirm?'确认记忆':'取消提议').click()
  await modal.waitFor({state:'hidden'})
}

/** 每种决定后通过产品主动新建本地对话。新地址不得携带旧稿件、资料、卡片或已经选入的偏好。 */
async function fresh(page,index) {
  await button(page,'新建对话').click()
  await page.locator('main.chat .top').getByRole('heading',{name:'新对话 '+index,exact:true}).waitFor()
  assert.ok(await page.getByRole('textbox',{name:'草稿'}).inputValue()==='')
  assert.equal(await page.locator('.compose .chip,.history article').count(),0)
  assert.equal(await page.getByRole('combobox',{name:'本次引擎',exact:true}).inputValue(),'')
}

/** 核实有效清单而非答复缓存。撤销前仅带出一条确认版本，未选择时不代用户取其内容。 */
async function list(page,body,active) {
  await button(page,'查看记忆').click()
  const modal=page.getByRole('dialog',{name:'已确认记忆'})
  await modal.waitFor()
  assert.equal(await modal.locator('.reviewBox').count(),Number(active))
  if(active)assert.ok(await modal.locator('.reviewBox .msg').textContent()===body)
  else assert.ok((await modal.innerText()).includes('暂无已确认的记忆')&&!(await modal.innerText()).includes(body))
  return modal
}

/** 只截取本人准备发送的核对界面。严格核对像素宽度，真实回复、编号和服务路径不进入截图。 */
async function capture(ui,output,width,index) {
  const {page}=ui
  await resize(ui,width)
  const review=page.getByRole('region',{name:'发送前核对'})
  await button(review,'确认发送').click({trial:true})
  assert.ok(await page.evaluate(w=>innerWidth===w&&document.documentElement.scrollWidth<=w&&
    [...document.querySelectorAll('.top,.feed,.review')].every(node=>node.scrollWidth<=node.clientWidth),width))
  const file='记忆核对-'+index+'-'+width+'.png'
  const image=await page.screenshot({scale:'css',mask:[page.getByText(ui.root)],maskColor:'#d9dbe6'})
  writeFileSync(join(output,file),image,{flag:'wx'})
  checkImage(join(output,file),width)
  return file
}

/** 直接检查本题及偏好逐字投影。四题始终同批，过期或缺证停止，不改为无偏好发送。 */
async function ask(ui,sample,index,shots) {
  const {page}=ui,{body,marker,output}=sample
  const number='N'+randomBytes(6).toString('hex').toUpperCase()
  const question=index?'虚构题号 '+number+'。若本题明确附带用户偏好，请只写题号与偏好中的代号，否则只写题号和“无”。':
    '请建议我记住以下虚构偏好，原样写出「'+body+'」并说明需经我确认。'
  const draft=page.getByRole('textbox',{name:'草稿',exact:true})
  await draft.fill(question)
  const selected=index===2
  if(index) {
    const modal=await list(page,body,selected)
    if(selected)await button(modal,'选入本题核对').click()
    else await button(modal,'关闭已确认记忆').click()
    await modal.waitFor({state:'hidden'})
  }
  if (!selected)await button(page,'核对发送内容').click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await review.waitFor()
  assert.ok(await review.getByRole('group',{name:'本次消息'}).locator('p').textContent()===question)
  const memory=review.getByRole('group',{name:'本题记忆'})
  assert.equal(await memory.count(),Number(selected))
  if (selected)assert.ok(await memory.locator('p').textContent()===body)
  if (index&&!selected)assert.ok(!(await review.innerText()).includes(marker))
  // 投递前逐项检查同批证据和明确收件方。每题仅一次真实点击，不能取旧回答代算。
  assert.deepEqual(await review.locator(':scope > .pair .mute').allInnerTexts(),Array(4).fill('当前配置已核实'))
  assert.ok((await review.innerText()).includes('本机已选第三方中转'))
  if(index)shots.push(await capture(ui,output,[0,1440,1280,1024][index],index))
  await button(review,'确认发送').click()
  await page.getByText('已受理，请在对话记录中查看结果',{exact:true}).waitFor()
  const article=page.locator('.history article')
  await article.locator('.pill').filter({hasText:/^(已完成|失败|待核实|已停止)$/}).waitFor({timeout:115000})
  assert.ok(await article.locator('.pill').innerText()==='已完成'&&await article.locator('.user').textContent()===question)
  const answer=await article.locator('.msg').textContent()
  assert.ok(await draft.inputValue()===''&&answer.includes(marker)===(index===0||selected))
  if (index)assert.ok(answer.includes(number)&&(selected||answer.includes('无')))
  // 只在当前验收进程保留原文供同一库重开后比对。题号和偏好不进结果或下一题的默认选择。
  sample.items.push({question,answer})
}

/** 撤销必须使当前已经展示的核对入口失效。保留未发送的草稿，随后新对话只查数据库中的当前决定。 */
async function revoke(page,body) {
  const draft=page.getByRole('textbox',{name:'草稿',exact:true})
  await draft.fill('仅核对即将撤销的记忆，不发出本题。')
  await button(await list(page,body,true),'选入本题核对').click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await button(review,'确认发送').waitFor()
  const modal=await list(page,body,true)
  await button(modal,'撤销记忆').click()
  await button(modal,'确认撤销').click()
  await modal.getByText('暂无已确认的记忆',{exact:true}).waitFor()
  await button(modal,'关闭已确认记忆').click()
  await review.waitFor({state:'detached'})
  assert.ok(await draft.inputValue()==='仅核对即将撤销的记忆，不发出本题。')
}

/** 仅解析本轮原生守卫核实的四次数字和选择数。计费和真实传输情况由外层对照宿主的独立计量。 */
function ledger(profile) {
  const file=join(profile,'memory.json'),stat=lstatSync(file)
  assert.ok(stat.isFile()&&stat.nlink===1&&file===realpathSync.native(file)&&stat.size<1024)
  const rows=JSON.parse(readFileSync(file,'utf8'))
  assert.ok(Array.isArray(rows)&&rows.length===4)
  return rows.map(({index,selected,bytes},i)=>{
    assert.ok(index===i&&selected===Number(i===2)&&Number.isSafeInteger(bytes)&&bytes>0)
    return {普通题:index+1,选入记忆:selected,投影字节:bytes}
  })
}

/** T11 真实问答只在本轮已认领的新实装库中进行。验证四道样本，四次普通问答分属主会话与三个新建对话。 */
export async function run({ui,output}) {
  const {app,page,profile,root}=ui
  assert.ok(output===realpathSync.native(output)&&lstatSync(output).isDirectory()&&!readdirSync(output).length)
  assert.ok(profile===join(root,'profile')&&!existsSync(join(profile,'meter.jsonl'))&&!existsSync(join(profile,'memory.json')))
  assert.ok(await app.evaluate(({app},profile)=>app.isPackaged&&app.getPath('userData')===profile&&
    app.getPath('sessionData')===profile,profile))
  await button(page,'主会话').click()
  await button(page,'新建对话').waitFor()
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  await button(panel,'验证第三方 Codex').waitFor()
  assert.ok((await panel.innerText()).includes('4 道虚构题')&&(await panel.innerText()).includes('可能计费'))
  await button(panel,'验证第三方 Codex').click()
  const verified=panel.getByText('第三方 Codex 已验证',{exact:true})
  await verified.or(panel.getByText(/验证不可用/)).waitFor({timeout:170000})
  assert.ok(await verified.isVisible())
  const marker='Y'+randomBytes(6).toString('hex').toUpperCase(),shots=[]
  const sample={marker,body:'希望示例使用虚构代号 '+marker+'。',output,items:[]}
  await ask(ui,sample,0,shots)
  await decide(page,sample.body,false)
  await fresh(page,1)
  await ask(ui,sample,1,shots)
  // 返回原始回答，仅用户另一次显式提议和确认可使此版偏好进入选择列表。
  await button(page,'主会话').click()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await decide(page,sample.body,true)
  await fresh(page,2)
  await ask(ui,sample,2,shots)
  await revoke(page,sample.body)
  await fresh(page,3)
  await ask(ui,sample,3,shots)
  const project=await projectRules({ui,afterMemory:true})
  const report={场景:'T11',组合五:project,新建本地对话:3,实答建议:true,取消确认撤销:[0,1,0],撤销后原核对失效:true,
    撤销保留草稿:true,新题编号命中:3,原生守卫:ledger(profile),截图:shots}
  safeJson(report)
  remember(ui,'memory',sample.items)
  return report
}

/** 原程序退出后只读查看四个聊天。重新进入主窗时资格须关闭，历史正文不得把已撤销的偏好变回可选。 */
export async function afterReopen(context) {
  return recovered(context,'memory',async({page,app,database,items})=>{
    for(const [i,item] of items.entries()){
      const name=i?'新对话 '+i:'主会话'
      await button(page.locator('nav.side'),name).click()
      await page.locator('main.chat .top').getByRole('heading',{name,exact:true}).waitFor()
      // 标题领先于历史到达时，等待本轮唯一原题挂载，避免把上一聊天残留文本判为本次恢复。
      const article=page.locator('.history article')
      await article.locator('.user').filter({hasText:item.question}).waitFor()
      assert.equal(await article.count(),1)
      assert.ok(await article.locator('.user').textContent()===item.question&&
        await article.locator('.msg').textContent()===item.answer&&await article.locator('.pill').innerText()==='已完成')
      const verification=page.getByRole('region',{name:'第三方 Codex 验证'})
      await verification.getByText(/验证不可用/).waitFor()
      assert.equal(await verification.getByText('第三方 Codex 已验证',{exact:true}).count(),0)
      assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'blocked'})
      // 不输入新草稿或申请验证。只访问本聊天记忆清单，不能有仍可选入的新版本。
      const modal=await list(page,'希望示例使用虚构代号',false)
      await button(modal,'关闭已确认记忆').click()
      await modal.waitFor({state:'hidden'})
    }
    const facts=await app.evaluate(({app},database)=>{
      if(!app.isPackaged)throw Error('INVALID_WINDOW')
      const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
      const db=new DatabaseSync(database,{readOnly:true})
      try{
        db.exec('BEGIN')
        // 只问本批两次决定与四个原尝试的状态计数。旧正文不离开数据库，也不能由界面空清单推断库内撤销成功。
        const states=db.prepare('SELECT state FROM visible_memory ORDER BY revision').all().map(row=>row.state)
        const attempts=db.prepare("SELECT count(*) n,sum(calls) calls,sum(state='completed') done FROM attempts").get()
        return {states,n:attempts.n,calls:attempts.calls,done:attempts.done}
      }finally{db.close()}
    },database)
    assert.deepEqual(facts,{states:['canceled','revoked'],n:4,calls:4,done:4})
    return {原题原答复一致:4,取消保留:1,撤销保留:1,可选记忆:0,已验证状态:0,原问答调用:4}
  })
}
