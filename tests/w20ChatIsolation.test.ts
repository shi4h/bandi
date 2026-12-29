import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Records} from '../desktop/records'
import {Channel} from '../desktop/channel'
import {acceptQuestion} from '../desktop/accept'
import {initializeReview} from '../desktop/reviewRecords'
import {enablePersonalSelection} from '../desktop/memoryInput'

const profile={approval:true,delivery:true,initialize:initializeReview} as const
const isolated={...profile,chatIsolation:true} as const

/** 按本例当前个人任职合成未过期四证，单独记录交给适配器的次数。全部验证留在内存。 */
function observed(records:Records){
  const {scopeId,permission}=records.identity()
  const current={scopeId,engine:'Codex' as const,clientVersion:'演练版本',profileRef:'虚构实例',accountRef:'临时账号',
    model:'虚构目标',policyRevision:'1',toolsRevision:'1',permissionRevision:String(permission),isolatedContext:true,
    nativeMemory:false,threadReadOnly:true,turnReadOnly:true,hostActionsDisabled:true,nativeApprovalEnforced:true}
  // 限制必须在四证都通过时仍有效，不能以缺少适配器或缺资料产生的拒绝代替。
  const verifiedAt=Date.now(),runId=randomUUID()
  const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>[id,{runId,evidenceRef:id,result:'passed'}]))
  const evidence={kind:'observed',profile:current,verifiedAt,expiresAt:verifiedAt+60000,runId,checks}
  return {current,evidence,recipient:'本机合成',notice:'不出站',transport:async()=>{throw Error('不得调用')}}
}

/** 仿真实装的空库初始化和冷启。每个用例独占新目录，调用走窗口同一入口，关闭时不接触其他库。 */
function fixture(t:TestContext,dir=mkdtempSync(join(tmpdir(),'w20-chat-')),options:typeof profile&{chatIsolation?:true}=isolated){
  const records=new Records(dir,options),route=observed(records),stats={probes:0}
  const api=new Channel(records,()=>{stats.probes++;return route})
  enablePersonalSelection(records)
  t.after(()=>{api.close();if(records.db.isOpen)records.db.close()})
  const first=records.locate(),{scopeId,permission,skillRevision}=first
  let view={scopeId,chatId:first.chatId,revision:0,viewId:randomUUID()}
  /** 每个意图使用当前订阅版本。只有明确传入同号的反例会重查既有回执。 */
  function invoke(op:string,fields:object={}){
    const result=api.handle({...view,op,requestId:randomUUID(),...fields})
    if(result.accepted!==undefined)view.revision=result.accepted
    return result
  }
  /** 用新视图订阅指定的本例对话，阻止上一份核对号和原草稿串用。 */
  function open(chatId:string){
    const {revision}=records.locate({scopeId,chatId})
    view={scopeId,chatId,revision,viewId:randomUUID()}
    return invoke('view.subscribe').snapshot!
  }
  return {api,records,route,stats,dir,scopeId,permission,skillRevision,open,invoke,first}
}

test('T08 新建要求系统隔离的对话，同号不可换意图，普通四证不能沿用',t=>{
  const {api,records,route,stats,first,scopeId,permission,skillRevision,open,invoke}=fixture(t)
  assert.equal(api.canVerifyPersonal(),false)
  assert.equal(open(first.chatId).isolation,'personal')
  assert.equal(api.canVerifyPersonal(),true)
  // 先在主会话拿到旧核对，证明存在可用适配器，再转到要求强隔离的新聊天。
  invoke('draft.save',{body:'虚构原稿',engine:''})
  const old=invoke('chat.check',{permission,skillRevision}).review?.delivery
  assert.ok(old&&stats.probes===1)
  const requestId=randomUUID(),fields={requestId,requireSystemIsolation:true}
  const chatId=invoke('chat.create',fields).createdChatId!
  assert.ok(chatId&&chatId!==first.chatId)
  assert.equal(invoke('chat.create',fields).createdChatId,chatId)
  assert.equal(invoke('chat.create',{requestId}).error,'REQUEST_CONFLICT')
  assert.equal(invoke('chat.create',{requireSystemIsolation:false}).error,'INVALID_REQUEST')
  // 没有复制原稿、附件或调用，两个目标都不能启动。返回主会话仍须保持原文。
  const state=open(chatId)
  assert.equal(state.isolation,'system')
  assert.equal(state.draft.body,'')
  assert.equal(state.references.length,0)
  assert.equal(api.canVerifyPersonal(),false)
  for(const engine of ['Antigravity','Codex'] as const){
    const revision=invoke('draft.save',{body:'本机虚构稿',engine}).accepted!
    const check=invoke('chat.check',{permission,skillRevision}).review!
    assert.equal(check.delivery,undefined)
    assert.match(check.checks[1].reason,/未验证系统级隔离/)
    assert.equal(invoke('chat.send',{reviewId:old.id}).error,'REQUEST_CONFLICT')
    // 内部受理若遗漏预览的标记也必须从原聊天拒绝，不能靠传入另一个普通目标去掉选择。
    const intent={requestId:randomUUID(),scopeId,chatId,revision,permission,skillRevision,engine}
    assert.throws(()=>acceptQuestion(records,intent,{engine,scopeId,current:route.current},route.evidence),/CAPABILITY_UNVERIFIED/)
  }
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  assert.equal(stats.probes,1)
  assert.equal(open(first.chatId).draft.body,'虚构原稿')
  assert.equal(api.canVerifyPersonal(),true)
  assert.equal(open(chatId).draft.body,'本机虚构稿')
})

test('T08 新对话重开按范围取回要求，不能改标题降级、删除或直写尝试',t=>{
  const one=fixture(t),{dir,first,records,scopeId,invoke}=one
  one.open(first.chatId)
  const chatId=invoke('chat.create',{requireSystemIsolation:true}).createdChatId!
  one.open(chatId)
  invoke('draft.save',{body:'虚构保稿',engine:''})
  // 库中同名标题和身份分开验证，直写尝试仍须由同库策略挡下。
  records.db.prepare('UPDATE chats SET title=? WHERE id=?').run('另一个标题',chatId)
  assert.throws(()=>records.db.prepare("UPDATE chat_isolation SET mode='personal' WHERE chat=?").run(chatId),/SCOPE_DENIED/)
  assert.throws(()=>records.db.prepare('DELETE FROM chat_isolation WHERE chat=?').run(chatId),/SCOPE_DENIED/)
  // 重复保存走冲突替换时也必须保留原选择。只在本例新建库内验证，不能靠连接默认启用嵌套触发器。
  assert.throws(()=>records.db.prepare("INSERT OR REPLACE INTO chat_isolation VALUES(?,?,'personal')").run(scopeId,chatId),/SCOPE_DENIED/)
  assert.throws(()=>records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(randomUUID(),scopeId,chatId),/CAPABILITY_UNVERIFIED/)
  // 普通会话的等待状态可变，归属不变。不能把先前领取的一次尝试转给受限对话。
  const id=randomUUID()
  records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(id,scopeId,first.chatId)
  assert.throws(()=>records.db.prepare('UPDATE attempts SET chat=? WHERE id=?').run(chatId,id),/SCOPE_DENIED/)
  records.db.prepare("UPDATE attempts SET state='failed' WHERE id=?").run(id)
  one.api.close()
  records.db.close()
  // 在独立连接读最近对话和新建普通对话，原有约束不可随之变化。
  const next=fixture(t,dir)
  assert.equal(next.records.resumeView().chatId,chatId)
  assert.equal(next.open(chatId).draft.body,'虚构保稿')
  assert.equal(next.api.canVerifyPersonal(),false)
  const plain=next.invoke('chat.create').createdChatId!
  assert.equal(next.open(plain).isolation,'personal')
  assert.equal(next.open(chatId).isolation,'system')
})

test('T08 旧角色没有创建资格，缺少本版策略的测试库重开只读拒绝且原件不变',t=>{
  const {dir,first,records,open,invoke}=fixture(t,undefined,profile)
  assert.equal(open(first.chatId).isolation,undefined)
  assert.equal(invoke('chat.create',{requireSystemIsolation:true}).error,'SCOPE_DENIED')
  records.db.close()
  // 该文件是当前测试从零创建的对照。失去策略不允许为旧对话补造任何权限。
  const path=join(dir,'bandi-p3-review.sqlite'),prior=readFileSync(path)
  assert.throws(()=>new Records(dir,isolated),/DATABASE_CONFLICT/)
  assert.ok(readFileSync(path).equals(prior))
})

test('T12 未决问答可查本机回执，当前聊天不得再付费验证，替换原受理不能证明归属',t=>{
  const box=fixture(t),{open,first,invoke,api,records,scopeId,dir}=box
  open(first.chatId)
  // 仅构造本批新库里的虚构问答。无客户端也必须按本机未知占用阻止主动验证，不能依赖窗口隐藏按钮。
  invoke('draft.save',{body:'虚构灯会',engine:''})
  const {db}=records,attemptId=randomUUID(),requestId=randomUUID(),chat=first.chatId
  db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run(requestId,'虚构摘要',2,scopeId,chat)
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'unknown',1)").run(attemptId,scopeId,chat)
  // 本地会话号和回合号绝不能被显示为真实原生线程。原文与配置留在库内，不随本地回执暴露。
  db.prepare(`INSERT INTO chat_history(requestId,attemptId,scope,chat,bot,permission,skill,skillRevision,revision,
    sessionId,turnId,profileRef,policyRevision,clientVersion,model,engine,question,selection,text,seq,requiredSeq)
    VALUES (?,?,?,?,?,?,?,?,1,?,?,'虚构引用','虚构规则','虚构版本','虚构型号','Codex','虚构灯会','[]','一盏灯',2,3)`)
    .run(requestId,attemptId,scopeId,chat,first.botId,first.permission,first.skill,first.skillRevision,randomUUID(),randomUUID())
  db.prepare("INSERT INTO chat_events VALUES(?,1,'delta','running',3),(?,2,'unknown','unknown',3)").run(attemptId,attemptId)
  assert.equal(api.canVerifyPersonal(),false)
  const local={claimed:true,deltas:1}
  assert.deepEqual(invoke('chat.history').history?.items[0].pendingReceipt,local)
  api.close()
  db.close()
  // 重开原库的原任职查回同一事件，另一聊天既没有回执也没有被连带暂停。
  const fresh=fixture(t,dir),view=()=>fresh.invoke('chat.history').history?.items
  fresh.open(chat)
  assert.deepEqual(view()?.[0].pendingReceipt,local)
  assert.equal(fresh.api.canVerifyPersonal(),false)
  fresh.open(first.chats.find(c=>c.chatId!==chat)!.chatId)
  assert.deepEqual(view(),[])
  assert.equal(fresh.api.canVerifyPersonal(),true)
  fresh.open(chat)
  // 删除的只有本批夹具中的虚构证明。缺原受理时仍保留历史，但不能展示原件已核实。
  fresh.records.db.prepare('DELETE FROM receipts WHERE id=?').run(requestId)
  assert.equal(view()?.[0].state,'unknown')
  assert.equal(view()?.[0].pendingReceipt,undefined)
  assert.equal(fresh.api.canVerifyPersonal(),false)
})
