import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {attach,locate,panel} from './auth-window.mjs'
import {after,calls,prior,witness} from './auth-proof.mjs'
import {sameLocation} from './home-check.mjs'

/** 只在复核独立演练包开启受控桥。预览无计数或故障探针，打开时停在第一份待批申请。 */
export async function launchReview(width,{preview=false,observe=[]}={}) {
  const data=await fixture({delivery:true,plugins:preview?[]:[witness(),...observe]})
  const ui=await attach(data,width)
  assert.equal(await ui.page.evaluate(()=>typeof window.reviewDelivery),'function')
  return ui
}

/** 按工作总览定位实际的原任务。复核只取分工号，不把开发步骤的操作核对号当作交付凭据。 */
export async function chooseExport(ui) {
  const {key,ref}=await locate(ui)
  const {taskId,scopeId,version}=key
  const target={taskId,scopeId,version}
  assert.equal(readFileSync(ui.paths.template,'utf8'),prior)
  assert.equal(ui.app.windows().length,1)
  return {target,ref}
}

/** 在原项目逐次批准模板修改和固定命令，独立计数器同时证明批复前没有执行、批复后各发生一次。 */
export async function allowExport(ui,ref) {
  const p=panel(ui.page)
  await p.open()
  assert.deepEqual(calls(ui),{写入:0,命令启动:0,命令正常退出:0})
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  await p.click('准备测试命令')
  await p.state('command','pending')
  assert.deepEqual(calls(ui),{写入:1,命令启动:0,命令正常退出:0})
  // 测试独立许可。用真实输出与实际执行次数印证，不从按钮状态计算通过。
  await p.click('仅允许本次')
  await p.state('command','succeeded')
  await p.evidence.getByText('字段顺序正确',{exact:true}).waitFor()
  await p.click('返回任务')
  assert.deepEqual(calls(ui),{写入:1,命令启动:1,命令正常退出:1})
  await sameLocation(ui.page,ref,'expired')
}

/** 只读当前窗口限用的本批新库，返回经固定查询核实的数量、时序和相等关系。从不写出路径、任职号和正文。 */
export async function ledger({app,profile,database}) {
  return app.evaluate(({app},{profile,database})=>{
    const {join}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    if (app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite')||
      !lstatSync(database).isFile()||lstatSync(database).nlink!==1) throw Error('复核试验库不符')
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      if (db.prepare('PRAGMA application_id').get()?.application_id!==0x42445233||
          db.prepare('PRAGMA user_version').get()?.user_version!==1) throw Error('库标识不符')
      const states={testing:'未测试',ready:'待复核',reviewed:'已复核',stale:'旧依据失效',
        submitted:'待验收',returned:'已退回',accepted:'已验收'}
      /** 由首版记录反查原始两次许可与执行。保留时间和关联结果，避免用交接清单里的测试标签自证执行。 */
      function approval(v,task) {
        if (!v.approval) return null
        const data=db.prepare(`SELECT a.attemptId,a.decidedAt,a.consumedAt,r.originalReceipt,r.result
          FROM auth_results r JOIN auth_actions a ON r.action=a.id JOIN auth_decisions d ON d.action=a.id
          WHERE a.scope=? AND a.taskId=? AND a.version=? AND a.step=? AND a.state='succeeded'
          AND d.choice='allow' AND d.at=a.decidedAt AND json_extract(a.spec,'$.kind')=? AND r.id=?`)
        const key=[task.scope,task.taskId,task.planVersion,task.developer]
        const write=data.get(...key,'write',v.approval.write),command=data.get(...key,'command',v.approval.command)
        if (!write?.consumedAt||!command?.consumedAt||write.attemptId!==command.attemptId) throw Error('原步骤执行凭据不全')
        // 原写入后态、检查程序输入和首版引用必须三方吻合。只保留固定程序观察，不记录程序路径或参数。
        const effect=JSON.parse(write.result),check=JSON.parse(command.result)
        if (command.originalReceipt!==v.approval.write||v.test?.attemptId!==v.approval.command||
          effect.version!==check.version||check.before!==effect.after||check.exitCode!==0||
          check.output!=='字段顺序正确'||check.finishedAt!==v.test.finishedAt) throw Error('回执与本次交付不符')
        return {批准写入:write.decidedAt,写入完成:effect.finishedAt,批准测试:command.decidedAt,退出码:check.exitCode,
          输出:check.output,原写入回执及后态一致:true}
      }
      /** 同一交付版重取时以取证短号区分。只归档本机实际执行过的检查和独立回执，空记录不填默认通过。 */
      function edition(v,task,reviewers) {
        const {test,session,snapshot}=v
        return {版:v.version,阶段:states[v.stage],取证:v.createdAt,取证短号:v.id.slice(0,8),依据:v.stamp.slice(0,10),
          原操作:approval(v,task),测试开始:test?.startedAt??null,测试:test?.finishedAt??null,
          尝试绑定:test?!!v.testStamp&&v.testStamp===v.stamp:null,测试项:test?.checks.length??0,
          测试来源:test?(test.source==='approved'?'工作台固定命令':'本机内存用例'):null,
          测试观察:test?.checks.map(item=>({通过:item.passed,观察:item.observed}))??[],
          // 复核回执必须属于一个已结束的独立尝试。与稍后的提交和用户决定分别计时。
          复核:session?.at??null,复核尝试一致:session?reviewers.some(a=>a.id===v.attemptId&&a.state==='done'):null,
          复核回执:session?{短号:session.receiptId.slice(0,8),输入:session.inputStamp.slice(0,10),
            结论:session.conclusion,未验证:session.unverified}:null,
          意见核对:Object.keys(v.resolved).sort(),提交:v.submittedAt??null,决定:v.decidedAt??null,
          仓库:snapshot?.repos.map(repo=>({检出:repo.name,基线:repo.head.slice(0,10),
            文件:repo.files.map(file=>({相对名称:file.path,版本:file.version.slice(0,10)}))}))??[]}
      }
      // 每项尝试与队列实际占用一致。当前复核线程和每个测试尝试必须独立，不输出完整编号。
      const tasks=db.prepare('SELECT * FROM review_tasks').all()
      const info={}
      for (const task of tasks) {
        const {scope,taskId,planVersion}=task,key=[scope,taskId,planVersion]
        const rows=db.prepare(`SELECT * FROM review_versions WHERE scope=? AND taskId=? AND planVersion=? ORDER BY seq`).all(...key)
        const versions=rows.map(row=>JSON.parse(row.record))
        const attempts=db.prepare(`SELECT a.id,a.threadId,a.turnId,a.startedAt,a.endedAt,a.state,q.step,c.state settlement
          FROM queue_attempts a JOIN queue_items q ON a.itemId=q.id JOIN queue_calls c ON c.attemptId=a.id
          WHERE q.scope=? AND q.taskId=? ORDER BY a.rowid`).all(scope,taskId)
        const events=db.prepare(`SELECT e.op,e.item,e.at FROM review_events e JOIN review_versions v ON v.id=e.edition
          WHERE v.scope=? AND v.taskId=? AND v.planVersion=? ORDER BY e.rowid`).all(...key)
        // 检查分工与交付责任，任何一版换成相似任务或不同交付人都不能只按标题归并。
        const leaders=db.prepare('SELECT DISTINCT deliveryId FROM lead_tasks WHERE scope=? AND taskId=?').all(scope,taskId)
        const bound=JSON.parse(task.binding)
        const reviewers=attempts.filter(item=>item.step===task.reviewer)
        const actions={prepare:'准备',test:'测试',handoff:'独立复核',resolve:'核对',submit:'提交',return:'退回',
          rebase:'重新取证',accept:'验收'}
        info[task.kind==='login'?'登录':'导出']={
          分工版:planVersion,负责人不变:leaders.length===1&&leaders[0].deliveryId===bound.developerPost,
          独立任职:bound.developerPost!==bound.reviewerPost,尝试总数:attempts.length,复核次数:reviewers.length,
          线程独立:new Set(attempts.map(item=>item.threadId)).size===attempts.length,
          回合独立:new Set(attempts.map(item=>item.turnId)).size===attempts.length,
          未结束:attempts.filter(item=>!item.endedAt||item.settlement!=='ended').length,
          版本:versions.map(v=>edition(v,task,reviewers)),
          决定:events.map(e=>({动作:actions[e.op]+(e.item??''),时间:e.at}))
        }
      }
      return info
    } finally {db.close()}
  },{profile,database})
}

/** 验证交付过程没有另行启动外部程序或写回其他行。只汇总本批计数和相等关系，不保存虚构原文。 */
export async function proof(ui) {
  const before=calls(ui)
  assert.deepEqual(before,{写入:1,命令启动:1,命令正常退出:1})
  assert.equal(readFileSync(ui.paths.template,'utf8'),after)
  assert.equal(readFileSync(ui.paths.agreement,'utf8'),'姓名,房间,电话\n')
  const facts=await ledger(ui)
  assert.deepEqual(facts.导出.版本.map(item=>!!item.原操作),[true,false])
  for (const row of Object.values(facts)) {
    assert.ok(row.负责人不变&&row.独立任职&&row.线程独立&&row.回合独立)
    assert.ok(row.版本.every(item=>item.尝试绑定!==false&&item.复核尝试一致!==false))
  }
  assert.deepEqual(ui.errors,[])
  return {...before,用户备注保留:true,服务约定未变:true,...facts}
}

/** 只有三档均完成才核对报告。trial 持有本轮临时截图，重开不得从历史目录补取其他版本。 */
export function record(trial,samples) {
  assert.deepEqual(samples.map(item=>item.宽度),[1440,1280,1024])
  return trial.finish({记录时间:new Date().toISOString(),样本:samples},samples)
}
