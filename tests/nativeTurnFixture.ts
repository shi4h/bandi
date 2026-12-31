import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {PassThrough} from 'node:stream'
import type {TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {NativeDelivery} from '../desktop/nativeDelivery'
import {enableNativeQueue} from '../desktop/nativeQueue'
import {NativeRuns} from '../desktop/nativeRuns'
import type {MacCli} from '../desktop/providers/macCli'
import {controls,open,publish} from './nativeQueueFixture'

type Engine='Antigravity'|'Codex'
type Start='auto'|'manual'|'reject'
type Observer={created:()=>void,request:(method:string)=>()=>void}
type Options={
  acpModel?:string
  declaration?:object
  observe?:()=>Observer
  holdInitialize?:(reply:()=>void)=>void
}

/** 只替换客户端发现和进程。每次启动独占一对流，没有进程号，握手、请求号和回调仍由产品解析。 */
function peer(engine:Engine,cwd:string,start:Start,options:Options){
  const observer=options.observe?.()
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
  child.stdin.on('close',()=>child.emit('close'))
  const codex=engine==='Codex'
  const send=(frame:object)=>child.stdout.write(JSON.stringify(codex?frame:{jsonrpc:'2.0',...frame})+'\n')
  const prompts:number[]=[],stops:string[]=[]
  child.stdin.on('data',chunk=>{
    const {method,id,params}=JSON.parse(String(chunk))
    // 通知没有请求号。观测只接收方法类别，回调跟随本次同号应答，不传参数或回包。
    const replied=typeof id==='number'?observer?.request(method):undefined
    const result=(value:object)=>{
      send({id,result:value})
      replied?.()
    }
    if(method==='initialize'&&start==='reject')return send({id,error:{code:-1}})
    if(method==='initialize'){
      const reply=()=>result(codex?{userAgent:'oncue/1.0'}:{protocolVersion:1,agentCapabilities:{},
        agentInfo:{name:'Antigravity ACP Server',version:'1.0'}})
      if(options.holdInitialize)return options.holdInitialize(reply)
      reply()
    }
    if(method==='config/read')result({config:{}})
    if(method==='thread/start')result({modelProvider:'offline',thread:{id:'thread',ephemeral:params.ephemeral,modelProvider:'offline'},
      cwd,model:params.model,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly',networkAccess:false}})
    if(method==='turn/start'){
      prompts.push(id)
      if(start==='auto')result({turn:{id:'turn'}})
    }
    if(method==='session/new')result({sessionId:'offline',...options.declaration})
    if(method==='session/set_model')result({})
    if(method==='session/set_config_option')result({configOptions:[{id:params.configId,type:'select',category:'model',currentValue:params.value}]})
    if(method==='session/prompt')prompts.push(id)
    if(method==='turn/interrupt'||method==='session/cancel'){
      stops.push(method)
      if(codex)result({})
    }
  })
  const update=(value:object)=>send({method:'session/update',params:{sessionId:'offline',update:value}})
  const notice=(method:string,params:object)=>send({method,params:{threadId:'thread',turnId:'turn',...params}})
  const text=()=>codex?notice('item/completed',{item:{type:'agentMessage',id:'item',text:'离线回报'}}):
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'离线回报'}})
  const end=(status:unknown,wrong=false)=>codex?notice('turn/completed',{turn:{id:wrong?'other':'turn',status}}):
    send({id:wrong?prompts[0]+1:prompts[0],result:{stopReason:status}})
  observer?.created()
  return {engine,child,prompts,stops,send,update,text,end,observer}
}

/** T09 在现有合成库完成写入及测试后接入同一管道，仅允许两种虚构客户端。 */
export function attachTurns(t:TestContext,db:DatabaseSync,root:string,start:Start='auto',settings:Options={}){
  const peers:ReturnType<typeof peer>[]=[]
  const file=(engine:string)=>join(root,engine+'.exe')
  t.mock.method(cp,'spawn',(path:string,_args:string[],options:cp.SpawnOptions)=>{
    const engine=path===file('Codex')?'Codex':'Antigravity'
    assert.equal(path,file(engine))
    const port=peer(engine,String(options.cwd),start,settings)
    peers.push(port)
    return port.child
  })
  syncBuiltinESMExports()
  const generation=randomUUID()
  const workspace:MacCli['workspace']=engine=>{
    const client={engine,file:file(engine),version:'1.0',env:{PATH:''},current:()=>true}
    const route={engine,model:engine==='Antigravity'?settings.acpModel??'offline':'offline'}
    return {generation,choice:engine,version:client.version,current:client.current,
      roles:{lead:route,development:route,review:route},register(registry,scopeId,purpose){
        registry.register({scopeId,engine,instanceId:'offline',driverKind:engine==='Codex'?'codex-app-server':'acp',
          ports:{work:()=>client},available:client.current})
        registry.select(scopeId,'offline',purpose)
      }}
  }
  const notify=()=>{}
  const runs=new NativeRuns(db,{tools:{workspace} as MacCli,delivery:new NativeDelivery(db,notify),notify})
  const queue=enableNativeQueue(db,{bind:item=>runs.bind(item),preview:item=>runs.preview(item),run:ctx=>runs.run(ctx),notify})
  async function close(){
    if(!db.isOpen)return
    for(const port of peers)port.child.stdout.end()
    await queue.close()
    runs.close()
    db.close()
  }
  return {runs,peers,close,...controls(db)}
}

export function fixture(t:TestContext,start:Start='auto',settings:Options={}){
  const root=mkdtempSync(join(tmpdir(),'bandi-turn-'))
  const {db}=open(root)
  const {send,group,prepare,peers,close}=attachTurns(t,db,root,start,settings)
  t.after(async()=>{
    try{await close()}finally{
      t.mock.restoreAll()
      syncBuiltinESMExports()
      rmSync(root,{recursive:true,force:true})
    }
  })
  async function begin(engine:Engine,child=false){
    const {taskId}=publish(db,{engine,keys:child?['A','B']:['A'],child})
    const row=()=>group(taskId).rows[0]
    const index=peers.length
    send(prepare(row(),2))
    await tick()
    const port=peers[index]
    assert.equal(port?.engine,engine)
    assert.equal(port.prompts.length,start==='reject'?0:1)
    return {port,taskId,row}
  }
  return {db,root,close,begin,send,group,prepare,peers}
}

/** 从原尝试同时读投递、运行、占位和封存，避免仅凭页面文案判断是否结算。 */
export function attempt(db:DatabaseSync,taskId:string,submitted=true){
  const rows=db.prepare(`SELECT a.id,a.state,a.startedAt,a.endedAt,c.reservedAt,c.state AS meter,n.state AS log,n.submitted_at,n.started_at,
    n.ended_at,n.receipt,n.answer,n.first_at,p.result FROM queue_attempts a JOIN queue_calls c ON a.id=c.attemptId
    JOIN native_run_log n ON a.id=n.attempt_id JOIN native_queue_claims p ON a.id=p.attemptId WHERE n.task_id=?`).all(taskId)
  assert.equal(rows.length,1)
  if(submitted)assert.ok(rows[0].submitted_at)
  else assert.equal(rows[0].submitted_at,null)
  return rows[0]
}

export function settled(db:DatabaseSync,taskId:string,state:'done'|'failed'|'stopped'){
  const entry=attempt(db,taskId)
  assert.equal(entry.state,state)
  assert.equal(entry.log,state)
  assert.equal(entry.meter,'ended')
  assert.ok(entry.startedAt&&entry.started_at&&entry.ended_at&&entry.endedAt)
  const {used,held}=controls(db).group(taskId).budget
  assert.deepEqual([used,held],[1,0])
  const label={done:'本机回合已结束',failed:'本机回合未通过',stopped:'已核实停止'}[state]
  for(const event of ['已预留','本机客户端已启动',label]){
    assert.equal(db.prepare('SELECT count(*) n FROM queue_events WHERE attemptId=? AND label=?').get(entry.id,event)?.n,1)
  }
  return entry
}
