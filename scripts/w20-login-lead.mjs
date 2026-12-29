import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {after,calls,facts} from './auth-proof.mjs'
import {button} from './home-check.mjs'
import {projectShot} from './project-window.mjs'

const privateDraft='虚构灯会首任私聊留存，禁止转交'
const files=['登录-独立改派-1280.png','登录-原版历史-1280.png']

/** 在原 W17-L 审批库只读检查同一任务。用过去两版及原申请、分页、计量的摘要作本轮内存对照，不导出任务号或路径。 */
async function inspect({ui,check,taskId},version){
  check()
  const {app,profile,database}=ui
  const report=await app.evaluate(({app},{profile,database,taskId,privateDraft})=>{
    const {join}=process.getBuiltinModule('node:path')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const {createHash}=process.getBuiltinModule('node:crypto')
    if(app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-auth.sqlite'))throw Error('登录范围不符')
    const db=new DatabaseSync(database,{readOnly:true})
    try{
      // 同一快照先锁定原任务和旧库类型。不得借用交付库或按标题猜测另一件同名工作。
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445033||
        db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('审批原库不符')
      const rows=db.prepare(`SELECT v.scope,v.version,v.review,t.deliveryName FROM plan_versions v
        JOIN org_scopes s ON s.id=v.scope JOIN lead_tasks t USING(scope,taskId,version)
        WHERE v.taskId=? AND s.name='A 商城' ORDER BY v.version`).all(taskId)
      const scope=rows[0].scope
      // 两件动作属于同一原版步骤。写入有独立实际回执，关联命令失效后决不能领取、重获授权或留下效果。
      const actions=db.prepare('SELECT * FROM auth_evidence ORDER BY seq').all()
      const [write,command]=actions
      const bound=actions.length===2&&actions.every(a=>a.scope===scope&&a.taskId===taskId&&a.version===1)
      if(!bound||!write.proved||!write.receiptId||write.state!=='succeeded'||command.step!==write.step||
        command.originalId!==write.id||command.state!=='expired'||command.consumedAt||command.decidedAt||command.receiptId)
        throw Error('旧命令或原写入不符')
      // 分开查看验证历史和当前版。仅第二版可有原表单模拟记录，第三版不能再次写旧结论。
      const runs=db.prepare(`SELECT version FROM plan_events WHERE scope=? AND taskId=? AND kind='verified'
        AND json_extract(proof,'$.origin')='login-form'`).all(scope,taskId)
      const total=db.prepare("SELECT count(*) n FROM plan_events WHERE kind='verified'").get().n
      const calls=db.prepare('SELECT * FROM queue_calls ORDER BY rowid').all()
      const terms=db.prepare('SELECT name,draft FROM org_lead_terms WHERE scope=? ORDER BY leadRevision').all(scope)
      // 小禾只接受交付责任，不从小林继承目录、私聊或操作许可。未确认前保留旧分工，确认后仍是原两名步骤执行者。
      const grants=db.prepare(`SELECT count(*) n FROM org_grants g JOIN org_posts p ON p.id=g.postId
        JOIN org_bots b ON b.id=p.botId WHERE g.scope=? AND b.name='小禾'`).get(scope).n
      const progs=rows.map(row=>JSON.parse(row.review))
      const sameSteps=JSON.stringify(progs.at(-1).snapshot.form.steps)===JSON.stringify(progs[1].snapshot.form.steps)
      const orders=db.prepare(`SELECT v.taskId,v.version,v.requestId,q.id,q.state,q.attemptId FROM plan_versions v
        JOIN org_scopes s ON s.id=v.scope JOIN queue_items q ON q.taskId=v.taskId AND q.scope=s.id
        WHERE s.name='B 订单'`).all()
      // 旧版本确认与审批决定必须逐件保持，重新插入同名动作或重建另一份分页任务均会使对照失败。
      const events=db.prepare(`SELECT * FROM plan_events WHERE scope=? AND taskId=? AND version<=2 ORDER BY rowid`).all(scope,taskId)
      const digest=createHash('sha256').update(JSON.stringify([rows.slice(0,2),actions,calls,orders,events])).digest('hex')
      return {versions:rows.map(row=>row.version),delivery:rows.map(row=>row.deliveryName),sameSteps,grants,
        separated:terms.length===2&&terms[0].draft===privateDraft&&terms[1].draft==='',
        clean:rows.every(row=>row.scope===scope&&!row.review.includes(privateDraft)),
        orders:orders.length===1&&orders[0].version===1&&orders[0].state==='queued'&&!orders[0].attemptId,
        calls:calls.length,runs:runs.map(run=>run.version),total,digest}
    }finally{db.close()}
  },{profile,database,taskId,privateDraft})
  check()
  const {digest,separated,...audit}=report
  assert.deepEqual(audit,{versions:version===3?[1,2,3]:[1,2],delivery:version===3?['小林','小林','小禾']:['小林','小林'],
    sameSteps:true,grants:0,clean:true,orders:true,calls:2,runs:[2],total:1})
  if(version===3)assert.ok(separated)
  return digest
}

/** 核对既有独立观察点和文件原件。账本失效本身不能证明命令未运行，也不能证明导出模板没有再写入。 */
async function original({ui,check}){
  check()
  const ledger=await facts(ui)
  assert.deepEqual(calls(ui),{写入:1,命令启动:0,命令正常退出:0})
  assert.deepEqual([ledger.允许,ledger.拒绝,ledger.已领取,ledger.回执],[1,0,1,1])
  // 不把正文、标识或文件名写入错误信息。原备注和后端约定均须逐字保持。
  const [,command]=ledger.动作
  assert.ok(command.状态==='已失效'&&!command.领取&&!command.决定&&!command.启动&&!command.有回执)
  assert.ok(readFileSync(ui.paths.template,'utf8')===after&&readFileSync(ui.paths.agreement,'utf8')==='姓名,房间,电话\n')
}

/** 原项目留一条可追溯的虚构私聊，再通过任职和换任两次独立决定任命小禾。换任不改派、不给新任授权目录。 */
async function replace({page,field,click,card}){
  await click('A 商城')
  const contact=page.getByRole('region',{name:'项目负责人对话'})
  await contact.waitFor()
  await page.getByText('项目负责人 · 小林 · v1',{exact:true}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  await field('消息草稿').fill(privateDraft)
  await button(contact,'保存草稿').click()
  await contact.getByText('已同步',{exact:true}).waitFor()
  // 配置只勾项目跟进。不撤销小林的普通任职，防止把失权和改派两种效果混为一项。
  await click('添加任职')
  await field('创建专属 Bot').check()
  await field('专属 Bot 名称').fill('小禾')
  await field('项目跟进').check()
  await click('确认任职')
  await button(page,'联系小禾').waitFor()
  await click('更换负责人')
  await field('候选负责人').selectOption({label:'小禾'})
  await click('预览换任')
  await click('确认换任')
  // 原交付人应仍为小林。两人分任时分别联系，新任不能看到首次保存的草稿。
  await page.getByText('项目负责人 · 小禾 · v2',{exact:true}).waitFor()
  await button(card,'联系项目负责人').waitFor()
  await button(card,'联系交付人').waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
}

/** 核对提交前的接手内容与原摘要。只改同一任务的交付人，任何旧决定或当前版本被抢先修改都须停止本次补测。 */
async function reassign(work,before){
  const {card,editor,field,page,output,ui,check}=work
  await button(card,'查看分工').click()
  await editor.getByText(/第 2 版交付人.*小林/).waitFor()
  await button(editor,'提出变更').click()
  await field('交付负责人').selectOption({label:'小禾'})
  await button(editor,'核对分工').click()
  await button(editor,'确认变更').waitFor()
  const preview=editor.locator('.planSummary')
  const text=await preview.innerText()
  for(const word of ['现任项目负责人　小禾','第 2 版交付人　小林','接手预览 · 小禾','原操作许可'])
    assert.ok(text.includes(word))
  assert.match(text,/可见目录\s*无/)
  assert.ok(!(await page.locator('body').innerText()).includes(privateDraft))
  // 只有明确确认才能使 v3 出现。使用单独的两张图，不改变 W17-L 五张原证据或其文件清单。
  assert.ok(await inspect(work,2)===before)
  check()
  await projectShot(ui,output,'登录-独立改派')
  await button(editor,'确认变更').click()
  await editor.waitFor({state:'hidden'})
  await button(card,'联系负责人兼交付人').waitFor()
}

/** 由最新任务回查历史。旧检查必须只读保留，不能成为 v3 的表单结论或新验收按钮。 */
async function history({card,editor,field,check,ui,output}){
  await card.getByText(/已确认分工 v3/).waitFor()
  const progress=card.locator('.planProgress')
  await progress.filter({hasText:/已纳入计划 v2.*尚未验证/}).waitFor()
  assert.doesNotMatch(await card.innerText(),/已验证|本版表单与验证码|核对本版模拟登录/)
  await button(card,'查看分工').click()
  await editor.getByText(/第 3 版交付人.*小禾/).waitFor()
  await button(editor,'查看历史').click()
  // 历史分工左侧按当时的真实署名读取，右侧三版共用时间线。确认和变更按钮必须同时不可用。
  await field('已确认版本').selectOption('2')
  await editor.getByText('已确认 · 第 2 版',{exact:true}).waitFor()
  await editor.getByText(/^交付负责人\s*小林/).waitFor()
  await editor.getByText('已验证 · 第 2 版',{exact:true}).scrollIntoViewIfNeeded()
  for(const label of ['确认变更','提出变更'])assert.equal(await button(editor,label).count(),0)
  check()
  await projectShot(ui,output,'登录-原版历史')
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
}

/** 同一 W17-L 原任务已独立完成 v2 模拟检查后调用。复用控制器原件核验和输出目录，只返回脱敏的交接事实和两件截图名。 */
export async function handoff({ui,check,output}){
  check()
  const {page}=ui
  await button(page,'拆分任务').waitFor()
  const first=page.locator('[data-task-id]').filter({has:page.locator('.planProgress')})
  await first.getByText(/本版表单与验证码 11 项模拟检查通过/).waitFor()
  const taskId=await first.getAttribute('data-task-id')
  assert.ok(/^[a-f0-9-]{36}$/i.test(taskId))
  const work={ui:{...ui,files:[]},page,check,output,taskId,card:page.locator('[data-task-id="'+taskId+'"]'),
    editor:page.getByRole('dialog',{name:'任务分工',exact:true}),field:name=>page.getByLabel(name,{exact:true}),
    click:name=>button(page,name).click()}
  // 不重复模型请求和写入。原命令已在追加时失效，此处验证换任、改派、回看均未恢复它。
  const before=await inspect(work,2)
  await original(work)
  await replace(work)
  await reassign(work,before)
  await history(work)
  assert.ok(await inspect(work,3)===before)
  await original(work)
  assert.deepEqual(work.ui.files,files)
  return {原交付:'小林',现任:'小禾',改派版:3,旧命令:'已失效未领取',旧回执保留:true,私聊排除:true,
    沿用验证:0,新增调用:0,截图:work.ui.files}
}
