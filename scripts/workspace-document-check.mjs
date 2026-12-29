import {createHash} from 'node:crypto'
import {documentCheck} from './native-document-check.mjs'
import {button} from './native-project-check.mjs'
import {workspaceSampleScope} from './workspace-sample.mjs'

// 本进程保留同一批原件和三份正文，仅用于重开时逐字比对。不在临时目录旁写第二份题目、答案或应用配置。
const restored=new Map()
const digest=text=>createHash('sha256').update(text,'utf8').digest('hex')

/** 报告只能包含固定短码。具体工作区路径、任务标识、回答和可能计费的配置不会经异常文本泄漏。 */
function requireFact(ok,code) {
  if(!ok)throw Error('DOC_'+code)
}

/** 绑定本次独立目录与唯一实际工作库。不得通过环境搜索定位旧个人库，也不按同名文件推断仍为同一工作区。 */
function workspaceScope(root,send) {
  const {profile,file,verify}=workspaceSampleScope(root)
  /** 只允许主控明确选过默认 Codex 的普通正式工作台。重开回查不切换模型、不点击设置或动用专用试验入口。 */
  async function owner({app,page}) {
    verify()
    requireFact(app.windows().length===1&&app.windows()[0]===page&&await app.evaluate(({app},profile)=>
      app.getPath('userData')===profile&&app.getPath('sessionData')===profile,profile),'PROFILE')
    const suitable=await page.evaluate(async()=>{
      const api=window.bandi,tools=await api.tools?.('list')
      return !api.nativeWindowControls&&!api.codex&&!api.projectRun&&!!api.nativeDelivery&&!!api.nativeRun&&
        tools?.choice==='Codex'&&!!tools.versions.Codex&&(!tools.roles.docs?.engine||tools.roles.docs.engine==='Codex')
    })
    requireFact(suitable,'CLIENT')
  }
  /** 主控可使用系统 Node 20，SQLite 只在 Electron 主进程以只读方式访问，结果仅为本轮断言是否匹配。 */
  async function counts(session,expected) {
    verify()
    const ok=await session.app.evaluate(({app},{profile,file,expected})=>{
      if(app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)return false
      const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
      const db=new DatabaseSync(file,{readOnly:true})
      try {
        db.exec('BEGIN')
        if(db.prepare('PRAGMA application_id').get().application_id!==0x42445731)return false
        const {attempts,selected,version=0,returned=false,extra=false,decided=0,accepted=false,exports=0}=expected
        const tasks=Number(version>0),runs=tasks+Number(version===3)
        const values={attempts,chat_history:attempts,local_tasks:tasks,task_plans:tasks,task_steps:tasks,task_runs:runs,
          task_increases:Number(extra),documents:version,document_sources:version*2,feedback_returns:Number(returned),
          feedback_items:returned?2:0,feedback_decisions:decided,document_acceptances:Number(accepted),document_exports:exports,
          native_run_log:0,queue_calls:0,personal_memory:0,native_personal_usage:attempts,native_document_usage:runs}
        // 同一窗口启动后不得混入其他任务或模型回合。按实际记录核对，不把草案、核实原件或用户点击算作领取。
        const count=(sql,...args)=>db.prepare('SELECT COUNT(*) n FROM '+sql).get(...args).n
        for(const [table,value] of Object.entries(values))if(count(table)!==value)return false
        if(selected!==undefined&&count('sources')!==selected)return false
        if(!attempts)return !selected||count(`sources s JOIN chats c ON s.scope=c.scope AND s.chat=c.id
          WHERE c.title='主会话' AND c.body=? AND s.location='第 2 段'`,expected.question)===selected
        // 来源系本次实际 Codex 完成的个人问答，并且仅有两条引用。原文用绑定的摘要比对，只返回是否相等。
        if(count(`attempts a JOIN visible_history h ON h.attemptId=a.id JOIN chats c ON c.id=h.chat AND c.scope=h.scope
          WHERE c.title='主会话' AND a.calls=1 AND a.state='completed' AND h.engine='Codex' AND h.profileRef='cli-Codex'
          AND h.policyRevision='win-cli-1' AND json_array_length(h.sources)=2 AND h.question=?`,expected.question)!==1)return false
        if(count(`local_tasks t JOIN visible_history h ON h.attemptId=t.sourceAttempt AND h.scope=t.scope AND h.chat=t.chat
          WHERE json_extract(t.target,'$.purpose')='task-document' AND json_extract(t.target,'$.native')=1
          AND json_extract(t.target,'$.profileRef')='cli-Codex' AND json_extract(t.target,'$.engine')='Codex'
          AND t.allowance=?`,1+Number(extra))!==tasks)return false
        if(count("task_runs WHERE state='submitted'")!==runs||
          count('task_increases WHERE extra=1 AND documentVersion=2')!==Number(extra))return false
        if(count(`document_sources s JOIN documents d USING(deliveryId,version) JOIN local_tasks t ON t.id=d.taskId
          JOIN visible_history h ON h.attemptId=t.sourceAttempt JOIN json_each(h.sources) j ON j.key=s.number-1
          WHERE json_extract(j.value,'$.id')=s.sourceId AND json_extract(j.value,'$.version')=s.sourceVersion
          AND json_extract(j.value,'$.location')=s.location AND json_extract(j.value,'$.name')=s.name`)!==version*2)return false
        // 引擎首版、人工修订和重做各自的父版与正文摘要须匹配。人工版不能带走一次额外的领取。
        for(let v=1;v<=version;v++)if(count(`documents WHERE version=? AND parentVersion IS ? AND
          (author='user')=? AND digest=?`,v,v===1?null:v-1,Number(v===2),expected.digests[v-1])!==1)return false
        if(accepted&&count('document_acceptances WHERE version=3 AND digest=?',expected.digests[2])!==1)return false
        const rows=db.prepare(`SELECT e.state,e.action,e.name,e.beforeDigest,e.beforeSize,e.afterDigest,e.afterSize
          FROM document_exports e JOIN document_acceptances a USING(reviewId)
          WHERE a.version=3 AND a.digest=? AND e.finished IS NOT NULL ORDER BY e.rowid`).all(expected.digests[2]??'')
        // 取消和原件变化只能留下独立失败记录，不可给其他版本登记写后摘要或复用另一个导出位置。
        const valid=rows.length===exports&&rows.every((row,i)=>{
          const before=expected.targets[i],after=expected.targets[3]
          return row.name==='文档-v3.md'&&row.state===['cancelled','changed','succeeded'][i]&&
            row.action===(i?'task.exportConfirm':'task.exportCancel')&&row.beforeDigest===before.digest&&
            row.beforeSize===before.size&&row.afterDigest===(i===2?after.digest:null)&&row.afterSize===(i===2?after.size:null)
        })
        if(!valid)return false
        // 不按版本号猜调用次数。人工版沿用证据号但无模型消耗，真实生成与重做按各自新领取的尝试分别取数。
        const usage=db.prepare(`SELECT 0 edition,u.* FROM native_personal_usage u JOIN visible_history h ON h.attemptId=u.attempt_id
          WHERE h.question=? UNION ALL SELECT d.version edition,u.* FROM native_document_usage u
          JOIN documents d ON d.attemptId=u.attempt_id AND d.author<>'user' ORDER BY edition`).all(expected.question)
        if(usage.length!==1+runs||usage.some((r,i)=>r.edition!==[0,1,3][i]))return false
        return usage.map(r=>({结构化输入字节:r.packet_bytes,实报Token:r.tokens,领取至投递毫秒:r.submitted_ms,
          领取至启动毫秒:r.started_ms,领取至首段毫秒:r.first_ms,首段来自终稿:!!r.first_from_final,领取至终态毫秒:r.ended_ms}))
      } finally {db.close()}
    },{profile,file,expected})
    verify()
    requireFact(ok,'WORKSPACE_LEDGER')
    return ok
  }
  /** 选段前后与发送后的最小核账。未同意真实调用时，即使意外多出一笔未完成记录也停止本批。 */
  async function count(attempts,session) {
    await counts(session,{attempts,selected:attempts?0:session.sample?2:0,question:session.sample?.question,
      digests:[],targets:[]})
  }
  /** 只从已选的主会话进入资料与历史。带草稿的冷启动可能已自动恢复资料视图，不重复切换。 */
  async function enter(session,cold) {
    await owner(session)
    const {page}=session
    const open=button(page,'资料与历史'),back=button(page,'返回主会话')
    await open.or(back).waitFor()
    await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
    if(!cold)await count(0,session)
    if(await open.isVisible())await open.click()
    await back.waitFor()
    requireFact(!await page.locator('.agentDesk,.agentJob,.review,.permissionBox').count(),'PERSONAL')
  }
  /** 对照当前页重建的正文与固定导出场景。任何未知调用费用都保留为未知，不按单次界面点击估算费用。 */
  async function ledger(session,facts) {
    const {sample,bodies,report,state}=session
    const targets=[...sample.targets,bodies[2]??''].map(body=>({digest:body?digest(body):null,size:Buffer.byteLength(body)}))
    const usage=await counts(session,{...facts,attempts:1,question:sample.question,digests:bodies.map(digest),targets})
    const actual=1+Number(facts.version>0)+Number(facts.version===3)
    requireFact(report.次数===actual&&actual<=3,'ATTEMPTS')
    state.已核实领取=actual
    for(const [index,metrics] of usage.entries()) {
      const row=state.操作记录[index]
      if(row.已核实领取)requireFact(Object.entries(metrics).every(([key,value])=>row[key]===value),'USAGE')
      Object.assign(row,metrics,{已核实领取:true})
    }
    sample.guard()
  }
  return {workspace:true,send,profile,verify,owner,count,enter,ledger}
}

/** 首次只在新建的隔离工作区核对本批材料。send 必须显式为真才能做一题、首版和退回后的重交，最多三次。 */
export async function checkWorkspaceDocument(page,app,{root,send=false,stage=()=>{},shot=async()=>{},offlineQuick=false,report:run}) {
  requireFact(!restored.has(root),'SESSION')
  // 快捷路线的首版只在协议替身补验。真实成文与退回的范围已经固定，切换路径不能多发一次。
  if(offlineQuick)requireFact(run?.允许真实发送===false&&!run.原件&&run.客户端?.Codex==='1.0.0','QUICK_MODE')
  const workspace=workspaceScope(root,send===true)
  stage('文档选材与问答核对')
  const report={次数:0}
  const capture=async(width,label)=>{stage(label);await shot(width,label)}
  // 发生选框或投递故障时不能只留下“选材”。只记录固定阶段、计数和行号，避免误以为可以再发一次。
  let reopen
  try {reopen=await documentCheck({app,page,root,report,shot:capture,full:!offlineQuick,workspace})}
  catch(error) {
    const {阶段,故障,行号,已核实领取}=report.文档
    stage([阶段,故障,行号,'已申请 '+report.次数,'已领取 '+已核实领取].join(' · '))
    throw error
  }
  restored.set(root,{report,reopen})
  return structuredClone(report)
}

/** 同一主控重开后只重新读取原稿、原件及交付版本。不能用另一批目录、过期许可或隐藏的第二次调用补齐原回执。 */
export async function checkWorkspaceDocumentRestored(page,app,{root,stage=()=>{},shot=async()=>{}}) {
  const saved=restored.get(root)
  requireFact(saved,'SESSION')
  stage('文档冷启回查')
  await saved.reopen({page,app,shot})
  restored.delete(root)
  return structuredClone(saved.report)
}
