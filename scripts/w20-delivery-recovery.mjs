import assert from 'node:assert/strict'
import {lstatSync,readFileSync,realpathSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {after,commandTrace,facts} from './auth-proof.mjs'
import {attach,panel,read} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button,reference,rows,sameLocation} from './home-check.mjs'
import {checkProjectFiles} from './project-window.mjs'
import {cancel} from './recovery-exit.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {command,decide} from './w20-delivery-approval.mjs'

const markers={
  cut1:['写入','批准未领取'],
  cut2:['写入','启动'],
  cut3:['写入','启动','正常退出']
}

/** 只在原窗口已报告服务失联后核实 profile 内本批检查器是否退出。信号 0 不结束进程，未确认回收禁止重开。 */
export async function checkerExited(profile) {
  const path=join(profile,'本次检查器在途.tmp')
  const stat=lstatSync(path,{bigint:true})
  assert.ok(stat.isFile()&&stat.nlink===1n&&stat.size<=10n&&realpathSync.native(path)===path)
  const value=readFileSync(path,'utf8')
  // 服务只在完整写入且未关闭输入时记录子进程。不能把缺少记录或不可访问当成进程已退出。
  assert.ok(/^[1-9][0-9]{0,9}$/.test(value)&&Number(value)<=0x7fffffff)
  for(let check=0;check<60;check++){
    try{process.kill(Number(value),0)}
    catch(error){
      if(error.code!=='ESRCH')throw Error('本次检查器退出状态不明')
      // 进程号不进入验收记录。只在确认同一临时观察文件后移除，不能按目录或通配符清理。
      const now=lstatSync(path,{bigint:true})
      assert.ok(now.isFile()&&now.nlink===1n&&now.dev===stat.dev&&now.ino===stat.ino&&now.mtimeNs===stat.mtimeNs)
      unlinkSync(path)
      return true
    }
    await delay(100)
  }
  throw Error('本次检查器仍未退出')
}

/** 原回合和唯一计量同时待查，不能从新的同名任务推断。只读本批已检查的交付库，返回固定布尔量。 */
export async function retained(ui,attempt) {
  for(let check=0;check<35;check++){
    const ok=await ui.app.evaluate(({app},{profile,database,attempt})=>{
      if(app.getPath('userData')!==profile)throw Error('本次工作台不匹配')
      const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
      try{
        // 原生问答必须零次，保留此次已开始的队列计量，不能因服务断开而补一次新的开发尝试。
        const row=db.prepare("SELECT a.state,q.state item,c.state call FROM queue_attempts a "+
          "JOIN queue_items q ON q.attemptId=a.id AND a.itemId=q.id JOIN queue_calls c ON c.attemptId=a.id "+
          "WHERE a.id=? AND (SELECT count(*) FROM queue_attempts)=1 AND (SELECT count(*) FROM queue_calls)=1 "+
          "AND (SELECT count(*) FROM attempts)=0").get(attempt)
        return row?.state==='unknown'&&row.item==='unknown'&&row.call==='started'
      }finally{db.close()}
    },{profile:ui.profile,database:ui.database,attempt})
    if(ok)return true
    await delay(100)
  }
  throw Error('原开发回合未保留待核实占用')
}

/** 直接读取独立探针和审批账本。服务退出时数据库不得自行推断执行回执，重开只改变未知或失效状态。 */
async function inspect(ui,role,reopened) {
  assert.deepEqual(commandTrace(ui),markers[role])
  const ledger=await facts(ui,true),claimed=role!=='cut1'
  const [write,test]=ledger.动作
  const status=reopened?(claimed?'待核实':'已失效'):(claimed?'已领取':'已授权')
  // 正向写入已真实发生。即使探针看见进程正常退出，没有对应的业务回执也必须保留未知结果。
  assert.deepEqual([ledger.允许,ledger.拒绝,ledger.已领取,ledger.回执],[2,0,claimed?2:1,1])
  assert.deepEqual([ledger.计量数,ledger.模拟事件,ledger.已完成步骤,ledger.下游未启动],[1,0,0,1])
  assert.ok(ledger.动作.length===2&&write.类型==='写入'&&write.状态==='成功'&&write.有回执&&write.启动)
  assert.ok(test.类型==='测试'&&test.状态===status&&test.决定&&!test.有回执&&!!test.领取===claimed)
  assert.ok(test.启动===null&&test.退出码===null&&test.结果===null)
  // 观察文件与业务账本分开。检查器只读，真实写入与备注字节必须在重启后保持不变。
  assert.ok(readFileSync(ui.paths.template,'utf8')===after)
  assert.ok(readFileSync(ui.paths.agreement,'utf8')==='姓名,房间,电话\n')
  return status
}

/** 取唯一原命令的总览印记，随后通过原按钮批准。仅当前固定中断角色的服务会在指定位置断开。 */
export async function interrupt(ui,stage,role) {
  const {page}=ui,{p,key}=stage
  const offered=await command(ui,stage)
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  // 通过总览重新定位同一项，另一张待办不能替代第二次审批。
  const rail=page.getByRole('toolbar',{name:'快捷导轨',exact:true})
  await button(rail,'快捷进入总览').click()
  const line=await rows(page,1),ref=await reference(line)
  const {item,target}=await sameLocation(page,ref,'live')
  assert.ok(item.kind==='approval'&&item.scopeId===key.scopeId&&target.stepId===key.stepId&&target.taskId===key.taskId)
  await button(line,'查看原项').click()
  await p.open('command','pending')
  // 离开原项目会重签窗口印记，不能把正常换签误判成新申请。只核对申请号，重开反例使用最后一份合法印记。
  const approval=await read(page,key)
  assert.equal(approval.approvalId,offered.approvalId)
  assert.deepEqual(commandTrace(ui),['写入'])
  // 不从外部杀进程。探针确认指定时点后自行退出，审批窗口不得在失联后继续接受答复。
  await p.click('仅允许本次')
  await page.getByRole('alert').filter({hasText:'本地服务失联'}).waitFor()
  await button(page,'重新连接').waitFor()
  assert.equal(await page.locator('dialog[open] .actionBody').count(),0)
  // 中途断开时原检查器靠服务关闭输入结束。它的消失只能说明没有遗留进程，不能据此判定命令成功。
  const exited=role==='cut2'?await checkerExited(ui.profile):undefined
  const original=await inspect(ui,role,false)
  const prompt=await cancel(ui)
  assert.match(prompt.message,/本地服务未能核实未完成工作/)
  assert.equal(prompt.defaultId,0)
  assert.equal(await inspect(ui,role,false),original)
  return {key,approval,ref,original,exited}
}

/** 在重开的工作台从原总览判断去向。未知操作回原步骤，未领取操作仅剩原回合待核实。 */
async function history(page,{key,ref,approval},claimed) {
  await page.getByText('无可用提议通道',{exact:true}).waitFor()
  await button(page.getByRole('toolbar',{name:'快捷导轨',exact:true}),'快捷进入总览').click()
  await sameLocation(page,ref,'expired')
  const line=await rows(page,1)
  const {item,target}=await sameLocation(page,await reference(line),'live')
  assert.ok(item.kind==='unknown'&&item.scopeId===key.scopeId&&item.version===key.version&&target.taskId===key.taskId)
  if(claimed){
    assert.ok(target.page==='work'&&target.stepId===key.stepId)
    await button(line,'查看原项').click()
  }else{
    // 待核实的是队列回合。待批许可已失效，只能从原任务查看历史。
    assert.equal(target.page,'queue')
    const selected=button(page.getByRole('navigation',{name:'工作空间',exact:true}),'导出服务')
    assert.equal(await selected.getAttribute('data-scope-id'),key.scopeId)
    await selected.click()
  }
  const step=page.locator('[data-task-id="'+key.taskId+'"] [data-work-id="'+key.stepId+'"]')
  await button(step,'查看操作').waitFor()
  const p=panel(page)
  await p.open('command',claimed?'unknown':'expired')
  const now=await read(page,key)
  // 旧窗口决定不能在新窗口中生效，已领取的未知命令只能重查证据，不能重复执行。
  assert.ok(now.approvalId===approval.approvalId&&now.stamp!==approval.stamp)
  assert.equal(await decide(page,key,approval),'REVISION_CONFLICT')
  if(claimed){
    await p.click('重新核对')
    await p.state('command','unknown')
    await p.dialog.getByText('如何核实这次操作').waitFor()
  }
  assert.equal(await p.dialog.getByRole('button',{name:/允许|撤销|批准|准备测试|重提/}).count(),0)
  assert.equal(await p.evidence.locator('.actionReceiptId').count(),0)
}

/** 首窗正常退出后只重开同一库一次。按原角色、预留和旧决定复核占用，返回限定状态。
 * 实传组可用 capture 在核实原审批状态后截取脱敏画面，随后再验一次账本和执行次数。 */
export async function recover(ui,{role,output,attempt,previous,capture}) {
  const app=await ui.reopen(),child=app.process()
  let watcher
  try{
    const current=await attach({...ui,app,child},ui.width)
    checkProjectFiles(current,output,true)
    watcher=watchMainWindow(current)
    const state=await inspect(current,role,true)
    // 先确认服务重开时已核实占用，再从用户可见界面回看，没有通过脚本补发任务或签发许可。
    await retained(current,attempt)
    await history(current.page,previous,role!=='cut1')
    if(capture)await capture(current)
    assert.equal(await inspect(current,role,true),state)
    await retained(current,attempt)
    watcher.check()
    assert.deepEqual(current.errors,[])
    if(role==='cut2')assert.equal(previous.exited,true)
    return {宽度:ui.width,中断时:previous.original,重开:state,观察:markers[role],写入:1,命令回执:0,
      ...role==='cut2'?{输入写完未关闭:true,失联后检查器已退出:true}:{},
      旧待办失效:true,旧决定被拒:true,原回合待核实:true,重开新增执行:0,取消退出保留原窗:true}
  }finally{
    watcher?.end()
    await finishFiles({app,profile:ui.profile})
    confirmTrialExit(child)
  }
}
