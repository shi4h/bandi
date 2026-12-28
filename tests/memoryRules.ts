import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {beginHistory,finishHistory} from '../desktop/history'
import {proposeMemory} from '../desktop/memory'
import {reviewMemoryRules,type RuleContext,type RuleCandidate} from '../desktop/memoryRules'
import {Records} from '../desktop/records'

// 同一公共 Bot、同名规则，按稳定编号区分项目和任职。所有资料及决定均由本地虚构。
const owner={scopeId:'项目甲',botId:'research',permission:1}
const plan={taskId:'登录任务',planId:'模拟验证码方案',revision:2}
const spec={id:'需求记录',revision:3},note={id:'会议记录',revision:1}
const base={...owner,ruleId:'验证码有效期',revision:1,source:spec}
const ten={...base,id:'项目默认',kind:'projectKnowledge' as const,body:'10 分钟'}
const five={...base,id:'本次例外',kind:'temporary' as const,plan,source:note,body:'5 分钟'}

/** 明列当前可见来源和各候选的人工决定，候选本身没有可宣称已生效的字段。 */
function view():RuleContext {
  return {...owner,scope:'project',confirmedPlan:{...plan},sources:[{...spec},{...note}],decisions:[
    {id:ten.id,revision:1,state:'confirmed'},{id:five.id,revision:1,state:'confirmed'},
    {id:'另一候选',revision:2,state:'proposed'}
  ]}
}

test('MEM-01 项目默认 10 分钟与本版 5 分钟并列，切换任务、方案或版本后只剩项目默认',()=>{
  const target=view(),items=[ten,five]
  const before=structuredClone({target,items})
  const {groups}=reviewMemoryRules(target,items)
  assert.equal(groups.length,1)
  assert.equal(groups[0].conflict,true)
  // 两项各有来源，方案信息只能附在临时要求上。输出不含执行选择。
  assert.deepEqual(groups[0].alternatives,[
    {kind:ten.kind,body:ten.body,origins:[{...target.decisions[0],source:spec}]},
    {kind:five.kind,body:five.body,plan,origins:[{...target.decisions[1],source:note}]}
  ])
  // 修改显示用结果也不能影响原事实。缺少已确认方案时不能使用最近的任务版本顶替。
  groups[0].alternatives[1].plan!.revision++
  assert.deepEqual({target,items},before)
  for (const confirmedPlan of [undefined,{...plan,taskId:'新任务'},{...plan,planId:'另一方案'},{...plan,revision:3}]) {
    const [group]=reviewMemoryRules({...target,confirmedPlan},[five,ten]).groups
    assert.deepEqual(group.alternatives,[groups[0].alternatives[0]])
    assert.equal(group.conflict,false)
  }
})

test('T11 任务例外不带入下一任务，回原任务后撤销例外再重放也只显示项目规则',()=>{
  const target=view(),rule={...ten,kind:'projectRule' as const}
  const defaults=reviewMemoryRules(target,[rule])
  assert.deepEqual(defaults.groups[0].alternatives.map(item=>item.body),['10 分钟'])
  const items=[five,rule]
  const original=reviewMemoryRules(target,items)
  assert.ok(original.groups[0].conflict)
  assert.deepEqual(original.groups[0].alternatives.map(item=>item.body),['5 分钟','10 分钟'])
  // 在两个任务间切换只改变可见性。撤销本人决定后再收到原候选，也不能恢复本次例外。
  const next={...target,confirmedPlan:{...plan,taskId:'另一登录任务'}}
  assert.deepEqual(reviewMemoryRules(next,items).groups,defaults.groups)
  assert.deepEqual(reviewMemoryRules(target,items),original)
  target.decisions[1].state='revoked'
  assert.deepEqual(reviewMemoryRules(target,[...items,five]),defaults)
  assert.deepEqual(reviewMemoryRules(next,items).groups,defaults.groups)
})

test('MEM-01 同文不同类别独立列示，个人偏好、通用经验不默认为项目规则',()=>{
  const items:RuleCandidate[]=[
    ten,{...ten,kind:'projectRule',id:five.id},
    {...ten,kind:'preference'},{...ten,kind:'experience',id:five.id}
  ]
  // 故意重复使用候选编号，确保先核对范围类型，再做同文合并。
  const [project]=reviewMemoryRules(view(),items).groups
  assert.deepEqual(project.alternatives.map(item=>item.kind),['projectKnowledge','projectRule'])
  assert.equal(project.conflict,false)
  const [personal]=reviewMemoryRules({...view(),scope:'personal'},items).groups
  assert.deepEqual(personal.alternatives.map(item=>item.kind),['preference','experience'])
})

test('MEM-01 换项目、换任或来源过期不能夹入冲突，未授权的来源连标识也不可见',()=>{
  const target=view()
  const hidden={...ten,body:'不可见的同名资料'}
  const items=[ten,{...hidden,scopeId:'项目乙'},{...hidden,permission:2},{...hidden,botId:'另一 Bot'}]
  assert.deepEqual(reviewMemoryRules(target,items),reviewMemoryRules(target,[ten]))
  // 相同规则编号、姓名和原件版本不授予另一范围访问权。
  for (const change of [{scopeId:'项目乙'},{botId:'另一 Bot'},{permission:2},
    {sources:[]},{sources:[{...spec,revision:4}]},{decisions:[]}]) {
    assert.deepEqual(reviewMemoryRules({...target,...change},[ten]).groups,[])
  }
  assert.throws(()=>reviewMemoryRules({...target,scopeId:''},items),{message:'SCOPE_DENIED'})
})

test('MEM-01 同文多来源合并展示并保留各自决定，重送不重复，取消和撤销不随旧候选复活',()=>{
  const target=view()
  const other={...ten,id:'另一候选',revision:2,source:note}
  const items=[ten,other,ten,{...other},{...other,revision:1,body:'已替换的旧稿'}]
  target.decisions.push({...target.decisions[0]})
  const [group]=reviewMemoryRules(target,items).groups
  // 来源对应已确认项与新提议，后者不能继承前者的决定。
  assert.equal(group.conflict,false)
  assert.equal(group.alternatives.length,1)
  assert.deepEqual(group.alternatives[0].origins,[
    {...target.decisions[0],source:spec},{...target.decisions[2],source:note}
  ])
  // 撤销一个来源后另一个仍是未决提议，不能因为同文继承已撤销的决定。
  target.decisions.pop()
  target.decisions[0].state='revoked'
  const [pending]=reviewMemoryRules(target,items).groups
  assert.deepEqual(pending.alternatives[0].origins,[{...target.decisions[2],source:note}])
  target.decisions[2].state='canceled'
  assert.deepEqual(reviewMemoryRules(target,items).groups,[])
})

test('MEM-01 同类规则异文保留分歧，重送偷换内容或决定时只返回固定错误',()=>{
  const target=view()
  const other={...ten,id:'另一候选',revision:2,source:note,body:'5 分钟'}
  for (const items of [[other,ten],[ten,other]]) {
    const [group]=reviewMemoryRules(target,items).groups
    assert.equal(group.conflict,true)
    assert.deepEqual(group.alternatives.map(item=>item.body).sort(),['10 分钟','5 分钟'])
  }
  // 仅由明确规则编号关联冲突，禁止凭相似数字或文本推断需要合并。
  const separate=reviewMemoryRules(target,[ten,{...other,ruleId:'重试间隔'}])
  assert.deepEqual(separate.groups.map(group=>group.conflict),[false,false])
  // 保留有排版差别的原文交人核对，不推测 Markdown 的缩进是否有业务含义。
  const formatted=reviewMemoryRules(target,[ten,{...other,body:'    10 分钟'}])
  assert.deepEqual(formatted.groups[0].alternatives.map(item=>item.body),['10 分钟','    10 分钟'])
  const conflict={message:'REVISION_CONFLICT'}
  assert.throws(()=>reviewMemoryRules(target,[ten,{...ten,body:'禁止写入异常的正文'}]),conflict)
  target.decisions.push({...target.decisions[0],state:'revoked'})
  assert.throws(()=>reviewMemoryRules(target,[ten]),conflict)
})

test('MEM-01 候选不得自称已确认或改变适用层级，缺少任务和方案版本不能核对临时要求',()=>{
  const {plan:binding,...unbound}=five
  for (const item of [unbound,{...five,plan:{...binding,revision:0}},{...ten,plan},
    {...ten,state:'confirmed'},{...ten,source:{...spec,scopeId:'项目乙'}},{...ten,kind:'未知'}]) {
    assert.throws(()=>reviewMemoryRules(view(),[item as RuleCandidate]),{message:'INVALID_REQUEST'})
  }
})

test('MEM-01 真实个人提议入口拒绝携带项目或任务归属的偏好与经验，合法个人内容沿用原语义',t=>{
  const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'bandi-memory-rules-'))
  const records=new Records(root),{db}=records
  t.after(()=>{
    db.close()
    assert.equal(dirname(realpathSync(root)),parent)
    rmSync(root,{recursive:true,force:true})
  })
  // 通过虚构零调用定稿建立可用来源，确保拒绝原因不是回答不存在或失权。
  const {scopeId,chatId,botId,permission,skill,skillRevision,revision}=records.locate()
  const address={scopeId,chatId},attemptId=randomUUID()
  const answer={...address,attemptId,requestId:randomUUID()}
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(attemptId,scopeId,chatId)
  beginHistory(db,answer,{...address,botId,permission,skill,skillRevision,revision,
    question:'如何安排提醒？',engine:'Codex',sources:[]},
    {profileRef:'测试',policyRevision:'1',clientVersion:'虚构',model:'模拟'})
  assert.ok(finishHistory(records,answer,1,{...answer,
    output:[{type:'message',state:'completed',text:'虚构建议',citations:[]}]}))
  // 直接走服务函数，不依赖窗口白名单。即使有同文待确认项也不得复用其编号绕过校验。
  for (const kind of ['preference','experience'] as const) {
    const input={attemptId,botId,kind,revision:0,body:'仅本次任务 5 分钟'}
    assert.equal(proposeMemory(records,address,input).state,'proposed')
    for (const extra of [{scopeId:owner.scopeId},{projectId:'项目甲'},{taskId:plan.taskId},{plan},{ruleId:ten.ruleId}]) {
      const disguised={...input,...extra}
      assert.throws(()=>proposeMemory(records,address,disguised),{message:'INVALID_REQUEST'})
    }
  }
  // 不能根据自由文本推断归属，更不能把待确认提议变成长期决定。
  assert.deepEqual(db.prepare('SELECT state FROM personal_memory').all().map(row=>row.state),['proposed','proposed'])
})
