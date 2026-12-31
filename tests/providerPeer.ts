import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'

export type Engine='Antigravity'|'Codex'
export type Start='auto'|'manual'|'reject'|'wrongLoad'|'wrongVersion'|'wrongThread'|'invalidDirectory'|'staleTurn'|'holdResume'

/** 只替换客户端发现和进程。每次启动独占一对流，没有进程号，握手、请求号和回调仍由产品解析。 */
export function peer(engine:Engine,cwd:string,start:Start){
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
  child.stdin.on('close',()=>child.emit('close'))
  const codex=engine==='Codex'
  const send=(frame:object)=>child.stdout.write(JSON.stringify(codex?frame:{jsonrpc:'2.0',...frame})+'\n')
  const prompts:number[]=[],stops:string[]=[]
  const resume:{reply?:()=>void}={}
  child.stdin.on('data',chunk=>{
    const {method,id,params}=JSON.parse(String(chunk))
    const result=(value:object)=>{
      const reply=()=>send({id,result:value})
      if(start==='holdResume'&&(method==='thread/resume'||method==='session/load'))resume.reply=reply
      else reply()
    }
    if(method==='initialize'&&start==='reject')return send({id,error:{code:-1}})
    if(method==='initialize')result(codex?{userAgent:start==='wrongVersion'?'oncue/2.0':'oncue/1.0'}:{
      protocolVersion:start==='wrongVersion'?2:1,agentInfo:{name:'Antigravity ACP Server',version:'1.0'},
      agentCapabilities:{loadSession:start==='wrongLoad'||start==='holdResume'}})
    if(method==='config/read')result({config:{}})
    if(method==='thread/start'||method==='thread/resume')result({modelProvider:'offline',
      thread:{id:start==='wrongThread'?'other':'thread',ephemeral:false,modelProvider:'offline',
        turns:start==='staleTurn'?[{id:'turn',status:'completed'}]:[]},
      cwd:start==='invalidDirectory'?[cwd]:cwd,model:params.model,approvalPolicy:params.approvalPolicy,
      sandbox:{type:'readOnly',networkAccess:false}})
    if(method==='turn/start'){
      prompts.push(id)
      if(start!=='manual')result({turn:{id:'turn'}})
    }
    if(method==='thread/compact/start')result({})
    if(method==='turn/steer')result({turnId:'old'})
    if(method==='session/new')result({sessionId:'offline'})
    if(method==='session/load')result({sessionId:start==='holdResume'?'offline':'other'})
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
  return {engine,child,prompts,stops,resume,send,notice,update,text,end}
}
