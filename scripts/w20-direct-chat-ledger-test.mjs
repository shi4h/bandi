import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {test} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {build} from 'esbuild'
import {directRecords} from './w20-direct-chat-ledger.mjs'
import {directPhases} from './w20-direct-chat-proof.mjs'
import {testArea} from './win-test-area.mjs'

/** 只编译仓内原服务与内存夹具，不启动实装、客户端或窗口。原注册表仍须逐次核对四证。 */
async function local(){
  assert.ok(process.getBuiltinModule?.('node:sqlite')?.DatabaseSync,'本组离线测试请使用 Node 24')
  const contents=`
    export {enableQueueReading} from './desktop/queueReading'
    export {isolateProject} from './desktop/queueState'
    export {Records} from './desktop/records'
    export {initializeReview} from './desktop/reviewRecords'
    export {OrganizationQuestionStore} from './desktop/organizationQuestionStore'
    export {windowFor,plans} from './tests/authFixture'
    export {memoryPipe} from './tests/w20ContextQuestion'
    export {Channel} from './desktop/channel'
    export {ProviderInstances} from './desktop/providers/registry'
    export {LiveCodex} from './desktop/providers/liveCodex'
    export {questionProvider} from './desktop/providers/questions'
  `
  const result=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,platform:'node',target:'node24',
    write:false,logLevel:'silent',format:'cjs',external:['electron','node-pty']})
  const mod={exports:{}}
  new Function('module','require',result.outputFiles[0].text)(mod,createRequire(import.meta.url))
  return mod.exports
}

/** 三次各自从主会话明确所选范围，生成独立草案和版本。通过服务确认，不手填确认态和扣次记录。 */
function prepare(tools,send){
  const projects=['A 商城','B 订单'].map((name,i)=>{
    const {id:scopeId,revision}=send({op:'open'}).view.scope
    return send({op:'project',scopeId,revision,name,botName:['小林','小谭'][i],
      engine:'Codex',skills:['项目跟进'],selection:[]}).view.scope
  })
  const personal=send({op:'open'}).view.scope
  return [...projects,personal].map(({id:scopeId,name},i)=>{
    const {submit,edit}=tools.plans(send,scopeId)
    const message=name+['新增登录','修复翻页','列清单'][i]
    const [draftId]=submit({kind:'batch',message,items:[{scopeId,index:0}]}).draftIds
    const model=submit({kind:'open',entry:'hub',scopeId,draftId}).model
    // 只批准本轮纯文字，执行者与交付人都保留范围内的默认任职。
    const question='虚构问题'+i
    model.form.acceptance='核对文字'
    Object.assign(model.form.steps[0],{input:question,override:'Codex'})
    const review=edit(model,{kind:'review',form:model.form}).model
    const {taskId:id}=edit(review,{kind:'confirm',reviewId:review.reviewId})
    return {id,question}
  })
}

/** 仅往本轮尚未消费的内存管道排入合成答复，不连接任何原生服务，调用仍要由本机真实守卫核权。 */
function reply(pipe,text){
  const meter={op:'meter',status:200,elapsedMs:1,requestBytes:8,responseBytes:12,tokens:null}
  pipe.frames.push(pipe.guard(),meter,{op:'answer',answer:{text,citations:[]}})
}

/** 先核任务归属再逐项通过本机凭据启动离线问答，以内存闸门区分已预留、已启动和已完成。 */
async function beginTask({queue,pipes},i){
  const {itemId,token}=queue({kind:'list'}).view.groups.flatMap(g=>g.rows)[i]
  const read=decision=>queue({kind:'reading',itemId,token,decision}).reading
  const preview=read({action:'status'})
  assert.equal(read({action:'verify',intent:preview.intent,fiction:true}).state,'checking')
  await setImmediate()
  const ready=read({action:'status'}),text='虚构答复'+i,gate=Promise.withResolvers()
  assert.equal(ready.state,'ready')
  const pipe=pipes.at(-1)
  pipe.frames.push(pipe.guard(),gate.promise,{op:'answer',answer:{text,citations:[]}})
  assert.equal(read({action:'send',textOnly:true,ticket:ready.ticket}).state,'busy')
  await setImmediate()
  return async()=>{
    gate.resolve({op:'meter',status:200,elapsedMs:1,requestBytes:8,responseBytes:12,tokens:null})
    await setImmediate()
    return text
  }
}

/** 主聊天经真实 Channel 保存草稿、检查、确认一次。个人发送与队列尝试各有自己的凭据，不能人工增加调用次数。 */
async function personalAnswer(tools,records,question){
  const providers=new tools.ProviderInstances(),pipe=tools.memoryPipe()
  const host=new tools.LiveCodex(records,providers,()=>pipe.pipe,()=>{})
  const api=new tools.Channel(records,tools.questionProvider(providers,records))
  const {scopeId,chatId,revision,permission,skillRevision}=records.locate()
  const view={scopeId,chatId,revision,viewId:randomUUID()}
  const send=(op,fields)=>api.handle({...view,op,requestId:randomUUID(),...fields})
  try{
    assert.ok(send('view.subscribe').snapshot)
    view.revision=send('draft.save',{body:question,engine:''}).accepted
    assert.equal(host.status(true).state,'checking')
    await setImmediate()
    const {delivery}=send('chat.check',{permission,skillRevision}).review
    const answer='虚构主会话答复'
    reply(pipe,answer)
    assert.ok(send('chat.send',{reviewId:delivery.id}).accepted)
    await setImmediate()
    return answer
  }finally{providers.close()}
}

for(const capacity of [1,2])test(capacity+' 名额新库按实际业务确认三份首版、分别回查三次内存回报和个人第四问',async t=>{
  assert.notEqual(process.env.BANDI_CODEX_MEASURE,'1')
  const tools=await local(),{root:profile}=testArea(t,'win-report')
  const database=join(profile,'bandi-p3-review.sqlite'),app={isPackaged:true,getPath:()=>profile}
  const records=new tools.Records(profile,{delivery:true,chatIsolation:true,initialize:tools.initializeReview})
  const {db}=records,pipes=[]
  let port
  try{
    new tools.OrganizationQuestionStore(records,true)
    tools.isolateProject(db,'delivery')
    port=tools.enableQueueReading({db,created:true,notify(){},connect(){
      const host=tools.memoryPipe()
      pipes.push(host)
      return host.pipe
    }})
    const send=tools.windowFor(db),queue=command=>send({op:'queue',command}).queue
    const tasks=prepare(tools,send)
    queue({kind:'capacity',expected:0,capacity})
    for(const {id:taskId} of tasks)queue({kind:'budget',taskId,version:1,amount:1,revision:0})
    // 只读分析函数与窗口原实现一致，额外普通题仅保存在测试内存，不加到队列。
    tasks.push({id:'',question:'虚构主会话问题'})
    const work={profile,database,capacity,tasks,answers:[],personal:''}
    const audit=changes=>directRecords({app},{...work,...changes})
    assert.deepEqual(audit(),[])
    for(let offset=0;offset<3;offset+=capacity){
      const group=[]
      for(let i=offset;i<Math.min(3,offset+capacity);i++)group.push(await beginTask({queue,pipes},i))
      // 双名额下故意让 B 先返回。只认实际同时占用，禁止用预留时间冒充启动时间。
      assert.equal(queue({kind:'list'}).view.occupied,group.length)
      for(let j=group.length-1;j>=0;j--)work.answers[offset+j]=await group[j]()
      assert.equal(queue({kind:'list'}).view.occupied,0)
    }
    const phases=directPhases(capacity===1?'qchat-one':'qchat-two',audit())
    assert.equal(pipes.length,3)
    work.personal=await personalAnswer(tools,records,tasks[3].question)
    assert.deepEqual(audit(),phases)
    // 只改调用方的验收预期，拒绝荒谬的原文、错卡、错名额、缺失个人回执和冒用另一个答复。
    for(const delta of [{personal:''},{personal:'虚构错误'},{capacity:3-capacity},{answers:work.answers.toReversed()},
      {tasks:tasks.toReversed()},{tasks:[...tasks.slice(0,3),{question:'另一题'}]}])
      assert.throws(()=>audit(delta),/DIRECT_CHAT_/)
    assert.deepEqual(audit(),phases)
  }finally{port?.close();db.close()}
})
