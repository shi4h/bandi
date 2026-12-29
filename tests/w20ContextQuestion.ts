import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate} from 'node:timers/promises'
import {Records} from '../desktop/records'
import {initializeOrg} from '../desktop/orgRecords'
import {OrganizationQuestion} from '../desktop/organizationQuestion'
import {OrganizationService} from '../desktop/organization'
import {textInput} from '../desktop/readonly'
import type {Pipe} from '../desktop/providers/codexPipe'

const meter={op:'meter',status:200,elapsedMs:200,requestBytes:40,responseBytes:256,tokens:null}

/** 仅本地内存的控制帧，既不查询配置也不启动子进程。可在真实守卫前插入撤销或阻断，完整记录内存写入次数。 */
export function memoryPipe() {
  const commands:object[]=[]
  const binding={runId:randomBytes(12).toString('hex'),verifiedAt:Date.now(),checks:{E01:true,E02:true,E03:true,E04:true},
    version:'0.180.0',policy:'P1-CDX-LOCAL-01',profile:'CDX-local-projection-http-01'}
  const guard=()=>({op:'guard',id:randomBytes(16).toString('hex')})
  const frames:object[]=[...Array.from({length:4},()=>[guard(),meter]).flat(),{op:'ready',binding}]
  const state={changed:false,closed:false}
  const pipe:Pipe={current:()=>!state.changed&&!state.closed,close:()=>{state.closed=true},
    write:frame=>{commands.push(frame)},next:async()=>frames.shift()??{op:'blocked'}}
  return {frames,commands,pipe,state,guard,binding}
}

/** 在新组织库用项目负责人任期生成一题，与同成员普通草稿和另一条未选记忆分开。 */
function example() {
  const root=mkdtempSync(join(tmpdir(),'org-question-'))
  const records=new Records(root,{initialize:initializeOrg})
  const {db}=records
  const org=new OrganizationService(db)
  let view=org.handle({op:'open',requestId:randomUUID()}).view!
  /** 保留每次本地命令最新修订号，无权限时不复用此前的成功结果。 */
  function save(op:string,fields:object) {
    const reply=org.handle({op,scopeId:view.scope.id,revision:view.scope.revision,requestId:randomUUID(),...fields})
    assert.ok(reply.view&&!reply.error)
    view=reply.view
  }
  save('project',{name:'虚构灯会',botId:'research',skills:['项目跟进'],engine:'Codex',selection:[]})
  const {termId,leadRevision,postId}=view.terms[0]
  const question='虚构核销要几分钟？',rule='有效期 5 分钟。'
  save('draft',{postId,body:'成员私聊不发送',override:''})
  save('draft',{postId,termId,leadRevision,body:question,override:''})
  save('remember',{postId,body:rule})
  save('remember',{postId,body:'未选条目 10 分钟。'})
  const memoryId=view.posts[0].memories[0].id
  const address={scopeId:view.scope.id,revision:view.scope.revision,postId,termId,leadRevision}
  const harness=memoryPipe()
  let opened=0
  const driver=new OrganizationQuestion(org,records,true,()=>{opened++;return harness.pipe})
  const verify={op:'verify',address,selected:[memoryId]}
  const status=()=>driver.handle({op:'status',address})
  // 确认请求不包含草稿原文、权限、模型或自报的调用者身份。发生异常一律退出本例，不尝试第二批。
  function send(ticket:string) {return driver.handle({op:'send',address,ticket,fictional:true})}
  /** 同一新库用独立连接还原原项目，不向新服务传入先前客户端和证据。只能按本人当前任职看原记录。 */
  function reopen() {
    const next=new Records(root,{initialize:initializeOrg})
    const service=new OrganizationService(next.db)
    const scope=service.handle({op:'visit',targetId:address.scopeId,requestId:randomUUID()}).view!.scope
    const back=new OrganizationQuestion(service,next,false,()=>{throw Error('不可自动启动')})
    try {
      const current={...address,revision:scope.revision}
      const shown=back.handle({op:'history',address:current})
      assert.ok(shown.state==='history'&&shown.items.length===1)
      const member=back.handle({op:'history',address:{scopeId:scope.id,revision:scope.revision,postId}})
      assert.ok(member.state==='history'&&!member.items.length)
      const again=back.handle({op:'status',address:current})
      assert.deepEqual(shown.items[0],{question,...again})
      return again
    } finally {back.close();next.db.close()}
  }
  return {driver,address,save,memoryId,verify,status,send,question,rule,harness,reopen,get opened(){return opened},
    close(){driver.close();db.close()}}
}

/** 按当前真实注册表与业务端口核验。只有管道为内存替身，不能把这些通过项作为外发证明。 */
export async function checkOrganizationQuestions() {
  for (const scenario of ['正常','缺证','漂移','错票','撤销','重载','缺帧','错引','停止','前缀冲突']) {
    const h=example()
    const {driver,address,status,send,harness,verify}=h
    const {state,frames,commands,binding,guard}=harness
    try {
      assert.equal(status().state,'idle')
      for (const change of [{packet:{}},{selected:[randomUUID()]},{selected:[h.memoryId,h.memoryId]},
        {address:{...address,postId:randomUUID()}},{address:{...address,termId:undefined}}])
        assert.equal(driver.handle({...verify,...change}).state,'blocked')
      assert.equal(h.opened,0)
      if (scenario==='缺证') binding.checks.E03=false
      assert.equal(driver.handle(verify).state,'checking')
      assert.equal(driver.handle(verify).state,'checking')
      await setImmediate()
      assert.equal(h.opened,1)
      assert.equal(commands.length,5)
      if (scenario==='缺证') {
        assert.equal(status().state,'blocked')
        assert.ok(state.closed)
        continue
      }
      const ready=status()
      assert.ok(ready.state==='ready')
      assert.equal(ready.question,h.question)
      assert.deepEqual(ready.excerpts,[h.rule])
      assert.equal(driver.handle({op:'status',address:{...address,scopeId:randomUUID()}}).state,'blocked')
      if (scenario==='漂移') state.changed=true
      if (scenario==='重载') driver.detach()
      if (['漂移','重载','错票'].includes(scenario)) {
        assert.equal(send(scenario==='错票'?randomUUID():ready.ticket).state,'blocked')
        assert.ok(state.closed&&commands.length===5)
        continue
      }
      // 双击提交只允许同一题。送至宿主的全部文字和编号必须恰好是任期草稿与本人勾选的一条记录。
      const text='仅有效 5 分钟。'
      frames.push(guard(),{op:'delta',text:scenario==='前缀冲突'?'不一致':'仅有效'},meter)
      if (scenario!=='缺帧') frames.push({op:'answer',answer:{text,citations:scenario==='错引'?[2]:[1]}})
      assert.equal(send(ready.ticket).state,'busy')
      assert.equal(send(ready.ticket).state,'busy')
      assert.deepEqual(commands[5],{op:'ask',packet:textInput({question:h.question,sources:[{parts:[{text:h.rule}]}]})})
      // 挑战帧已经发出但守卫尚未允许，立即撤销或停止。此时普通题不得再收到出站放行。
      if (scenario==='撤销') h.save('forget',{postId:address.postId,memoryId:h.memoryId})
      if (scenario==='停止') assert.equal(driver.handle({op:'cancel',address}).state,'unknown')
      await setImmediate()
      assert.ok(state.closed)
      assert.equal(commands.length,['撤销','停止'].includes(scenario)?6:7)
      if (scenario==='正常') {
        assert.deepEqual(status(),{state:'completed',text,citations:[1],excerpts:[h.rule]})
        driver.detach()
        assert.equal(status().state,'completed')
      } else assert.equal(status().state,scenario==='撤销'?'blocked':'unknown')
      // 重载、旧决定重复提交或重验均不会触发第二次问答，原库草稿仍归原任期。
      driver.detach()
      send(ready.ticket)
      driver.handle(verify)
      assert.equal(h.opened,1)
      // 回查覆盖原任职重开、另一聊天拒绝和未知保留，不能依赖当前 JS 对象上缓存的最后一次结果。
      const restored=h.reopen()
      if (scenario==='正常') assert.deepEqual(restored,{state:'completed',text,citations:[1],excerpts:[h.rule]})
      else assert.equal(restored.state,'unknown')
    } finally {h.close()}
  }
}
