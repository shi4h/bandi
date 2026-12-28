import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AuthService} from '../desktop/authService'
import {reserveProject} from '../desktop/projectCodex'
import {directory} from '../desktop/projectIndex'
import {meterView} from '../desktop/queueMeter'
import {items} from '../desktop/queueRecords'
import {isolateProject} from '../desktop/queueState'
import {Records} from '../desktop/records'
import {binding,initializeReview} from '../desktop/reviewRecords'
import {windowFor} from './authFixture'
import {prior} from './authHarness'
import {selection,selectionQuestion} from './projectSelection'
import {seedDelivery} from './reviewFixture'

const questionId='W17-Q-0123456789abcdef'

/** 建立本例全新双仓形状的隔离目录与交付库。只操作虚构文件，不调用真实引擎、Git 或本机命令。 */
function fixture(t:TestContext,controlled=true) {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-selection-'))
  const home=join(root,'虚构双仓'),identity=directory(root).identity
  const {db}=new Records(root,{initialize:initializeReview,delivery:true})
  t.after(()=>{
    if (db.isOpen) db.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===identity)
    rmSync(root,{recursive:true,maxRetries:3})
  })
  // 第三个目录明确排除；服务端字段与用户已有备注均不得进入单条提问。
  mkdirSync(home)
  for (const name of ['前端','服务','小程序']) mkdirSync(join(home,name))
  writeFileSync(join(home,'前端','导出模板.csv'),prior,{flag:'wx'})
  writeFileSync(join(home,'服务','字段约定.csv'),'姓名,房间,电话\n',{flag:'wx'})
  if (controlled) isolateProject(db,'delivery')
  return {db,home}
}

/** 仅生成本例的合成结构，不能作为真实引擎或外部传输证据。每项反例都从独立对象注入一个错误。 */
function reply() {
  const links={thread:'1'.repeat(64),turn:'2'.repeat(64),installation:'3'.repeat(64)}
  return {case:questionId,links,answer:{case:questionId,goal:'核对导出列顺序'}}
}

/** 从独立查询核对任务和调度确实仍为空，而非仅凭返回的问答计数判断。 */
function empty(db:Records['db']) {
  assert.equal(db.prepare('SELECT count(*) AS n FROM lead_tasks').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM plan_drafts').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_calls').get()?.n,0)
  assert.deepEqual(items(db),[])
}

test('T03 单题不建任务，明确选择原定稿后只覆盖本次独立复核，原开发仍可按同一任务领取',t=>{
  const {db,home}=fixture(t),ask=selection(db,home,questionId)
  assert.throws(()=>ask.accept(reply()))
  assert.equal(ask.question,selectionQuestion)
  assert.equal(ask.question,'请只给一条建议，核对导出列顺序。')
  assert.throws(()=>ask.choose())
  empty(db)
  // 用户尚未选中建议时，不能产生草案、工作或审批。回执对象的后续改写不能篡改已核实定稿。
  const raw=reply()
  assert.deepEqual(ask.accept(raw),{asked:true,tasks:0,drafts:0,queued:0,attempts:0})
  empty(db)
  raw.answer.goal='未选中的另一条虚构消息'
  assert.throws(()=>ask.accept(reply()))
  const {key,proof}=ask.choose()
  assert.deepEqual(proof,{selected:1,tasks:1,queued:2,attempts:0,unselectedExcluded:true,override:true,defaults:true,nextDefault:true})
  assert.throws(()=>ask.choose())
  assert.throws(()=>selection(db,home,questionId))
  // 查询真实分工和排队行，不信任证明标志。下一份分工仅预览，不应留下额外待确认事项。
  const view=windowFor(db,key.scopeId)({op:'sync',scopeId:key.scopeId,revision:1}).view!
  assert.deepEqual(view.posts.map(post=>post.engine),['Codex','Codex'])
  assert.equal(view.posts.find(post=>post.name==='小林')?.draft,selectionQuestion)
  assert.match(view.posts.find(post=>post.name==='阿宁')!.draft,/仅供阿宁/)
  const team=items(db)
  assert.deepEqual(team.map(item=>item.source.engine),['Codex','Antigravity'])
  assert.deepEqual(team.map(item=>item.taskId),[key.taskId,key.taskId])
  assert.equal(team[0].step,key.stepId)
  const original=db.prepare('SELECT review FROM plan_versions WHERE taskId=? AND version=1').get(key.taskId)!
  const {snapshot}=JSON.parse(String(original.review))
  assert.equal(snapshot.form.goal,'核对导出列顺序')
  assert.deepEqual(snapshot.form.proposer,{role:'member',postId:team[0].source.postId,leadRevision:0})
  assert.doesNotMatch(JSON.stringify([snapshot,team]),/未选中的|请只给|仅供阿宁|用户备注,保持|小程序|W17-Q-/)
  assert.equal(db.prepare("SELECT count(*) AS n FROM plan_drafts WHERE status='open'").get()?.n,0)
  // 只预留原开发，绝不伪造启动或拿问答替代提议回合。失联后保留待核实状态。
  const meter=()=>meterView(db,key.scopeId,key.taskId)
  assert.deepEqual([meter().limit,meter().used,meter().held],[3,0,0])
  const auth=new AuthService({db,home,owner:()=>key.scopeId,notify:()=>{}})
  const run=reserveProject({db,home,auth,key,caseId:'W17-0123456789abcdef'})
  assert.equal(binding(db,key).origin,'project')
  assert.equal(meter().held,1)
  run.lost()
  auth.close()
})

test('问答只允许专用空库和当前题号，原交付夹具仍能单独创建固定分工',t=>{
  const {db,home}=fixture(t,false)
  assert.throws(()=>selection(db,home,questionId))
  isolateProject(db,'delivery')
  assert.throws(()=>selection(db,home,'W17-0123456789abcdef'))
  empty(db)
  const key=seedDelivery(db,home)
  assert.equal(items(db)[0].taskId,key.taskId)
  assert.throws(()=>selection(db,home,questionId))
})

test('答复错投、关联复用或正文不精确时作废本题，不能随后补交另一份答复',t=>{
  const original=reply(),wrong='W17-Q-fedcba9876543210'
  const invalid=[{...original,case:wrong},{...original,answer:{...original.answer,case:wrong}},
    {...original,links:{...original.links,thread:original.links.turn}},
    {...original,answer:{...original.answer,goal:'核对导出列顺序。'}},
    {...original,answer:{...original.answer,approved:true}},{...original,history:'另一份原始会话'}]
  // 每项错误单独使用新库，防止上一项已触发的一次性限制掩盖漏校验。
  for (const raw of invalid) {
    const {db,home}=fixture(t),ask=selection(db,home,questionId)
    assert.equal(ask.question,selectionQuestion)
    assert.throws(()=>ask.accept(raw))
    assert.throws(()=>ask.accept(reply()))
    assert.throws(()=>ask.choose())
    empty(db)
  }
})

for (const change of ['提问后改稿','选中前换引擎','选中前撤任']) {
  test('原任职变化不得沿用问答定稿 · '+change,t=>{
    const {db,home}=fixture(t),ask=selection(db,home,questionId)
    assert.equal(ask.question,selectionQuestion)
    if (change!=='提问后改稿') ask.accept(reply())
    const scopeId=String(db.prepare("SELECT id FROM org_scopes WHERE kind='project'").get()!.id)
    const send=windowFor(db,scopeId)
    const view=send({op:'sync',scopeId,revision:1}).view!,revision=view.scope.revision
    const author=view.posts.find(item=>item.name==='小林')!,reviewer=view.posts.find(item=>item.name==='阿宁')!
    // 通过另一个服务窗口执行真实草稿、配置和撤任决定，不能只在夹具内替换对象模拟权限变化。
    if (change==='提问后改稿') send({op:'draft',scopeId,revision,postId:author.id,body:'另一份虚构问题',override:''})
    else if (change==='选中前换引擎') send({op:'configure',scopeId,revision,postId:author.id,
      engine:'Antigravity',skills:author.skills,resources:author.resources})
    else {
      const target={postId:reviewer.id}
      const {reviewId}=send({op:'impact',scopeId,revision,target})
      send({op:'remove',scopeId,revision,target,reviewId:reviewId!})
    }
    if (change==='提问后改稿') assert.throws(()=>ask.accept(reply()))
    assert.throws(()=>ask.choose())
    empty(db)
  })
}
