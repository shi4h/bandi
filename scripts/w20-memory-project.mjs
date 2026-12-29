import assert from 'node:assert/strict'
import {lstatSync,realpathSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {checkImage,safeJson} from './win-report.mjs'
import {open,limits,verify,send} from './w20-delivery-read.mjs'
import {orderWatch} from './w20-rule-order-watch.mjs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {resize} from './win-window.mjs'

const project='虚构核销服务',rule='本项目虚构核销码的默认有效期为 10 分钟。'
const exception='仅本次核销验证采用 5 分钟有效期。'

/** 由用户明确打开本地输入，在任务之间重读当前任职唯一生效的规则。不解析其他任职或从旧步骤猜测默认值。 */
async function inspectRule(page) {
  await button(page,'核对本地输入').click()
  const modal=page.getByRole('dialog',{name:'本地输入核对'})
  const header=modal.getByRole('heading',{name:'已确认的任职规则 · 1',exact:true})
  await header.waitFor()
  const value=await header.evaluate(node=>node.nextElementSibling?.textContent)
  assert.ok(value===rule)
  await button(modal,'关闭本地输入核对').click()
  await modal.waitFor({state:'hidden'})
  return value
}

/** 用本条正文拟定一项独立计划。仅 first 明确要求时覆盖引擎，返回原任务号用于队列复核，不隐式启动。 */
async function commit(page,body,first,photos) {
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>editor.getByLabel(name,{exact:true})
  await page.getByLabel('消息草稿',{exact:true}).fill(body)
  await button(page,'用本条拟定分工').click()
  assert.ok(await field('步骤1输入').inputValue()===body)
  assert.equal(await field('步骤1引擎').inputValue(),'')
  assert.ok((await field('步骤1引擎').locator('option:checked').innerText()).includes('Codex'))
  // 实际覆盖仅在第一份方案的第一个步骤，第二个独立任务必须重新核对默认配置。
  if (first) {
    await field('步骤1引擎').selectOption('Antigravity')
    await editor.getByText('只覆盖本步骤',{exact:true}).waitFor()
  }
  await field('验收条件').fill('只验证虚构有效期，禁止实际发码。')
  await button(editor,'核对分工').click()
  // 旧界面只显示例外，无法比较规则。两条路径都必须在原口径确认之前核对执行任职与本步输入相互独立。
  await compareRule(editor,body,photos)
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  const card=page.locator('[data-task-id]').filter({hasText:body})
  await card.waitFor()
  const id=await card.getAttribute('data-task-id')
  assert.ok(id)
  // 清除的是脚本刚输入但未发送、未另行保存的本题编辑。下一任务不能通过编辑器残留得到旧输入。
  await page.getByLabel('消息草稿',{exact:true}).fill('')
  return id
}

/** 必须是原项目执行任职的一条有效规则。本步文本逐字相等，不允许把右侧规则悄悄拼入模型输入。 */
async function compareRule(editor,body,photos) {
  const group=editor.getByRole('group',{name:'步骤 1 规则对照',exact:true})
  await group.waitFor()
  const cols=group.locator('.planText > div')
  assert.deepEqual(await cols.locator('b').allTextContents(),['本步输入','本项目 · 执行任职已确认规则'])
  assert.deepEqual(await cols.locator('p.excerpt').allTextContents(),[body,'1．'+rule])
  assert.ok((await group.locator('.explain').innerText()).includes('不自动附带或改写规则'))
  if(!photos)return
  // 只给没有模型请求、无随机题号的本地两份虚构输入存图，实投题另核回报，不在这里截取。
  const {ui,output,files}=photos
  const temporary=body===exception
  assert.ok(temporary||body==='下一任务按项目默认验证。'+rule)
  for(const width of temporary?[1440,1024]:[1280]){
    await resize(ui,width)
    await group.scrollIntoViewIfNeeded()
    assert.ok(await group.evaluate(node=>{
      const columns=Array.from(node.querySelectorAll('.planText > div'))
      const [left,right]=columns.map(el=>el.getBoundingClientRect())
      // 真实面板中两栏须对齐且能同时看到，不能用隐藏文本、被裁切区域或滚到另一页的字段证明并排。
      const box=node.getBoundingClientRect()
      return left.width>0&&right.width>0&&left.right<=right.left&&Math.abs(left.top-right.top)<2&&
        box.top>=0&&box.bottom<=innerHeight&&[node,node.closest('dialog'),...columns].every(el=>el.scrollWidth<=el.clientWidth+1)
    }))
    const {page}=ui
    safeJson((await page.locator('body').innerText()).replaceAll('\\','/'))
    const name='组合五-'+(temporary?'本次对照':'默认对照')+'-'+width+'.png'
    const mask=[page.locator('textarea,input[type=text],span[title],.source>small')]
    writeFileSync(join(output,name),await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'}),{flag:'wx'})
    checkImage(join(output,name),width)
    files.push(name)
  }
}

/** 逐项比对本批两份计划和指定 actual 次调度。只有记忆组须另核先前四次个人问答，任何项目外调用都不能增加。 */
async function ledger({app,database,profile},questions,actual=0,afterMemory=false) {
  const data=await app.evaluate(({app},{profile,database,project,rule,questions})=>{
    if (app.getPath('userData')!==profile||!app.isPackaged) throw Error('INVALID_OWNER')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      db.exec('BEGIN')
      if (db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
          db.prepare('PRAGMA user_version').get().user_version!==1) throw Error('INVALID_WORKSPACE')
      const scopes=db.prepare("SELECT id,leadId FROM org_scopes WHERE kind='project' AND name=?").all(project)
      if (scopes.length!==1) throw Error('INVALID_WORKSPACE')
      const {id,leadId}=scopes[0]
      const rules=db.prepare(`SELECT r.body,p.engine FROM org_rules r JOIN org_posts p ON p.id=r.postId AND p.scope=r.scope
        WHERE r.scope=? AND r.postId=? AND p.active=1 AND r.revoked IS NULL`).all(id,leadId)
      const rows=db.prepare('SELECT taskId,version,review FROM plan_versions WHERE scope=? ORDER BY rowid').all(id)
      if (rules.length!==1||rules[0].body!==rule||rules[0].engine!=='Codex'||
        rows.length!==2||rows[0].taskId===rows[1].taskId)throw Error('INVALID_PLAN')
      // 返回的仅是已确认快照的布尔事实，不带任务号、用户正文、版本原件或任职标识。
      const checks=rows.map(({version,review},i)=>{
        const {form,posts}=JSON.parse(review).snapshot
        const [step]=form.steps
        const author=posts.find(post=>post.id===step.postId)
        return version===1&&form.steps.length===1&&step.postId===leadId&&author?.engine==='Codex'&&
          step.override===questions[i].override&&step.input===questions[i].question&&
          (!questions[i].id||questions[i].id===rows[i].taskId)
      })
      // 实传组还要确认两个独立答复与扣额均落在当前计划，拒绝出现后台额外调用和模拟结果。
      const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
      const ended=db.prepare(`SELECT i.taskId FROM queue_items i JOIN queue_attempts a ON a.itemId=i.id
        JOIN queue_calls c ON c.attemptId=a.id AND c.taskId=i.taskId AND c.scope=i.scope
        WHERE a.state='done' AND i.state='done' AND c.state='ended' ORDER BY i.ordinal`).all()
      const bound=ended.every((item,i)=>item.taskId===questions[i]?.id)
      // 纯计划入口没有只读队列，旧验证查询不存在的表会误报中断。按两种入口分别验证建表事实，不写库补表。
      const reading=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='queue_read_answers'").get()
      // 记忆场景在本库先完成四题，再核对两份项目计划。把先前问答当成新增调度会误报，必须另核完成数、扣次和对话边界。
      const prior=db.prepare(`SELECT count(*) n,count(DISTINCT chat) chats,count(DISTINCT scope) scopes,
        count(CASE WHEN state='completed' AND calls=1 THEN 1 END) done FROM attempts`).get()
      return {checks,attempts:count('queue_attempts'),bills:count('queue_calls'),prior,
        answers:reading?count('queue_read_answers'):null,bound,done:ended.length,
        mock:db.prepare("SELECT count(*) n FROM queue_events WHERE label LIKE '模拟%'").get().n}
    } finally {db.close()}
  },{profile,database,project,rule,questions})
  const answers=questions.every(item=>item.id)?actual:null
  // 独立规则组和真实队列仍要求零个人问答，不能按实测反推应有数量。
  const prior=afterMemory?{n:4,chats:4,scopes:1,done:4}:{n:0,chats:0,scopes:0,done:0}
  assert.deepEqual(data,{checks:[true,true],attempts:actual,bills:actual,prior,answers,bound:true,done:actual,mock:0})
}

/** 仅在本批独立空库创建项目、专属任职和明示规则。记录物理身份，在只读账本前复核同库。 */
async function prepare(ui) {
  const {root,profile,database,page}=ui
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  const info=lstatSync(database,{bigint:true})
  assert.ok(info.isFile()&&info.nlink===1n&&realpathSync.native(database)===database)
  await resize(ui,1280)
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  await page.getByLabel('项目名称',{exact:true}).fill(project)
  await page.getByLabel('专属 Bot 名称',{exact:true}).fill('核销员')
  await button(page,'创建并进入').click()
  await page.getByLabel('规则内容',{exact:true}).fill(rule)
  await button(page,'确认记忆').click()
  await page.getByText(rule,{exact:true}).waitFor()
  await inspectRule(page)
  return ()=>{
    const current=lstatSync(database,{bigint:true})
    assert.ok(info.dev===current.dev&&info.ino===current.ino&&current.nlink===1n&&database===realpathSync.native(database))
  }
}

/** 在已认领的新库复验组合五。afterMemory 仅供同库四题复验，下一任务明确引用原规则，不主张自动检索或模型执行。 */
export async function run({ui,output,afterMemory=false}) {
  const {page}=ui,check=await prepare(ui)
  const photos=afterMemory?undefined:{ui,output,files:[]}
  await commit(page,exception,true,photos)
  // 下一项由本人重新核对项目规则再引用。无条件复制上一步输入会在核对和持久化两处失败。
  const next='下一任务按项目默认验证。'+await inspectRule(page)
  await commit(page,next,false,photos)
  await inspectRule(page)
  check()
  await ledger(ui,[{question:exception,override:'Antigravity'},{question:next,override:''}],0,afterMemory)
  return {项目规则分钟:10,本次分钟:5,后续分钟:10,后续引用:'本机核对后逐字选用',步骤引擎:['Antigravity','Codex'],
    任职默认:'Codex',独立已确认计划:2,项目调度:0,...(photos&&{同任职规则对照:2,截图:photos.files})}
}

/** 只使用当时在本地面板读到的原规则，或本条临时例外。随机短号防止旧答案被误作第二次调用。 */
async function ruleTask(page,context) {
  const tag='RULE-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构核对 '+tag+'。'+context+' 本次有效期是多少分钟？仅回复题号、一个阿拉伯整数和单位“分钟”，不要发码。'
  const id=await commit(page,question,false)
  return {id,tag,question,override:''}
}

/** 每一新题仅经原生四证及独立确认投递一次，失败不重验。返回实答供后续原卡逐字复查。 */
async function answerRule(board,item,expected) {
  await verify(board,item)
  await send(board,item)
  return readAnswer(board,item,expected)
}

/** 只读原卡，比对原输入与唯一题号后再核分钟数。切换卡片须等本题到达，不能读取上个面板残留。 */
async function readAnswer(board,item,expected) {
  await button(item.card,'查看答复').waitFor({timeout:180000})
  await item.card.getByText('已用 1 / 1 次　预留 0 次',{exact:true}).waitFor()
  await button(item.card,'查看答复').click()
  await board.details.locator('[data-reading-input]').filter({hasText:item.tag}).waitFor()
  const text=await board.details.locator('[data-reading-answer]').textContent()
  assert.ok(await board.details.locator('[data-reading-input]').textContent()===item.question)
  // 同一项目也不允许同时复述上题的编号或期限，禁止单靠在整段回复中搜索数字得出通过结论。
  assert.ok(text&&text.split(item.tag).length===2&&!board.cards.some(other=>other!==item&&text.includes(other.tag)))
  const answer=text.replace(item.tag,'')
  assert.deepEqual(answer.match(/\d+/g),[String(expected)])
  assert.match(answer,/\d+\s*分钟/)
  await board.panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  return text
}

/** 截取当前任务及队列的实际可见布局。遮盖动态标识和文本，仅归档固定阶段、宽度命名的原图。 */
async function picture({ui,output,board},width,step) {
  const {page}=ui,name='组合五-'+step+'-'+width+'.png'
  await resize(ui,width)
  const valid=await page.evaluate(w=>innerWidth===w&&[document.documentElement,...document.querySelectorAll('dialog[open],.queueDetails,.queueCard')]
    .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1),width)
  assert.ok(valid)
  const ids=board.cards.flatMap(({id,tag})=>[id,tag])
  let visible=await page.locator('body').innerText()
  for(const id of ids)visible=visible.replaceAll(id,'本次任务')
  safeJson(visible.replaceAll('\\','/'))
  const mask=[page.locator('textarea,input[type=text],span[title],.source>small,[data-reading-input],[data-reading-answer]'),
    ...ids.map(id=>page.getByText(id))]
  writeFileSync(join(output,name),await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'}),{flag:'wx'})
  checkImage(join(output,name),width)
  return name
}

/** 首单尚未签收不能建立第二份。通用 open 严格要求两卡，此处另核相同的实传入口及唯一原卡。 */
async function firstBoard(page,item) {
  await button(page,'主会话').click()
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('设置名额并追加额度后，逐项核对虚构文字。',{exact:true}).waitFor()
  // 禁用模拟分支。必须仅有一份已确认单步任务，不用列表中的第一项猜测归属。
  assert.equal(await panel.locator('.queueSignals').count(),0)
  assert.equal(await button(panel,'调度就绪项').count(),0)
  assert.equal(await panel.locator('[data-queue-task]').count(),1)
  const card=panel.locator('[data-queue-task="'+item.id+'"]')
  assert.equal(await card.locator('[data-queue-item]').count(),1)
  const board={panel,cards:[{...item,card}],details:panel.locator('.queueDetails')}
  await limits(board)
  return board
}

/** 回到原项目负责人对话，核实没有残留编辑或引擎覆盖。仅从当前仍生效的本地规则读取下一题上下文。 */
async function returnRule(page,panel,reload=false) {
  await button(panel,'关闭执行队列').click()
  await panel.waitFor({state:'hidden'})
  if(reload)await page.reload()
  await button(page.locator('nav.side'),project).click()
  // 必须先核空稿后读取规则，不准通过清空旧编辑掩盖错误保留或串用。
  const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await lead.getByRole('heading',{name:'核销员 · '+project,exact:true}).waitFor()
  for(const name of ['消息草稿','本次引擎','规则内容'])assert.ok(await lead.getByLabel(name,{exact:true}).inputValue()==='')
  await lead.getByText('已同步',{exact:true}).waitFor()
  return inspectRule(page)
}

/** 同一主窗重载后重读两个原始答案。只查已完成项，任何可再次投递的入口都不能用来替代原答复。 */
async function reviewRules(ui,board,tasks,answers) {
  await returnRule(ui.page,board.panel,true)
  await button(ui.page,'主会话').click()
  const restored=await open(ui.page,tasks)
  for(const [index,item] of restored.cards.entries()){
    assert.equal(await button(item.card,'核对只读步骤').count(),0)
    assert.ok(await readAnswer(restored,item,index?10:5)===answers[index])
  }
  await ledger(ui,tasks,2)
}

/** 组合五先签收例外，再明确抄录默认规则建立新题。仅证明操作者主动选用，不声称程序隐式记忆或真人代办。 */
export async function deliverRules({ui,output}) {
  assert.equal(process.env.BANDI_WIN_ACCEPTANCE,'installed')
  assert.equal(process.env.BANDI_W20_CANDIDATE,'1')
  const {page}=ui,check=await prepare(ui)
  const order=orderWatch({ui,output,check,project,rule})
  const temporary=await ruleTask(page,exception)
  const first=await firstBoard(page,temporary)
  await order.sample([temporary],[])
  // 原先先拟两份才依次发送，无法证明前一答复没有改变下一次选择。签收及结算核明前不拟第二项。
  const answers=[await answerRule(first,first.cards[0],5)]
  await order.sample([temporary],answers)
  const normal=await ruleTask(page,await returnRule(page,first.panel))
  assert.ok(temporary.id!==normal.id&&normal.tag!==temporary.tag)
  // 明示原规则仍可用，旧要求没有变成后续步骤的附带文本。只读检查不在生产数据库取样。
  await inspectRule(page)
  const tasks=[temporary,normal]
  check()
  await ledger(ui,tasks,1)
  await button(page,'主会话').click()
  const board=await open(page,tasks),view={ui,output,board}
  // 仅给新任务追加一次，不更改已消费的首单额度，也不重复设置全局名额。
  const second=board.cards[1].card
  await board.panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  await second.getByLabel('追加调用数',{exact:true}).fill('1')
  await button(second,'追加额度').click()
  await second.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  await order.sample(tasks,answers)
  const files=[await picture(view,1440,'核对两项')]
  // 重新打开首单，逐字核对其答复且排除第二题标记。两卡不得共用投递许可。
  assert.ok(await readAnswer(board,board.cards[0],5)===answers[0])
  files.push(await picture(view,1280,'本次答复'))
  answers.push(await answerRule(board,board.cards[1],10))
  files.push(await picture(view,1024,'下次答复'))
  check()
  await ledger(ui,tasks,2)
  const rows=await order.sample(tasks,answers)
  // 同窗刷新后再次检查计划、输入、原答复、无残留草稿与零增发。保持原报告、三张图及实传口径。
  await reviewRules(ui,board,tasks,answers)
  await order.sample(tasks,answers)
  const result={项目规则分钟:10,本次分钟:5,后续分钟:10,后续引用:'本机核对后逐字选用',步骤引擎:['Codex','Codex'],
    任职默认:'Codex',独立已确认计划:2,项目调度:2,独立核验次数:8,本题答复:2,自动补发:0,截图:files,实传:rows}
  order.finish(result)
  return result
}
