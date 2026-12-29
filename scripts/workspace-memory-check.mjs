import {memoryWidgets as ui} from './native-memory-check.mjs'
import {owner} from './native-materials-check.mjs'
import {button} from './native-project-check.mjs'
import {seedWorkspaceMemory} from './workspace-context-check.mjs'
import {workspaceSampleScope} from './workspace-sample.mjs'

const sessions=new Map()
const origin='虚构旧展区借阅时限为 10 分钟。'

/** 限制失败信息为固定短码。原题、记忆、原答、配置和物理路径只参与同进程核验。 */
function check(valid,code) {
  if(!valid)throw Error('MEMORY_'+code)
}

/** 离线练习没有真实首答。空库冷退后由独立夹具写入十条零尝试合成历史，同一根此后不能升级为真实调用。 */
export async function prepareWorkspaceMemory({root}) {
  check(!sessions.has(root),'BATCH')
  const scope=await seedWorkspaceMemory({root})
  sessions.set(root,{scope,state:'seeded'})
}

/** 根据实际题面重建唯一期望投影，第二题才有结构化记忆。比较编码字节数时不把它当作底层协议流量。 */
function sizes(fixture) {
  const rule='你是通用助手，直接回答用户的问题。禁止调用工具、读写文件、执行命令或访问外部服务。'
  return fixture.questions.map((text,i)=>{
    const question=i===1?JSON.stringify({question:text,memories:[{kind:'preference',body:fixture.body}]}):text
    return Buffer.byteLength(JSON.stringify({rule,question,excerpts:[]}))
  })
}

/** 同一只读快照核对每题的实际领取与决定。确认、取消、撤销各只能作用于本批第一题同一来源。 */
async function audit(session,decision) {
  const {app,scope,fixture,send,report}=session
  scope.verify()
  const result=await app.evaluate(({app},p)=>{
    if(app.getPath('userData')!==p.profile||app.getPath('sessionData')!==p.profile)return
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite'),db=new DatabaseSync(p.file,{readOnly:true})
    try {
      db.exec('BEGIN')
      const count=(sql,...args)=>db.prepare('SELECT count(*) n FROM '+sql).get(...args).n
      const n=p.send?p.calls:10
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445731||
        count('attempts')!==n||count('chat_history')!==n||count('native_personal_usage')!==p.calls)return
      for(const table of ['native_run_log','queue_calls','local_tasks','sources'])if(count(table))return
      // 合成记录只供界面中的提议来源。不存在任何伪造的发起、用量或真实模型回执。
      const base=`visible_history h JOIN attempts a ON h.attemptId=a.id JOIN chats c ON h.scope=c.scope AND h.chat=c.id`
      if(!p.send&&count(base+` WHERE c.title='主会话' AND a.calls=0 AND a.state='completed'
        AND h.profileRef='W20-LOCAL-HISTORY' AND h.text=?`,p.fixture.expected[0])!==10)return
      if(count('personal_memory')!==Math.min(2,p.decision))return
      const entries=db.prepare(`SELECT m.state,m.body,m.revision,m.attemptId,h.text FROM personal_memory m
        JOIN visible_history h ON m.attemptId=h.attemptId ORDER BY m.revision`).all()
      if(entries.some((e,i)=>e.revision!==i+1||e.attemptId!==entries[0].attemptId||e.text!==p.fixture.expected[0]||
        e.body!==(i?p.fixture.body:p.fixture.cancel)||e.state!==(i?(p.decision===3?'revoked':'confirmed'):'canceled')))return
      // 同时核验本机归属、题面、逐字答复和输入大小。供应商未报用量时只保留空值。
      const rows=db.prepare(`SELECT h.question,h.text,u.packet_bytes,u.tokens,u.first_ms,u.ended_ms FROM `+base+`
        JOIN native_personal_usage u ON h.attemptId=u.attempt_id WHERE c.title='主会话' AND h.profileRef='cli-Codex'
        AND h.engine='Codex' AND h.policyRevision='win-cli-1' AND a.state='completed' AND a.calls=1
        AND h.requiredSeq IS NULL AND h.selection='[]' AND h.sources='[]' ORDER BY h.cursor`).all()
      if(rows.length!==p.calls||rows.some((r,i)=>r.question!==p.fixture.questions[i]||r.text!==p.fixture.expected[i]||
        r.packet_bytes!==p.sizes[i]||r.first_ms===null||r.ended_ms===null))return
      return rows.map(r=>({结构化输入字节:r.packet_bytes,实报Token:r.tokens,领取至首段毫秒:r.first_ms,领取至终态毫秒:r.ended_ms}))
    } finally {db.close()}
  },{file:scope.file,profile:scope.profile,decision,fixture,send,calls:report.次数,sizes:sizes(fixture)})
  scope.verify()
  check(result,'WORKSPACE_LEDGER')
  return result
}

/** 仅允许已选择 Codex 的主会话资料页。在重开和首次进入时都核对相同的范围及新库身份。 */
async function enter(session) {
  const {page,scope}=session
  await owner(session,scope)
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  const open=button(page,'资料与历史'),back=button(page,'返回主会话')
  await open.or(back).waitFor()
  if(await open.isVisible())await open.click()
  await back.waitFor()
  check(!await page.locator('.agentDesk,.agentJob,.projectFiles,.review,.permissionBox,.attachments .chip').count(),'PERSONAL')
}

/** 准备第 index 题，不覆盖任何未知草稿。只有已知同题重复预览或离线第二题进入第三题才允许复用原稿。 */
async function preview(session,index,selected) {
  const {page,fixture,report,send}=session
  const field=ui.field(page),draft=await field.inputValue(),question=fixture.questions[index]
  if(draft!==question) {
    check(!draft||!send&&index===2&&draft===fixture.questions[1],'DRAFT')
    await field.fill(question)
  }
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  if(selected) {
    const modal=await ui.list(page,fixture)
    await button(modal,'选入本题核对').click()
    await modal.waitFor({state:'hidden'})
  } else await field.press('Enter')
  const panel=await ui.inspect(page,fixture,index,selected)
  report.核对时选入.push(Number(selected))
  return panel
}

/** 只有明确同意的全新库才可逐题确认。先核前题和待发送投影，再占用唯一序号，任何失败停止整批。 */
async function submit(session,index) {
  const {page,scope,fixture,report}=session
  check(session.send&&report.次数===index&&index>=0&&index<3,'ONCE')
  await owner(session,scope)
  await audit(session,[0,2,3][index])
  const panel=await ui.inspect(page,fixture,index,index===1)
  report.次数++
  await button(panel,'确认发送').click()
  await ui.answered(page,fixture,index)
  report.回合=await audit(session,[0,2,3][index])
  check(await page.locator('.history article').count()===report.次数,'ONCE')
}

/** 核对取消、确认、明确选中、撤销时旧核对作废和保稿。默认只用离线样本，真实整批明确授权后最多三题。 */
export async function checkWorkspaceMemory(page,app,{root,send=false,stage=()=>{},shot=async()=>{}}) {
  const saved=sessions.get(root),real=send===true
  check(real?!saved:saved?.state==='seeded','BATCH')
  const fixture=ui.sample(),report={次数:0,核对时选入:[],费用:null}
  if(!real)fixture.expected[0]=origin
  const session={state:'active',scope:saved?.scope??workspaceSampleScope(root),app,page,send:real,fixture,report}
  sessions.set(root,session)
  stage('记忆来源核对')
  await enter(session)
  await audit(session,0)
  check(!await ui.field(page).inputValue(),'DRAFT')
  if(real) {
    await preview(session,0,false)
    await submit(session,0)
  }
  // 先取消再另提一条。两份正文不同，防止同文重复受理或自动确认掩盖缺陷。
  stage('记忆提议取消与确认')
  await ui.propose(page,fixture,false,!real)
  await audit(session,1)
  await ui.list(page,fixture,true)
  await ui.propose(page,fixture,true,!real)
  await audit(session,2)
  const plain=await preview(session,1,false)
  await button(plain,'关闭核对').click()
  await plain.waitFor({state:'detached'})
  stage('本题显式选入记忆')
  const selected=await preview(session,1,true)
  await shot(1280,'记忆明确选入')
  if(real)await submit(session,1)
  else {
    await button(selected,'关闭核对').click()
    await selected.waitFor({state:'detached'})
  }
  // 在第三题已有待确认的发送核对时撤销。仅关闭弹窗不能证明原确认号已从页面移除。
  stage('撤销时原核对作废并保稿')
  const pending=await preview(session,2,true),modal=await ui.list(page,fixture)
  await button(modal,'撤销记忆').click()
  await button(modal,'确认撤销').click()
  await modal.getByText('暂无已确认的记忆',{exact:true}).waitFor()
  await audit(session,3)
  await button(modal,'关闭已确认记忆').click()
  await modal.waitFor({state:'hidden'})
  await pending.waitFor({state:'detached'})
  check(!await button(page,'确认发送').count()&&await ui.field(page).inputValue()===fixture.questions[2],'REVOKED')
  const final=await preview(session,2,false)
  await shot(1024,'记忆撤销后核对')
  if(real)await submit(session,2)
  else {
    await button(final,'关闭核对').click()
    await final.waitFor({state:'detached'})
  }
  Object.assign(report,{取消后清单为空:true,确认后未自动选中:true,撤销后旧核对撤下且保稿:true,已核实领取:report.次数})
  session.state='checked'
  return structuredClone(report)
}

/** 重开只读同一批记忆决定和原答，绝不重建旧核对号、再触发原生调用或替换客户历史。 */
export async function checkWorkspaceMemoryRestored(page,app,{root,stage=()=>{}}) {
  const saved=sessions.get(root)
  check(saved?.state==='checked','SESSION')
  stage('记忆撤销后冷启回查')
  const session={...saved,page,app}
  await enter(session)
  const actual=await audit(session,3)
  check(JSON.stringify(actual)===JSON.stringify(saved.report.回合??[]),'REPLAY')
  if(saved.send)for(let index=0;index<3;index++)await ui.answered(page,saved.fixture,index)
  else check(await ui.field(page).inputValue()===saved.fixture.questions[2],'REOPEN')
  await ui.list(page,saved.fixture,true)
  sessions.delete(root)
  return {...saved.report,冷启一致:true}
}

/** 独立新对话先核查收件方和空白状态，再用同一问题核实显式选择。只点击关闭核对，绝不发送。 */
async function freshChat(session,index,selected=false){
  const {page,fixture}=session
  const title='新对话 '+index
  await button(page,'新建空白对话').filter({visible:true}).click()
  await page.locator('main h2').filter({hasText:title}).waitFor()
  check(!await ui.field(page).inputValue()&&!await page.locator('.history article,.attachments .chip').count(),'FRESH')
  // 取消与撤销只应消除可选资格。同一任职即使有已确认偏好，默认新题也不自动带入。
  if(index===1||index===4)await ui.list(page,fixture,true)
  const panel=await preview(session,index<3?1:2,selected)
  await button(panel,'关闭核对').click()
  await panel.waitFor({state:'detached'})
}

/** 合成记录只供第一次提议。按取消、确认、手动选用、撤销各开一条新对话，实际安装件只看发送前投影。 */
export async function checkNewMemoryChats(w,chooseEngine){
  await w.run(async()=>{})
  await prepareWorkspaceMemory({root:w.root})
  const scope=sessions.get(w.root).scope,fixture=ui.sample()
  fixture.expected[0]=origin
  const report={次数:0,核对时选入:[]}
  await w.run(async work=>{
    const {app,page,stage}=work
    check(work.report.允许真实发送===false,'PREVIEW_ONLY')
    await chooseEngine(work)
    const session={page,app,scope,fixture,send:false,report}
    await enter(session)
    stage('取消后另开空白对话')
    await page.locator('.history article').nth(9).waitFor()
    await ui.propose(page,fixture,false,true)
    await freshChat(session,1)
    await audit(session,1)
    // 从原对话重新提议，不从新建窗口伪造来源。确认后两条新题分别选择默认和显式选中。
    stage('从原答确认后新开默认与明确选入两题')
    await button(page,'主会话').click()
    await enter(session)
    await page.locator('.history article').nth(9).waitFor()
    await ui.propose(page,fixture,true,true)
    await freshChat(session,2)
    await freshChat(session,3,true)
    await audit(session,2)
    stage('撤销后再开空白对话')
    const modal=await ui.list(page,fixture)
    await button(modal,'撤销记忆').click()
    await button(modal,'确认撤销').click()
    await modal.getByText('暂无已确认的记忆',{exact:true}).waitFor()
    await button(modal,'关闭已确认记忆').click()
    await freshChat(session,4)
    await audit(session,3)
    work.report.独立对话=report
  })
  await w.run(async({app,page,stage})=>{
    stage('重开四条草稿和决定记录')
    for(const index of [1,2,3,4]){
      await button(page,'新对话 '+index).click()
      await page.locator('main h2').filter({hasText:'新对话 '+index}).waitFor()
      check(await ui.field(page).inputValue()===fixture.questions[index<3?1:2],'DRAFT_REOPEN')
      await ui.list(page,fixture,true)
    }
    await audit({page,app,scope,fixture,send:false,report},3)
    Object.assign(report,{合成来源记录:10,新对话:4,撤销后无可选记忆:true,重开逐题保稿:true})
  })
  sessions.delete(w.root)
}
