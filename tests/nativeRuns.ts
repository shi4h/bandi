import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import type {QueueCommand} from '../shared/queue'
import {canAskInstead,namedScopes,taskParts,workIntent} from '../shared/workIntent'
import './nativeChatTurn'
import {Records} from '../desktop/records'
import {initializeOrg,appoint,scopeOf} from '../desktop/orgRecords'
import {initializeOrganizationQuestions} from '../desktop/organizationQuestionStore'
import {initializeNativeDelivery,NativeDelivery} from '../desktop/nativeDelivery'
import {initializeNativeRuns} from '../desktop/nativeRunLog'
import {enableNativeQueue,initializeNativeQueue} from '../desktop/nativeQueue'
import {NativeRuns} from '../desktop/nativeRuns'
import {OrganizationService} from '../desktop/organization'
import {MacCli} from '../desktop/providers/macCli'
import {atomic} from '../desktop/queueRecords'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan} from '../desktop/planWork'
import {startModel,splitMessage} from '../desktop/planDesk'
import {exitImpact} from '../desktop/exitImpact'

const scopes=['青桐','青桐商店','书架','旅行','A'].map(name=>({name,kind:'project'}))
test('主会话只选去向，不按唯一项目自动派发，否定、提问和不明确补充分别处理',()=>{
  assert.equal(workIntent('今天星期几？',scopes),'chat')
  assert.equal(workIntent('Codex 和 Antigravity 有什么区别？',scopes),'chat')
  assert.equal(workIntent('青桐和书架有什么区别？',scopes),'chat')
  assert.equal(workIntent('刚才那个修改了吗？',scopes),'chat')
  assert.equal(workIntent('青桐修复登录；书架处理分页；什么是版本号？',scopes),'split')
  assert.deepEqual(namedScopes('青桐修改 export const add = a => a + 1;',scopes).map(s=>s.name),['青桐'])
  assert.deepEqual(namedScopes('A 登录，青桐检查文件',scopes).map(s=>s.name),['青桐','A'])
  assert.equal(workIntent('给刚才那个补测试',scopes),'append')
  assert.equal(workIntent('青桐商店修复登录，书架处理分页，旅行生成报表',scopes),'split')
  assert.equal(workIntent('不要使用 Codex 来开发',scopes),'chat')
  assert.equal(workIntent('个人清单，列三项出行用品',scopes),'split')
  assert.ok(canAskInstead('讲讲青桐',scopes))
  for(const task of ['青桐商店，书架','新任务：改写介绍','给刚才那个补测试','青桐商店，Codex 开发'])
    assert.equal(canAskInstead(task,scopes),false)
  assert.deepEqual(namedScopes('青桐商店：查看 Antigravity 客户端',scopes).map(row=>row.name),['青桐商店'])
})

test('混合指令保留同项目多引擎、代码与数值，引用内的逗号不创建相邻草案',()=>{
  const first='青桐商店，Codex 开发，修改 calc.mjs 的 export const add = n => n + 3; 验证 add(-1)=2，add(0)=3，Antigravity 复核'
  const second='书架整理“甲，乙”'
  const third='旅行检查报表'
  assert.deepEqual(taskParts([first,second,third].join('，'),scopes),[first,second,third])
  assert.deepEqual(taskParts('青桐修复登录；书架处理分页；什么是版本号？',scopes),['青桐修复登录','书架处理分页','什么是版本号？'])
})

// 只在测试临时目录构造协议对端，无客户端登录、真实网络与模型费用。用于验证完整管道和不确定的退出边界。
const protocol=String.raw`
const lines=require('node:readline').createInterface({input:process.stdin})
const send=frame=>process.stdout.write(JSON.stringify(frame)+'\n')
const result=(id,result)=>send({id,result})
const notice=(method,params)=>send({method,params:{threadId:'thread-local',turnId:'turn-local',...params}})
const end=()=>{
  notice('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:19},total:{totalTokens:19}}})
  notice('item/completed',{item:{type:'agentMessage',id:'message',text:'离线协议已完成'}})
  notice('turn/completed',{turn:{id:'turn-local',status:'completed'}})
}
lines.on('line',line=>{
  const {id,method,params,result:reply}=JSON.parse(line)
  if(method==='initialize')return result(id,{userAgent:'oncue/1.0'})
  if(method==='config/read')return result(id,{config:{}})
  if(method==='thread/start')return result(id,{modelProvider:'offline',thread:{id:'thread-local',ephemeral:true,modelProvider:'offline'},
    cwd:params.cwd,model:params.model,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly',networkAccess:false}})
  if(method==='turn/start'){
    const text=params.input[0].text
    if(!text.includes('采用本规则')||text.includes('不得送出'))process.exit(2)
    if(text.includes('发送后失联'))process.exit(3)
    result(id,{turn:{id:'turn-local'}})
    if(text.includes('需要用户回答')){
      send({id:73,method:'item/tool/requestUserInput',params:{threadId:'thread-local',turnId:'turn-local',
        questions:[{id:'size',question:'请指定清单长度',options:[{label:'两项'}]}]}})
    }else if(text.includes('终态前失联'))setTimeout(()=>process.exit(4),30)
    else end()
  }
  if(id===73&&reply?.answers?.size?.answers?.[0]==='两项')end()
})
`

/** 创建与安装版相同的本机库和队列。仅在本用例把注册表指向无网络的协议端，绝不探测或启动真实客户端。 */
function fixture(t:TestContext,body:string) {
  const root=mkdtempSync(join(tmpdir(),'bandi-run-test-'))
  const records=new Records(root,{nativeWork:true,chatIsolation:true,initialize(db,personal){
    initializeOrg(db,personal)
    initializeOrganizationQuestions(db)
    initializeNativeQueue(db)
    initializeNativeDelivery(db)
    initializeNativeRuns(db)
  }})
  const {db}=records
  const scope=randomUUID(),taskId=randomUUID(),rule=randomUUID(),skip=randomUUID()
  const roles=atomic(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,kind,name) VALUES(?,'project','青桐商店')").run(scope)
    const post=appoint(db,scopeOf(db,scope),{botName:'虚构开发员',engine:'Codex',skills:['项目跟进','代码开发']},true)
    const reviewer=appoint(db,scopeOf(db,scope),{botName:'虚构检查员',engine:'Antigravity',skills:['代码复核']})
    const insert=db.prepare('INSERT INTO org_rules(id,scope,postId,body) VALUES(?,?,?,?)')
    insert.run(rule,scope,post,'采用本规则')
    insert.run(skip,scope,post,'不得送出')
    return {post,reviewer}
  })
  const model=startModel(db,{kind:'new',entry:'hub',scopeId:scope,body})
  const {form}=model
  form.acceptance='仅说明本次结论'
  form.steps[0].rules=[{id:rule,choice:'apply'},{id:skip,choice:'skip'}]
  const review=reviewPlan(model.context,form)
  atomic(db,()=>publishPlan(db,scope,{taskId,draftId:randomUUID(),baseVersion:0,requestId:randomUUID(),review}))
  const file=join(root,'offline.cjs')
  writeFileSync(file,protocol,{flag:'wx'})
  const client={engine:'Codex',file:process.env.BANDI_TEST_NODE,prefix:[file],version:'1.0',current:()=>true,
    env:{SystemRoot:process.env.SystemRoot,HOME:root,USERPROFILE:root,PATH:''}}
  // 测试仅替换本机探测封装，不改变产品对旧库、任职、程序身份及分工的核验。
  const tools=Object.assign(Object.create(MacCli.prototype),{records,clients:new Map([['Codex',client]]),choice:'Codex',
    generation:randomUUID(),roles:{lead:{engine:'Codex',model:'offline'}}}) as MacCli
  const notify=()=>{}
  const runs=new NativeRuns(db,{tools,delivery:new NativeDelivery(db,notify),notify})
  const queue=enableNativeQueue(db,{bind:item=>runs.bind(item),preview:item=>runs.preview(item),run:ctx=>runs.run(ctx),notify})
  const service=new OrganizationService(db,false,true)
  t.after(async()=>{
    await queue.close()
    runs.close()
    db.close()
    rmSync(root,{recursive:true,force:true})
  })
  /** 普通页面协议返回队列当前版本，始终按相同回执查询，不从测试代码直接修改调度状态。 */
  function send(command:QueueCommand) {
    const result=service.handle({op:'queue',requestId:randomUUID(),command})
    assert.ok(result.queue,result.error)
    return result.queue
  }
  const {itemId,token}=send({kind:'list'}).view.groups[0].rows[0]
  const {execution}=send({kind:'nativePreview',itemId,token})
  assert.ok(execution)
  assert.equal(execution.model,'offline')
  assert.match(execution.input,/采用本规则/)
  assert.doesNotMatch(execution.input,/不得送出/)
  const address={itemId,scopeId:scope,taskId}
  const read=()=>runs.handle({op:'read',...address,requestId:randomUUID()})
  const begin=()=>send({kind:'nativeConfirm',itemId,token,ticket:execution.ticket,capacity:1,allowance:1})
  return {begin,read,address,db,runs,records,scope,form,roles,rule}
}

/** 只等待本用例已经启动的协议事件。超过期限直接断言失败，不能以重发或改写状态完成用例。 */
async function until(check:()=>boolean){
  for(let i=0;i<300;i++){
    if(check())return
    await delay(25)
  }
  assert.fail('未等到本次协议事件')
}

test('点名开发和独立复核采用两位现任，目录与验收须由本人选择，问句不建任务',t=>{
  const {db,scope,roles}=fixture(t,'整理本次清单')
  const body='青桐商店，Codex 开发，修复计算逻辑，Antigravity 复核'
  const {form}=startModel(db,{kind:'new',entry:'hub',scopeId:scope,body})
  assert.deepEqual(form.steps.map(s=>[s.postId,s.override,s.skill,s.independent,s.resourceIds]),[
    [roles.post,'Codex','代码开发',false,[]],[roles.reviewer,'Antigravity','代码复核',true,[]]])
  assert.deepEqual(form.steps[1].dependsOn,[form.steps[0].key])
  assert.equal(form.acceptance,'')
  assert.equal(splitMessage(db,'今天做什么？')[0].choices.length,0)
  assert.throws(()=>startModel(db,{kind:'new',entry:'hub',scopeId:scope,body:'青桐商店，请让 Gemini 开发'}),/仅支持/)
})

test('真实本机管道对接离线协议，核对开销和首响，只有当前范围可查看',async t=>{
  const {begin,read,runs,records,address}=fixture(t,'给出本次摘要')
  assert.equal(read().runs?.length,0)
  begin()
  await until(()=>!runs.busy&&read().runs?.[0]?.stage==='本步完成')
  const log=read().runs![0]
  assert.equal(log.answer,'离线协议已完成')
  assert.equal(log.tokens,19)
  assert.ok(log.submittedAt&&log.startedAt&&log.firstAt&&log.endedAt)
  assert.equal(exitImpact(records).running,0)
  assert.ok(runs.handle({op:'read',...address,scopeId:randomUUID(),requestId:randomUUID()}).error)
})

test('回答单次绑定，旧页面核对和重复提交均不能再使用',async t=>{
  const {begin,read,runs,address}=fixture(t,'需要用户回答')
  begin()
  await until(()=>!!read().pending)
  const log=read().runs![0],action=log.actions[0]
  const cmd={op:'answer',...address,attemptId:log.attemptId,decisionId:action.id,permit:action.permit,answer:'两项'}
  runs.detach()
  assert.match(runs.handle({...cmd,requestId:randomUUID()}).notice!,/已失效/)
  cmd.permit=read().runs![0].actions[0].permit
  assert.match(runs.handle({...cmd,requestId:randomUUID()}).notice!,/已记录/)
  assert.match(runs.handle({...cmd,requestId:randomUUID()}).notice!,/已失效/)
  await until(()=>read().runs?.[0].stage==='本步完成')
  assert.equal(read().runs![0].actions.length,1)
  assert.equal(read().runs![0].actions[0].permit,undefined)
})

for(const point of ['发送后失联','终态前失联'])test(point+'保留原尝试，读状态不补发',async t=>{
  const {begin,read,runs,db}=fixture(t,point)
  begin()
  await until(()=>read().runs?.[0]?.stage==='待核实'&&!runs.busy)
  const row=read().runs![0]
  assert.ok(row.submittedAt)
  assert.equal(row.endedAt,undefined)
  assert.equal(!!row.startedAt,point==='终态前失联')
  assert.equal(db.prepare('SELECT count(*) n FROM queue_attempts').get()!.n,1)
})

test('预览后撤销规则，旧核对不能领取或出站',t=>{
  const {db,rule,begin,scope}=fixture(t,'核对规则')
  db.prepare("UPDATE org_rules SET revoked='已撤销' WHERE id=? AND scope=?").run(rule,scope)
  assert.throws(begin)
  assert.equal(db.prepare('SELECT count(*) n FROM queue_attempts').get()!.n,0)
})
