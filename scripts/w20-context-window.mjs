import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {prepareQuestion} from './send-smoke.mjs'

const question='请只根据所选段落，写出虚构灯会站点代号和核销码有效期，用阿拉伯数字表示分钟并引用出处。'
const excerpt='虚构灯会站点 LZ-731，核销码仅在发出后 5 分钟内有效。'
const source='灯会清单.md',location='第 2 段',citation=source+' · '+location

/** 仅核实本轮已认领的独占文件，遇到链接、替换或路径漂移即停止，绝不尝试其他位置。 */
function identity(file) {
  const info=lstatSync(file,{bigint:true})
  assert.ok(info.isFile()&&info.nlink===1n&&file===realpathSync.native(file))
  return [info.dev,info.ino,info.birthtimeNs]
}

/** 核实父控制器本轮启动的同一安装树、新库和锁定选框，返回可供后续只读核对的文件身份。 */
async function identify({app,root,profile,database,folder},count) {
  assert.ok([10,100,1000].includes(count)&&dirname(root)===realpathSync.native(tmpdir()))
  assert.ok(/^bandi-org-[a-zA-Z0-9]{6}$/.test(basename(root))&&root===realpathSync.native(root))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  // 验证专用文件选框已锁定，借用发送测试的准备函数也不能偷偷改成开发环境的替身。
  assert.ok(await app.evaluate(({app,dialog},{profile,folder})=>app.isPackaged&&app.getPath('userData')===profile&&
    app.getPath('sessionData')===profile&&app.getAppPath()===folder&&
    Object.getOwnPropertyDescriptor(dialog,'showOpenDialog')?.writable===false,{profile,folder}))
  for(const file of ['meter.jsonl','context.json'])assert.ok(!existsSync(join(profile,file)))
  return identity(database)
}

/** 只读本轮库的一致快照。合成历史须全部同属主会话，普通题必须恰好一次领取并落实一个正确出处。 */
async function ledger({app,database,profile},id,count,answer) {
  assert.deepEqual(identity(database),id)
  const after=answer!==undefined
  const result=await app.evaluate(({app},{database,profile,question,answer})=>{
    if(app.getPath('userData')!==profile)throw Error('HISTORY_SCOPE')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(database,{readOnly:true})
    try{
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('HISTORY_SCOPE')
      // 独立查全表次数，不能只计同一视图可见记录掩盖额外尝试或错误归属。
      const total=db.prepare('SELECT count(*) n,coalesce(sum(calls),0) calls FROM attempts').get()
      const rows=db.prepare(`SELECT h.scope,h.chat,h.profileRef,h.question,h.text,h.sources,a.calls
        FROM visible_history h JOIN attempts a ON a.id=h.attemptId JOIN chats c ON c.scope=h.scope AND c.id=h.chat
        WHERE c.title='主会话' AND h.engine='Codex' AND h.bot='research' AND a.state='completed'
        AND h.seq>0 AND h.requiredSeq IS NULL ORDER BY h.cursor`).all()
      // 不把任何题面、回答、文件名、编号带出只读检查。服务落库的最后一题必须逐字命中页面。
      const last=answer===undefined?null:rows.pop()
      const src=last&&JSON.parse(last.sources)
      const complete=!!last&&last.calls===1&&last.question===question&&last.text===answer&&
        src.length===1&&src[0].name==='灯会清单.md'&&src[0].location==='第 2 段'
      const owner=last??rows[0]
      const seeded=rows.every(row=>row.calls===0&&row.profileRef==='W20-LOCAL-HISTORY'&&
        row.scope===owner.scope&&row.chat===owner.chat&&row.question.startsWith('虚构旧展区 HIST-W20-'))
      // 独立统计增量落库数，历史页重载不能生成新事件。只查本次普通问题。
      const deltas=db.prepare(`SELECT count(*) n FROM chat_events e JOIN chat_history h ON h.attemptId=e.attemptId
        WHERE h.question=? AND e.kind='delta'`).get(question).n
      return {...total,seeded,complete,history:rows.length,deltas}
    }finally{db.close()}
  },{database,profile,question,answer})
  assert.ok(result.seeded&&result.history===count&&result.complete===after&&result.calls===Number(after))
  assert.ok(result.n===count+Number(after)&&result.deltas>=0&&result.deltas<=128)
  return result.deltas
}

/** 缺证时先核对并保稿。验证只允许原四道题，不允许替用户确认普通题，验证失败直接结束。 */
async function verify({page,app},draft) {
  const review=await prepareQuestion({page,app,question})
  assert.equal(await button(review,'确认发送').count(),0)
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  for(const label of ['4 道虚构题','可能计费','不自动续期','HTTP 明文','仅限虚构问题和虚构资料'])
    assert.ok((await panel.innerText()).includes(label))
  await button(panel,'验证第三方 Codex').click()
  await review.waitFor({state:'detached'})
  // 验证和本题受理是两个独立决定，验证完成前后都不应清稿。
  assert.ok(await draft.inputValue()===question)
  const verified=panel.getByText('第三方 Codex 已验证',{exact:true})
  await verified.or(panel.getByText(/验证不可用/)).waitFor({timeout:175000})
  assert.ok(await verified.isVisible()&&await draft.inputValue()===question)
}

/** 四证通过后才构造本批独占文件，第一段带独立排除标记，仅核对第二段和固定问题。 */
async function prepare({app,page,root}) {
  const folder=join(root,'personal-question'),file=join(folder,source)
  mkdirSync(folder)
  writeFileSync(file,'虚构未选站点 SKIP-W20-'+randomUUID()+'，旧码有效期 10 分钟。\n\n'+excerpt,{flag:'wx'})
  identity(file)
  const review=await prepareQuestion({app,page,question,files:[file],locations:[location]})
  // 窗口核对原文、收件人、资料和权限。实际原生投影在 contextPipe 再做逐字段白名单检查。
  const summary=await review.innerText()
  for(const label of ['个人空间 · 资料 Bot · Codex','Codex · 本机已选第三方中转','原生只读','不含历史消息和记忆',
    '禁止写入和执行命令','未验证系统级目录与网络隔离','问题 '+question.length+' 字 · 资料 '+excerpt.length+' 字'])
    assert.ok(summary.includes(label))
  assert.ok(await review.locator('.questionBody p').textContent()===question)
  assert.deepEqual(await review.locator('.reviewBox .pair .flex').allInnerTexts(),[citation])
  assert.deepEqual(await review.locator(':scope > .pair b').allInnerTexts(),['身份与目标','资料范围','记忆隔离','问答权限'])
  assert.deepEqual(await review.locator(':scope > .pair .mute').allInnerTexts(),Array(4).fill('当前配置已核实'))
  return button(review,'确认发送')
}

/** 仅检查本题所属消息卡。用完整站点代号、有效期、所引原件位置和重载逐字一致核实结果。 */
async function receipt(page) {
  const article=page.locator('.history article').filter({has:page.locator('.user',{hasText:question})})
  await article.locator('.pill').filter({hasText:/^(已完成|失败|待核实|已停止)$/}).waitFor({timeout:115000})
  assert.ok(await article.locator('.pill').innerText()==='已完成')
  assert.ok(await article.locator('.userRow .user').textContent()===question)
  assert.ok(await article.locator('.agentMeta b').innerText()==='资料 Bot')
  assert.ok(await article.locator('.agentMeta .small').innerText()==='Codex')
  // 排除历史或邻段的错误约束，不能仅凭答复存在和成功状态认为保留了关键事实。
  const text=await article.locator('.msg').textContent()
  assert.ok(text.includes('LZ-731')&&/(?:^|\D)5[\s*_]*分钟/.test(text))
  assert.ok(!/HIST-W20-|SKIP-W20-|10[\s*_]*分钟|旧展区/.test(text))
  assert.ok(await article.locator('.citation').count()===1&&await article.locator('.citation').innerText()===citation)
  return {article,text}
}

/** 仅解析该进程的定长数字记录。无真实正文帧时保留空值，不能用完整回执或用户点击代替。 */
function timing(profile,count,deltas) {
  const file=join(profile,'context.json')
  identity(file)
  assert.ok(lstatSync(file).size<1024)
  const data=JSON.parse(readFileSync(file,'utf8'))
  const fields=['count','guardMs','firstDeltaMs','answerMs','ruleChars','questionChars','excerptChars','packetBytes','packetChars',
    'queueMs','firstReplyMs']
  assert.deepEqual(Object.keys(data).sort(),fields.sort())
  // 本地等待和首响从受理起算，其余从服务写入普通题起算。增量落库与守卫的先后次序也须匹配。
  for(const field of fields)if(field!=='firstDeltaMs'||deltas>0)assert.ok(Number.isSafeInteger(data[field])&&data[field]>=0)
  assert.ok(data.count===count&&data.questionChars===question.length&&data.excerptChars===excerpt.length)
  assert.ok(data.guardMs<=data.answerMs&&data.packetBytes>=data.packetChars&&data.ruleChars>0)
  assert.ok(data.firstReplyMs>=data.queueMs)
  if(deltas)assert.ok(data.firstDeltaMs>=data.guardMs&&data.firstDeltaMs<=data.answerMs)
  else assert.equal(data.firstDeltaMs,null)
  return data
}

/** 父控制器传入已验安装窗口和历史档位。仅触发四题验证和一次确认，输出脱敏计数，原生用量由父端读同进程计量。 */
export async function contextWindow({ui,count}) {
  let stage='独占库'
  try{
    const {page,profile,errors}=ui
    const id=await identify(ui,count)
    await ledger(ui,id,count)
    stage='主会话'
    await button(page,'快捷进入对话').click()
    const draft=page.getByRole('textbox',{name:'草稿',exact:true})
    await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
    assert.ok(await draft.inputValue()===''&&await page.locator('.compose .chip').count()===0)
    // 初次仅检查本页实际可见的历史，完整 N 条由独立只读连接核实。
    await page.locator('.history article').first().waitFor()
    assert.equal(await page.locator('.history article').count(),Math.min(count,20))
    stage='四证'
    await verify(ui,draft)
    stage='资料核对'
    const send=await prepare(ui)
    await ledger(ui,id,count)
    // 驱动点击至窗口显示单独计时。服务内部的投递和正文时钟来自专用观察器，不能相互减算。
    stage='确认'
    const start=performance.now()
    await send.click()
    await page.getByText('已受理，请在对话记录中查看结果',{exact:true}).waitFor()
    const acceptedMs=Math.round(performance.now()-start)
    stage='答复'
    const {text}=await receipt(page)
    const visibleMs=Math.round(performance.now()-start)
    const deltas=await ledger(ui,id,count,text)
    stage='同库重读'
    await page.reload()
    await draft.waitFor()
    const restored=await receipt(page)
    assert.ok(restored.text===text&&await draft.inputValue()===''&&await page.locator('.compose .chip').count()===0)
    // 真实回查同一选段后再核实事件和调用数，不能用重发结果证明缓存恢复。
    await restored.article.locator('.citation').click()
    const modal=page.getByRole('dialog',{name:'历史出处'})
    assert.ok(await modal.locator('.source .msg').textContent()===excerpt)
    await button(modal,'关闭出处').click()
    assert.equal(await ledger(ui,id,count,text),deltas)
    assert.equal(errors.length,0)
    stage='时序'
    return {...timing(profile,count,deltas),acceptedMs,visibleMs,deltas,firstHttpByteMs:null,
      等待口径:'服务受理至写入宿主',首响口径:deltas?'服务受理至首段正文':'服务受理至完整答复',
      历史:count,四证:true,关键约束:true,选段:2,普通题调用:1,重读:true}
  }catch{throw Error('历史验收未通过，阶段为'+stage)}
}
