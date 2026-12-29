import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button,resize,runAudit} from './workspace-check-common.mjs'
import {backToChat,confirmItem,setupProjects} from './workspace-flow-check.mjs'

const scope='松庭活动'
const start='虚构花市中有三盏蓝灯、两盏红灯。请只回答蓝灯数量，使用一个中文数字。'
const follow='上一题的另一种颜色有几盏灯？只回复“整理两盏红灯”这六个字，不要其他文字。'
const response='整理两盏红灯'
const editor=page=>page.getByRole('textbox',{name:'草稿',exact:true})
const jobs=page=>page.locator('main.agentDesk .agentJob')
const chat=page=>page.locator('main.agentDesk')
const goal='整理两盏红灯'

/** 独立虚构库只允许这两道固定问题。每道题先核对客户端、按钮、正文和是否选中上一问答，绝不补发。 */
export async function askOne(ui,index=0){
  const {page,stage,root}=ui
  stage(index?'明确引用上一轮问答':'普通问题独立受理')
  const current=editor(page)
  const question=index?follow:start
  assert.equal(await jobs(page).count(),index)
  if(index){
    await button(jobs(page).last(),'接着问').click()
    await button(page,'移除引用').waitFor()
  }
  assert.equal(await current.inputValue(),'')
  await current.fill(question)
  const send=button(chat(page),'发送')
  await send.waitFor()
  assert.equal(await current.inputValue(),question)
  assert.equal(await button(page,'移除引用').count(),index)
  assert.equal(await page.locator('.assignment,.permissionBox,.attachments .chip').count(),0)
  // 防止脚本重开后把旧回合当作待发送。运行入口只接受完全独立的新工作区。
  writeFileSync(join(root,'chat-'+index),new Date().toISOString(),{flag:'wx'})
  await send.click()
  const target=jobs(page).filter({hasText:question})
  await target.waitFor()
  assert.equal(await target.count(),1)
  assert.equal(await current.inputValue(),'')
  return target
}

/** 只核对回答、归属和是否支持显式追问。超时或不确定状态均停在原号，不以本地已受理代替模型已答。 */
export async function answered(ui,job,index=0){
  await job.locator('.pill:not(.running)').waitFor({timeout:135000})
  assert.equal(await job.locator('.pill').innerText(),'回合结束')
  assert.equal(await job.locator('.assignment,.permissionBox,.jobSteps').count(),0)
  assert.equal(await job.getByText('已引用上一轮问答',{exact:true}).count(),index)
  const excerpt=await job.locator('.markdown').innerText()
  const ok=excerpt.trim()===(index?response:'三')
  ui.report.问答??=[]
  ui.report.问答.push({明确引用:!!index,回答符合:ok,字数:excerpt.trim().length})
  assert.ok(ok)
}

/** 只读取独立新库的本次总管计量及预留，不收集个人问题、模型原文、本机账号或原生会话。 */
export async function chatAudit(ui){
  const {app,profile}=ui
  const result=await app.evaluate(({app},profile)=>{
    if(app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)return
    const path=process.getBuiltinModule('node:path'),fs=process.getBuiltinModule('node:fs')
    const file=path.join(profile,'local-projects-v1.sqlite')
    if(!/^native-check-[a-z0-9]{6}$/i.test(path.basename(path.dirname(profile)))||
      path.relative(fs.realpathSync.native(file),file)||!fs.lstatSync(file).isFile()||fs.lstatSync(file).nlink!==1)return
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file,{readOnly:true})
    try{
      const tasks=db.prepare('SELECT COUNT(*) n FROM agent_tasks').get().n
      const answers=db.prepare('SELECT body FROM jobs ORDER BY seq').all().map(({body})=>{
        const row=JSON.parse(body),meter=row.meter
        const delta=value=>value&&meter?.submittedAt?Date.parse(value)-Date.parse(meter.submittedAt):null
        return {总管:!!row.manager,终态:row.state,引擎:row.engine,已引用:!!row.replyTo,计量:meter?.state,
          Token:row.tokens??null,首响毫秒:delta(meter?.firstAt),结束毫秒:delta(meter?.endedAt)}
      })
      return {旧任务数:tasks,回答:answers}
    }finally{db.close()}
  },profile)
  assert.ok(result&&!result.旧任务数&&result.回答.every(row=>row.总管))
  return result
}

/** 以普通用户入口发送一次，再显式引用一次。只选后一条纯文字转分工，新步骤覆盖不得写回项目默认引擎。 */
export async function checkWorkspaceChat(ui,{send=false,offline=false}={}){
  const {report,page,stage}=ui
  await setupProjects(ui,[scope])
  assert.ok(offline?!send&&!report.原件&&report.客户端.Codex==='1.0.0':!send||report.原件&&report.允许真实发送)
  if(!send&&!offline){
    await editor(page).fill(start)
    await button(chat(page),'发送').waitFor()
    report.计量=await chatAudit(ui)
    assert.equal(report.计量.回答.length,0)
    return
  }
  await resize(ui,1280)
  for(const index of [0,1]){
    const job=await askOne(ui,index)
    await answered(ui,job,index)
  }
  stage('只选择后一条回答转分工')
  assert.equal(await page.locator('.taskList .jobLink,[data-plan-draft]').count(),0)
  await button(jobs(page).last(),'用这条答复拟定分工').click()
  const draft=page.getByRole('dialog',{name:'拆分任务',exact:true})
  assert.equal(await draft.getByLabel('拆单消息').inputValue(),goal)
  await button(draft,'预览拆分').click()
  const destination=draft.getByLabel('第1项范围')
  assert.equal(await destination.inputValue(),'')
  const option=destination.locator('option').filter({hasText:scope})
  await destination.selectOption(await option.getAttribute('value'))
  await button(draft,'生成独立草案').click()
  await draft.waitFor({state:'hidden'})
  const item={name:scope,goal,acceptance:'核对两盏灯，不扩大资料范围。',engine:'Antigravity'}
  await confirmItem(ui,item)
  // 只看下一份空白分工的缺省值，不必再发题或启用额外客户端。
  await button(page,scope).click()
  await button(page,'拟定分工').click()
  const form=page.getByRole('dialog',{name:'任务分工',exact:true})
  assert.equal(await form.getByLabel('步骤1引擎').inputValue(),'')
  assert.ok((await form.getByLabel('步骤1引擎').locator('option:checked').innerText()).includes('Codex'))
  await button(form,'关闭任务分工').click()
  await backToChat(page)
  report.计量=await chatAudit(ui)
  assert.ok(report.计量.回答.length===2&&report.计量.回答.every(row=>row.计量==='ended'))
  report.回执=await runAudit(ui)
  assert.ok(report.回执.尝试数===0&&report.回执.预留数===2&&report.回执.在途===0)
  report.分工={问答未建任务:true,只带后一条回答:true,本步引擎覆盖:true,下一份仍为原默认:true,正式任务:1}
  return item
}

/** 冷启保留本地问答正文与工作卡，不恢复跨进程引用能力和外部线程。 */
export async function restoredChat(ui,item){
  const {page,report}=ui
  await backToChat(page)
  await jobs(page).nth(1).waitFor()
  assert.equal(await jobs(page).count(),2)
  assert.equal(await button(page,'接着问').count(),0)
  await page.locator('.taskList .jobLink[data-task-id="'+item.id+'"]').waitFor()
  assert.deepEqual(await chatAudit(ui),report.计量)
  assert.deepEqual(await runAudit(ui),report.回执)
  // 本机只读回看必须精确定位第二题。旧题、原强隔离会话、任务步骤和其他客户端均无重新投递。
  await button(page,'回看原问答').click()
  const original=page.getByRole('dialog',{name:'原问答',exact:true})
  await original.getByText(follow,{exact:true}).waitFor()
  await original.getByText(goal,{exact:true}).waitFor()
  assert.ok(!(await original.innerText()).includes(start))
  await button(original,'关闭原问答').click()
  assert.deepEqual(await runAudit(ui),report.回执)
  report.分工.冷启回查无重发=true
  report.分工.原任务回看原问答=true
}
