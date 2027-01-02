import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import electron from 'electron'
import {_electron} from 'playwright'
import {application} from '../live-build.mjs'
import {checkTrialProfile} from '../live-runtime.mjs'
import {button} from '../home-check.mjs'
import {confirmTrialExit,watchMainWindow} from '../win-window.mjs'
import {checkActions,checkFailure,progressActions} from './task-actions.mjs'

// 显式运行前先构建当前分支的 dist/ui。目录选择器排除 Mac 的 /private，合成项目放在本次检出内。
const mac={skip:process.platform!=='darwin'}
async function fixture(t,scene) {
  const root=mkdtempSync(resolve('task-window-'))
  const identity=lstatSync(root).ino
  t.after(()=>{
    assert.equal(realpathSync.native(root),root)
    assert.equal(lstatSync(root).ino,identity)
    rmSync(root,{recursive:true})
  })
  const support=join(root,'Library/Application Support')
  const profile=join(support,'OnCue-Workbench-v1')
  const folder=join(root,'app')
  const project=join(root,'demo')
  const bin=join(root,'.local/bin')
  for(const path of [profile,project,bin])mkdirSync(path,{recursive:true})
  writeFileSync(join(profile,'fiction.scope'),'oncue-workbench-1')
  writeFileSync(join(project,'app.ts'),'// 合成项目')
  if(scene==='delegated') {
    writeFileSync(join(project,'login.test.mjs'),"import {readFileSync} from 'node:fs'\nimport assert from 'node:assert/strict'\nassert.match(readFileSync('app.ts','utf8'),/完成校验/)\n")
    const git=(...args)=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture',
      '-c','user.email=fixture@example.invalid',...args],{cwd:project,env:{HOME:root,PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1'}})
    git('init','-q','--template=','-b','dev')
    git('add','app.ts','login.test.mjs')
    git('commit','-qm','fixture')
  }
  writeFileSync(join(root,'scene'),scene)
  writeFileSync(join(root,'calls'),'')
  const roles=Object.fromEntries(['analysis','development','test','review'].map(model=>[model,{engine:'Codex',model}]))
  writeFileSync(join(profile,'personal-engine.json'),JSON.stringify({choice:'Codex',roles}))
  const env={HOME:root,CFFIXED_USER_HOME:root,TMPDIR:root,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}
  const client=readFileSync(new URL('task-client.cjs',import.meta.url),'utf8')
  for(const name of ['codex','gemini','agy']) {
    const file=join(bin,name)
    writeFileSync(file,'#!'+process.execPath+'\n'+client,{mode:0o700})
    assert.equal(execFileSync(file,['--version'],{env,encoding:'utf8'}).trim(),'1.0.0')
  }
  await application(folder,profile,true,false,false)
  const database=join(profile,'local-projects-v1.sqlite')
  let dbIdentity
  function calls() {
    return readFileSync(join(root,'calls'),'utf8').split('\n').filter(Boolean).map(JSON.parse)
  }
  function snapshot() {
    assert.equal(lstatSync(database).ino,dbIdentity)
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      const jobs=db.prepare('SELECT body FROM jobs ORDER BY seq').all().map(row=>JSON.parse(row.body))
      const tasks=db.prepare('SELECT t.id,t.closed,j.id AS latest FROM agent_tasks t LEFT JOIN jobs j ON t.latest=j.seq').all()
      assert.equal(tasks.length,1)
      assert.equal(tasks[0].closed,0)
      assert.equal(tasks[0].latest,jobs.at(-1).id)
      for(const job of jobs)assert.equal(job.taskId,tasks[0].id)
      const traces=db.prepare('SELECT job,id,body FROM agent_traces ORDER BY rowid').all()
        .map(row=>({job:row.job,...JSON.parse(row.body)}))
      assert.deepEqual(traces.map(trace=>trace.model),calls().map(row=>row.role))
      for(const trace of traces) {
        const owner=jobs.find(job=>job.id===trace.job)
        assert.ok(owner?.attempt)
        assert.equal(trace.attempt,owner.attempt)
      }
      // 聚焦任务会重新核对本地提交，核对时刻不属于派发凭据。
      for(const job of jobs)if(job.audit)delete job.audit.checkedAt
      const editions=db.prepare('SELECT job,version,body,seal FROM agent_editions ORDER BY version').all()
      const runs=db.prepare('SELECT seq,task,state,priority FROM agent_runs ORDER BY seq').all()
      return {jobs,traces,editions,runs,requests:calls()}
    } finally {db.close()}
  }
  async function open(work) {
    assert.equal(checkTrialProfile(support),profile)
    if(dbIdentity)assert.equal(lstatSync(database).ino,dbIdentity)
    const app=await _electron.launch({executablePath:electron,args:['--user-data-dir='+profile,'--disable-background-networking',folder],cwd:root,env})
    const child=app.process()
    let monitor
    try {
      assert.deepEqual(await app.evaluate(({app})=>[app.getPath('userData'),app.getPath('sessionData'),app.getAppPath()]),[profile,profile,folder])
      // 沿用 win-window 实窗夹具，仅响应隔离窗口退出提示，失联记录仍由服务恢复。
      await app.evaluate(({dialog})=>{
        dialog.showMessageBoxSync=(_owner,options)=>Number(options.title==='关闭工作空间')
      })
      const page=await app.firstWindow()
      const errors=[]
      page.on('pageerror',error=>errors.push(error.message))
      monitor=watchMainWindow({app,page})
      page.setDefaultTimeout(10000)
      const draft=page.getByLabel('草稿',{exact:true})
      await draft.waitFor()
      dbIdentity??=lstatSync(database).ino
      try {await work(page,draft,async mode=>{
        await app.evaluate(({dialog},directory)=>{
          dialog.showOpenDialog=async(_owner,options)=>{
            if(options.title!=='添加本地项目')throw Error(options.title)
            return {canceled:false,filePaths:[directory]}
          }
        },project)
        await button(page,'添加项目').click()
        await page.locator('.cueProjects').getByText('demo',{exact:true}).first().waitFor()
        await button(page,'主会话').click()
        await button(page,'本轮选项').click()
        await page.getByLabel('执行项目',{exact:true}).selectOption({label:'demo'})
        await page.getByLabel('总管派发',{exact:true}).selectOption(mode)
        await page.getByLabel('累计调用上限',{exact:true}).fill('12')
        if(mode==='auto')await page.getByRole('checkbox',{name:/授权本次自主派发/}).check()
        await page.keyboard.press('Escape')
      })} catch(error) {
        t.diagnostic(JSON.stringify(calls().map(row=>row.role)))
        t.diagnostic((await page.locator('body').innerText()).slice(-900))
        throw error
      }
      assert.deepEqual(errors,[])
      monitor.check()
    } finally {
      monitor?.end()
      await app.close()
    }
    confirmTrialExit(child)
  }
  return {root,open,calls,snapshot}
}

const current=page=>page.getByLabel('当前任务',{exact:true})
async function pending(page,count) {
  await button(page,'待我确认').click()
  await page.getByRole('group',{name:'待办分类'}).waitFor()
  await button(page,'全部 '+count).waitFor()
  const cards=page.locator('.pendingCard')
  assert.equal(await cards.count(),count)
  return cards
}

async function approve(page,expected) {
  const card=page.locator('.agentJob').filter({has:button(page,'允许一次')})
  await card.waitFor()
  assert.ok((await card.innerText()).includes(expected))
  await button(card,'允许一次').click()
  await card.waitFor({state:'hidden'})
}

const dualReasons=['测试验证未通过 · 本轮测试缺项','代码审核未通过 · 本轮审核否决']
async function inspectFailure(page,entry,reasons) {
  await checkFailure(entry,reasons)
  await button(entry,'继续修复并复验').click()
  const dialog=page.getByRole('dialog',{name:'继续修复并复验'})
  assert.equal(await dialog.getByLabel('退回意见').inputValue(),reasons.join('\n'))
  assert.match(await dialog.innerText(),/原方案验收项 · 24 项/)
  return dialog
}

for(const mode of ['manual','batch','auto'])
test('主会话实窗 · '+mode+' · 自动返修只派一次，验收失败后三入口一致，退回、重开、再授权沿原卡',mac,async t=>{
  const delegated=mode!=='manual'
  const {root,open,calls,snapshot}=await fixture(t,delegated?'delegated':'repair')
  const checks=delegated?['test']:['test','review']
  const reasons=delegated?['测试验证未通过 · v1-24 本轮测试缺项']:dualReasons
  const stages=['analysis','development',...checks,'development']
  // 分阶段取样，退出后统一断言，旧卡上的冗余操作也不能遮蔽后续重启、调用次数检查。
  const historicalActions={}
  async function recordHistory(page,stage,latest) {
    const previous=page.locator('.agentJob').filter({hasNot:latest})
    assert.ok(await previous.count())
    historicalActions[stage]=await progressActions(previous).allInnerTexts()
    // 按实际回合定位旧方案。入口按结构点击，改成「查看」也须通过同一组副作用核对。
    const before=snapshot()
    const old=before.jobs.find(job=>job.proposal?.status==='confirmed')
    assert.ok(old)
    const row=page.locator('#job-'+old.id)
    await row.waitFor()
    const newest=before.jobs.at(-1)
    const active=page.locator('#job-'+newest.id)
    const pendingCard=active.locator('section.assignment')
    const displayed=newest.proposal?.status==='pending'?await pendingCard.innerText():undefined
    const draft=page.getByLabel('草稿',{exact:true})
    const originalDraft=await draft.inputValue()
    const clicked=[]
    async function inspect(target) {
      clicked.push(await target.evaluate(el=>el.getAttribute('aria-label')||el.innerText.split('\n')[0]))
      await target.click()
      const history=page.getByRole('dialog',{name:'Bot 对话记录'})
      if(await history.isVisible()) {
        await history.locator('#history-round-'+old.id).waitFor()
        const navigate=button(history,'在主会话打开')
        if(await navigate.isVisible()) {
          await navigate.click()
          clicked.push('在主会话打开')
        } else await button(history,'关闭对话记录').click()
        await history.waitFor({state:'hidden'})
      }
      assert.equal(await page.getByRole('dialog').count(),0)
      await active.waitFor()
      await latest.waitFor()
      assert.equal(await draft.inputValue(),originalDraft)
      if(displayed!==undefined) {
        assert.equal(await pendingCard.innerText(),displayed)
        assert.equal(await button(page,'确认执行').count(),1)
        assert.ok(await button(pendingCard,'确认执行').isEnabled())
      }
      assert.deepEqual(snapshot(),before,stage+' · '+clicked.at(-1))
    }
    const card=row.locator('.assignment')
    const summary=card.locator(':scope > summary')
    if(await summary.isVisible())await inspect(summary)
    if(await card.isVisible())await inspect(card)
    // 执行详情下的自动分工也有单独的查看入口。
    for(const detail of await row.locator('.jobDetailsGroup details > summary').all()) {
      if(await detail.isVisible())await inspect(detail)
    }
    const entries=row.locator('button, a[href], [role=button]')
    for(const entry of await entries.all()) {
      if(await entry.isVisible()&&await entry.isEnabled())await inspect(entry)
    }
    if(!clicked.length)await checkActions(row)
    t.diagnostic(stage+' · 旧方案入口核对 '+JSON.stringify(clicked))
  }
  let failed,proposal
  await open(async(page,draft,delegate)=>{
    if(mode!=='manual')await delegate(mode)
    await draft.fill((mode==='manual'?'~/demo ':'')+'修改登录入口的校验功能')
    await button(page,'发送').click()
    if(mode!=='auto')await button(page,mode==='batch'?'确认整版并派发':'确认执行').click()
    if(delegated) {
      await approve(page,'app.ts')
      await approve(page,'node --test login.test.mjs')
    }
    await t.waitFor(()=>assert.deepEqual(calls().map(row=>row.role),stages),{timeout:15000})
    // 客户端收到正文早于宿主落盘阶段切换。等实际返修占用落盘后再采集逐次点击基线。
    await t.waitFor(()=>{
      const job=snapshot().jobs.at(-1)
      assert.equal(job.verification.repairing,true)
      assert.match(job.phase,/主力开发/)
    },{timeout:10000})
    const running=page.locator('.agentJob').filter({has:page.getByLabel('实时进展')})
    await checkActions(running)
    await recordHistory(page,'自动返修',page.getByLabel('实时进展'))
    assert.match(await current(page).innerText(),/执行中/)
    await checkActions(current(page))
    await pending(page,0)
    await button(page,'返回主会话').click()
    await checkActions(running)
    assert.deepEqual(calls().map(row=>row.role),stages)
    writeFileSync(join(root,'release'),'1')
    if(delegated) {
      await approve(page,'app.ts')
      await approve(page,'node --test login.test.mjs')
    }
    const report=page.getByLabel('任务回报',{exact:true})
    const details=await inspectFailure(page,report,reasons)
    await button(details,'关闭').click()
    await recordHistory(page,'验收未通过',report)
    const context=await inspectFailure(page,current(page),reasons)
    await button(context,'关闭').click()
    const dialog=await inspectFailure(page,await pending(page,1),reasons)
    await button(dialog,'确认退回原卡').click()
    await button(dialog,'授权拟定返修方案').waitFor()
    assert.deepEqual(calls().map(row=>row.role),[...stages,...checks])
    failed=snapshot()
    assert.equal(failed.jobs.length,2)
    assert.equal(failed.jobs[1].delegation?.mode??'manual',mode)
    assert.equal(!!failed.jobs[1].confirmedPlan.automatic,mode==='auto')
    assert.equal(failed.jobs[1].state,'attention')
    assert.equal(failed.jobs[1].verification.attempt,1)
    assert.deepEqual(failed.jobs[1].verification.checks,{test:'fail',review:delegated?'pending':'fail'})
  })
  await open(async page=>{
    const report=page.getByLabel('任务回报',{exact:true})
    await checkFailure(report,reasons)
    await button(report,'继续修复并复验').click()
    const dialog=page.getByRole('dialog',{name:'继续修复并复验'})
    const authorize=button(dialog,'授权拟定返修方案')
    await authorize.waitFor()
    assert.deepEqual(snapshot(),failed)
    await authorize.dblclick()
    await button(page,'确认执行').waitFor()
    proposal=snapshot()
    assert.equal(proposal.jobs.length,3)
    const next=proposal.jobs[2]
    assert.equal(next.taskId,failed.jobs[1].taskId)
    assert.equal(next.proposal.status,'pending')
    assert.deepEqual(next.proposal.criteria.map(item=>item.text),failed.jobs[1].confirmedPlan.criteria.map(item=>item.text))
    assert.equal(next.proposal.criteria.length,24)
    assert.ok(!next.delegation&&!next.confirmedPlan)
    if(delegated) {
      assert.equal(next.repairContext.requiresCriteria,true)
      assert.equal(next.repairContext.failedTests[0].title,'node --test login.test.mjs')
    }
    assert.equal(next.authorization.commit,false)
    assert.equal(next.authorization.push,false)
    assert.deepEqual(calls().map(row=>row.role),[...stages,...checks,'analysis'])
    assert.equal(calls().at(-1).approval,'never')
    assert.deepEqual(calls().at(-1).sandbox,{type:'readOnly',networkAccess:false})
  })
  await open(async page=>{
    await button(page,'确认执行').waitFor()
    const old=page.locator('#job-'+failed.jobs[1].id)
    assert.match(await old.innerText(),/历史回合.*已有后续回合/)
    await checkActions(old)
    await recordHistory(page,'重启待确认',button(page,'确认执行'))
    await checkActions(await pending(page,1),'确认执行')
    assert.deepEqual(snapshot(),proposal)
  })
  assert.deepEqual(historicalActions,{自动返修:[],验收未通过:[],重启待确认:[]})
})

for(const scene of ['pause','lost']) {
  const pause=scene==='pause'
  const status=pause?'已暂停':'待核实'
  test('主会话实窗 · '+status+'保留原尝试，重启不重投',mac,async t=>{
    const {open,calls,snapshot}=await fixture(t,scene)
    async function check(page) {
      const job=page.locator('.agentJob')
      await job.getByText(status,{exact:true}).first().waitFor()
      assert.match(await current(page).innerText(),new RegExp(status))
      await checkActions(current(page))
      if(pause) {
        assert.equal(await button(job,'恢复执行').count(),1)
        assert.equal(await job.getByRole('button',{name:/重试|继续修复|派发|确认执行/}).count(),0)
        await pending(page,0)
      } else {
        await checkActions(job)
        assert.match(await job.innerText(),/仍占用执行名额和目录/)
        assert.match(await page.locator('.boardCapacity').innerText(),/1 待核实/)
        const card=await pending(page,1)
        assert.match(await card.innerText(),/待核实/)
        await checkActions(card)
      }
      assert.deepEqual(calls().map(row=>row.role),['development'])
      const record=snapshot()
      assert.equal(record.jobs.length,1)
      assert.ok(record.jobs[0].attempt)
      assert.equal(record.jobs[0].state,pause?'paused':'interrupted')
      return record
    }
    let before
    await open(async(page,draft)=>{
      await button(page,'先出方案').click()
      await button(page,'快速直跑').waitFor()
      await draft.fill('~/demo 用 Codex 开发登录入口的校验功能')
      await button(page,'发送').click()
      if(pause) {
        await t.waitFor(()=>assert.equal(calls().length,1))
        await button(page,'更多回合操作').click()
        await page.getByRole('menuitem',{name:'暂停'}).click()
      }
      before=await check(page)
    })
    await open(async page=>assert.deepEqual(await check(page),before))
  })
}
