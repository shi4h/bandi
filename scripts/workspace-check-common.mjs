import assert from 'node:assert/strict'
import {button} from './native-project-check.mjs'
import {resize} from './win-window.mjs'

export {button,resize}

/** 用普通设置入口选择本机默认引擎，核对无中转、配置保留及角色选择。此步只查询版本。 */
export async function chooseEngine(ui,engine='Codex',checkRoles=false) {
  const {page,report,stage}=ui
  stage('选择默认客户端')
  const field=page.getByRole('textbox',{name:'草稿',exact:true})
  const text=await field.inputValue()
  await button(page,'设置').click()
  const panel=page.getByRole('dialog',{name:'AI 引擎设置'})
  await panel.waitFor()
  assert.equal(await panel.getByText(/第三方|中转/).count(),0)
  // 只保存本机核实的版本字符串，选择前必须见到该客户端按钮，原登录由各程序自己掌管。
  await button(panel,'设为默认 '+engine).waitFor()
  const versions=await page.evaluate(async()=>(await window.bandi.tools('list')).versions)
  assert.ok(versions[engine]&&Object.entries(versions).every(([name,version])=>
    ['Codex','Antigravity','Gemini'].includes(name)&&/^[0-9.]+(?:-[\w.-]+)?$/.test(version)))
  report.客户端=versions
  if(checkRoles) {
    await ui.shot(1280,'已探测客户端')
    await button(panel,'模型分工').click()
    assert.equal(await panel.locator('select').count(),6)
    const hint=await panel.innerText()
    assert.ok(hint.includes('Codex 开发，Antigravity 复核')&&!hint.includes('Gemini 审核'))
    await ui.shot(1024,'六项模型分工')
    await button(panel,'本机客户端').click()
  }
  await button(panel,'设为默认 '+engine).click()
  await panel.getByText('默认引擎',{exact:true}).waitFor()
  await button(panel,'完成').click()
  await panel.waitFor({state:'hidden'})
  await page.locator('.agentDesk').waitFor()
  assert.equal(await field.inputValue(),text)
  await resize(ui,1440)
}

/** 点击明确的本机拆分操作。未检测到本地拆分按钮时不得按通用回车，以免把联测原稿当聊天发出。 */
export async function splitWork(page,body,viaButton=false) {
  const field=page.getByRole('textbox',{name:'草稿',exact:true})
  await field.fill(body)
  if(viaButton)await button(page,'＋ 新任务').click()
  else{
    const split=button(page,'核对去向')
    await split.first().waitFor()
    await field.press('Enter')
  }
  const panel=page.getByRole('dialog',{name:'拆分任务',exact:true})
  assert.equal(await panel.getByLabel('拆单消息').inputValue(),body)
  await button(panel,'预览拆分').click()
  await panel.locator('.splitRow').first().waitFor()
  return panel
}

/** 仅校对公开的固定状态和可见按钮。诊断时只返回预定义类别，避免正文或机器路径进入日志。 */
export async function screen(page) {
  return page.evaluate(()=>{
    const all=Array.from(document.querySelectorAll('button')).filter(b=>b.offsetHeight>0)
    const labels=all.map(b=>(b.ariaLabel||b.textContent||'').trim()).filter(s=>/^[\u4e00-\u9fa5\d +＋]{1,20}$/.test(s))
    const known=['请选择','已确认','已暂停','原件','权限','不支持','失效','待核对','待派发','核对执行','出错','失败','不可用','提交']
    return {可见按钮:labels.slice(-22),提示:known.filter(s=>document.body.innerText.includes(s))}
  }).catch(()=>({}))
}

/** 只读核对当前临时库的运行时刻、队列终态和 Token。无回执保留空值，不保存模型正文、真实目录或身份。 */
export async function runAudit(ui) {
  const stats=await ui.app.evaluate(({app},profile)=>{
    if(!process.getBuiltinModule||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)return
    const path=process.getBuiltinModule('node:path'),fs=process.getBuiltinModule('node:fs')
    if(!/^native-check-[A-Za-z0-9]{6}$/.test(path.basename(path.dirname(profile))))return
    const file=path.join(profile,'bandi-workspace.sqlite'),stat=fs.lstatSync(file)
    if(!stat.isFile()||stat.nlink!==1||path.relative(fs.realpathSync.native(file),file))return
    // 四路投递时服务正在写入，旧脚本跨多次独立查询读取计数会撞上写锁或拿到不同批次的行。
    // 只给只读观察连接短暂等待，随后在同一快照读取，不改变业务事务，也不重放确认动作。
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file,{readOnly:true,timeout:350})
    try {
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445731||
        db.prepare('PRAGMA user_version').get().user_version!==1)return
      const rows=db.prepare('SELECT n.engine,n.version,n.state,n.submitted_at,n.started_at,n.first_at,n.ended_at,n.tokens,'+
        'n.actions,a.state actual,c.state budget,c.reservedAt,q.at FROM native_run_log n '+
        'JOIN queue_attempts a ON a.id=n.attempt_id JOIN queue_calls c ON c.attemptId=a.id '+
        'JOIN queue_items q ON q.id=n.item_id ORDER BY n.rowid').all()
      const count=table=>db.prepare('SELECT COUNT(*) n FROM '+table).get().n
      // 不收集许可文本、未披露的诊断或时刻原始编号。首响从投递时刻起算，未回报时不能记零。
      return {预留数:count('queue_calls'),尝试数:count('queue_attempts'),记录数:count('native_run_log'),
        在途:count("queue_calls WHERE state IN ('held','started')"),回合:rows.map(row=>{
          const elapsed=(from,to)=>from&&to?Date.parse(to)-Date.parse(from):null
          const approvals=JSON.parse(row.actions).map(action=>['允许一次','拒绝'].includes(action.answer)?action.answer:'其他')
          return {引擎:row.engine,版:row.version,终态:row.state,队列:row.actual,名额:row.budget,审批:approvals,
            投递:!!row.submitted_at,受理:!!row.started_at,结束:!!row.ended_at,Token:row.tokens,
            预留至投递毫秒:elapsed(row.reservedAt,row.submitted_at),投递至受理毫秒:elapsed(row.submitted_at,row.started_at),
            首响毫秒:elapsed(row.submitted_at,row.first_at),结束毫秒:elapsed(row.submitted_at,row.ended_at)}
        })}
    } finally {db.close()}
  },ui.profile)
  assert.ok(stats&&stats.记录数===stats.回合.length)
  return stats
}
