import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {attach,shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {prepareLoginChange,verifyLoginChange} from './project-login-window.mjs'
import {checkProjectFiles} from './project-window.mjs'
import {verifiedFolder} from './win-accept-window.mjs'
import {watchMainWindow,confirmTrialExit} from './win-window.mjs'

/** 固定本批原库与两个虚构仓的目录身份。审批库和交付库用途不同，不能把已有交付数据借给登录追加。 */
function scope(ui,output){
  const {app,root,profile,database,folder,sample}=ui
  assert.ok(!ui.projectDelivery&&folder===verifiedFolder(app,root))
  assert.ok(dirname(root)===realpathSync.native(tmpdir())&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-auth.sqlite')&&sample===join(root,'商城研发'))
  // 输出位于本次控制器的独占根下，只包含明确列名的分阶段脱敏截图。原文件可因写入改变，另按业务回执和完整内容核验。
  const dirs=[root,profile,sample,join(sample,'前端'),join(sample,'服务'),output,database]
  const current=()=>dirs.map(path=>{
    const stat=lstatSync(path,{bigint:true})
    assert.ok(!stat.isSymbolicLink()&&stat.ino>0n&&realpathSync.native(path)===path)
    assert.ok(path===database?stat.isFile()&&stat.nlink===1n:stat.isDirectory())
    return [stat.dev,stat.ino,stat.birthtimeNs]
  })
  const original=current()
  return ()=>{
    assert.deepEqual(current(),original)
    checkProjectFiles(ui,output)
  }
}

/** 每轮须有原宿主新预留和单次许可，分别交回本题的候选。任何错误立即退出，不在同一或相邻回合补发。 */
async function round({control,host,check},name,kind,first){
  check()
  const reservation=await host.read()
  const {reserved}=reservation
  assert.ok(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(reserved)&&reserved!==first)
  assert.deepEqual(reservation,{reserved})
  control.write({reserved})
  // 预检不产生投递权，必须让同一任务的宿主重新核实原生关联、目录、冻结和待批状态。
  const proof=await control.read()
  assert.ok(proof.case===name&&proof.attemptId===reserved)
  check()
  host.write(proof)
  assert.deepEqual(await host.read(),{permitted:true})
  control.write({permitted:true})
  const outcome=await control.read()
  assert.ok(outcome.case===name&&outcome.attemptId===reserved)
  check()
  host.write(outcome)
  assert.deepEqual(await host.read(),{[kind]:true})
  return reserved
}

/** 独立只读登记。核对本机原任务、原追加、待批命令失效后两次调用和发布决定，原凭据不离开主进程。 */
async function audit({ui,check},version){
  check()
  const {database,profile}=ui
  const read=await ui.app.evaluate(({app},{database,profile})=>{
    const {join}=process.getBuiltinModule('node:path')
    if(app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-auth.sqlite'))throw Error('登录范围不符')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445033)throw Error('审批原库不符')
      // 只有 A 的一份补充，接收与停止分别回到它的登记请求。不能只看标题或拿同一回合的停止当接收。
      const rows=db.prepare(`SELECT e.kind,e.version FROM plan_events r JOIN org_scopes s ON s.id=r.scope
        JOIN plan_events e ON r.scope=e.scope AND r.taskId=e.taskId AND r.draftId=e.draftId
        WHERE s.name='A 商城' AND r.kind='recorded' AND (e.kind='recorded' OR json_extract(e.proof,'$.original')=r.requestId)
        ORDER BY e.rowid`).all()
      // 首次安全暂停后仅允许一笔无目录的追加接收。两份调用已结束仍需单独的确认才能新增计划版本。
      const scalar=sql=>db.prepare(sql).get().n
      return {rows,calls:scalar('SELECT count(*) n FROM queue_calls'),ended:scalar("SELECT count(*) n FROM queue_calls WHERE state='ended'"),
        distinct:scalar(`SELECT count(DISTINCT c.attemptId) n FROM plan_events e
          JOIN queue_calls c ON c.attemptId=json_extract(e.proof,'$.call') AND c.scope=e.scope AND c.taskId=e.taskId
          WHERE json_extract(e.proof,'$.origin')='project' AND (e.kind='stopped' OR (e.kind='received' AND c.paths='[]'))`),
        verified:scalar("SELECT count(*) n FROM plan_events WHERE kind='verified'"),
        version:scalar('SELECT max(version) n FROM plan_versions')}
    }finally{db.close()}
  },{database,profile})
  const rows=['recorded','stopped','received'].map(kind=>({kind,version:1}))
  if(version===2)rows.push({kind:'included',version})
  assert.deepEqual(read,{rows,calls:2,ended:2,distinct:2,verified:0,version})
}

/** 重载核实原审批与新版后，按同一任务重新访问主会话、详情和所属项目。六项本机规则检查不属于计划的成果验证。 */
async function surfaces({page}){
  await button(page,'主会话').click()
  const card=page.locator('[data-task-id]').filter({has:page.locator('.planProgress')})
  const progress=card.locator('.planProgress')
  await progress.filter({hasText:/项目会话.*原 v1.*已记录.*已核实停止.*已接收.*已纳入计划 v2.*尚未验证/}).waitFor()
  const text=await progress.innerText()
  assert.doesNotMatch(text,/已验证|已接收（模拟）/)
  // 核对三处的绑定而非只比较文本，不能把 B 分页或新建的另一任务误算为同一件事。
  const original=await card.getAttribute('data-task-id')
  assert.ok(original)
  await button(card,'查看任务').click()
  await page.locator('main .taskSteps').waitFor()
  assert.equal(await card.getAttribute('data-task-id'),original)
  assert.equal(await progress.innerText(),text)
  await button(page,'A 商城').click()
  await page.getByRole('region',{name:'项目负责人对话'}).waitFor()
  assert.equal(await card.getAttribute('data-task-id'),original)
  assert.equal(await progress.innerText(),text)
}

/** 通过项目卡单独发起模板模拟检查。先有第二版未验证的完整反例，再核对三入口同一项、原库结果及过期命令。 */
async function formResult({ui,check,output}) {
  check()
  const {page,database,profile}=ui
  const card=page.locator('[data-task-id]').filter({has:page.locator('.planProgress')})
  const id=await card.getAttribute('data-task-id')
  await card.getByText('核对本版模拟登录',{exact:true}).click()
  await button(card,'运行并保存模拟检查').click()
  const label='本版表单与验证码 11 项模拟检查通过，未发送短信。'
  await card.getByText(label,{exact:true}).waitFor({timeout:12000})
  const text=await card.locator('.planProgress').innerText()
  assert.match(text,/已记录.*已接收.*已纳入计划 v2.*已验证（仅模拟）/)
  // 回主会话和任务详情均检查原号及本版核验内容，不能以同名项目或管理页信息替代。
  await button(page,'主会话').click()
  await card.getByText(label,{exact:true}).waitFor()
  assert.equal(await card.getAttribute('data-task-id'),id)
  assert.equal(await card.locator('.planProgress').innerText(),text)
  await button(card,'查看任务').click()
  await page.locator('main .taskSteps').waitFor()
  await card.getByText(label,{exact:true}).scrollIntoViewIfNeeded()
  assert.equal(await card.getAttribute('data-task-id'),id)
  assert.equal(await card.locator('.planProgress').innerText(),text)
  const files=[]
  await shot({...ui,files},output,'登录-模拟表单',page,async({path,...options})=>{
    writeFileSync(path,await page.screenshot(options),{flag:'wx'})
  })
  // 直接核对同一审批库中实际分工回执，排除把时钟预检、旧命令或模拟人工验收当作本次独立检查。
  const facts=await ui.app.evaluate(({app},{id,database,profile})=>{
    const {join}=process.getBuiltinModule('node:path')
    if(app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-auth.sqlite'))throw Error('WRONG_SCOPE')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      const tested=db.prepare(`SELECT e.proof FROM plan_events e JOIN plan_sample_artifacts a USING(scope,taskId,version)
        JOIN plan_events r ON r.scope=e.scope AND r.taskId=e.taskId AND r.kind='recorded' AND r.draftId=e.draftId
        WHERE e.kind='verified' AND e.version=2 AND e.taskId=? AND json_extract(e.proof,'$.origin')='login-form'
          AND json_extract(e.proof,'$.original')=r.requestId AND json_extract(e.proof,'$.changeRef')=a.changeRef
          AND json_extract(e.proof,'$.artifactId')=a.artifactId`).all(id)
      if(tested.length!==1)throw Error('WRONG_VERSION')
      const proof=JSON.parse(tested[0].proof)
      return {checks:proof.run.checks.filter(item=>item.passed===true).length,steps:proof.results.map(item=>item.key),
        calls:db.prepare('SELECT count(*) n FROM queue_calls').get().n,
        expired:db.prepare("SELECT count(*) n FROM auth_evidence WHERE state='expired' AND consumedAt IS NULL AND receiptId IS NULL").get().n}
    }finally{db.close()}
  },{id,database,profile})
  assert.deepEqual(facts,{checks:11,steps:['login','check'],calls:2,expired:1})
  await button(page,'主会话').click()
  await card.getByText(label,{exact:true}).waitFor()
  check()
  return {版本:2,检查:facts.checks,已验证:'仅模拟',原命令仍失效:true,新增执行:0,截图:files}
}

/** 真实写入只由原审批按钮触发。第二次独立回合只接收补充，宿主证明两次回执后另等控制器的明确发布决定。 */
async function exercise(context,name){
  const {control,host,ui,output,check}=context
  check()
  host.write({case:name,login:true})
  const first=await round(context,name,'offered')
  const before=await prepareLoginChange({ui,output})
  control.write({pending:true})
  const next=await control.read()
  assert.deepEqual(Object.keys(next),['next'])
  assert.match(next.next,/^W17-L-[a-f0-9]{16}$/)
  host.write(next)
  await round(context,next.next,'received',first)
  // 此时先读首版尚未改动，再允许测试控制器单独模拟用户确认，模型肯定答复不能自动批准新版。
  await audit(context,1)
  control.write({received:true,version:1})
  assert.deepEqual(await control.read(),{confirm:true})
  check()
  host.write({confirm:true})
  const {revision}=await host.read()
  assert.ok(revision.version===2&&revision.ordersUnchanged&&revision.checks.length===6)
  const after=await verifyLoginChange({ui,output})
  await surfaces(ui)
  await audit(context,2)
  const simulation=await formResult(context)
  // 保留前两版原事实，在同一任务上单独更换联系人和交付人。不得沿用表单结论或旧命令的决定。
  const {handoff}=await import('./w20-login-lead.mjs')
  return {report:{before,after,revision},simulation,handoff:await handoff(context)}
}

/** 由 W20 独立窗口启动器传入已核实的同版程序和单次管道。实传及合成仅用各自专用分支，窗口从不接触中转配置。 */
export async function login({input,control,launch,listen,stage}){
  const live=input.mode==='w20-login'
  assert.deepEqual(input,{scenario:'w20',mode:live?'w20-login':'w20-login-offline'})
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&stage===process.env.BANDI_WIN_ACCEPTANCE)
  assert.ok(live?stage==='installed':['installed','stage'].includes(stage))
  control.write({ready:true,count:2})
  const packet=await control.read()
  assert.deepEqual(Object.keys(packet),['case'])
  assert.match(packet.case,/^W17-[a-f0-9]{16}$/)
  // 题号只通过本次私有管道传递，不放入截图名和批次记录。新目录独占，旧窗口和旧审批库不能接续。
  const output=join(tmpdir(),'shots')
  mkdirSync(output)
  const pipe=await listen()
  let first,watch,report
  try{
    first=await launch({mode:'login',channel:pipe.project,runtime:'{}'})
    watch=watchMainWindow(first)
    const ui=await attach(first,1280)
    const host=await pipe.connected
    assert.deepEqual(await host.read(),{hello:pipe.nonce})
    report=await exercise({ui,output,host,control,check:scope(ui,output)},packet.case)
    assert.equal(watch.check(),0)
    assert.deepEqual([...first.errors,...ui.errors],[])
  }finally{
    watch?.end()
    pipe.close()
    if(first)await finishFiles(first)
  }
  confirmTrialExit(first.child)
  // verified 表示原方案刚纳入时的历史断点，后续独立的表单模拟另列，绝不把它当成外部执行。
  return {...report,views:3,verified:0,extraWindows:0}
}
