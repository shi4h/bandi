// 只消费宿主发来的标准流。IPC 回传诊断事件，结束屏障使并发交集可验证。
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {createInterface}=require('node:readline')
const send=frame=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n')
let sessionId,prompt
const waits=JSON.parse(process.env.AGY_FIXTURE_WAITS)
const version=process.env.AGY_FIXTURE_VERSION
const mode=process.env.AGY_FIXTURE_MODE
function delay(ms,reply) {
  if(ms)setTimeout(reply,ms)
  else reply()
}
function update(sessionUpdate) {
  const content={type:'text',text:'离线回报'}
  send({method:'session/update',params:{sessionId,update:{sessionUpdate,content}}})
}
createInterface({input:process.stdin}).on('line',line=>{
  const {method,id,params}=JSON.parse(line)
  const reply=result=>send({id,result})
  if(method==='initialize') {
    process.send({method})
    const loadSession=version==='1.0'||mode!=='upgrade'
    reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version},agentCapabilities:{loadSession}})
  } else if(method==='session/new'||method==='session/load') {
    assert.equal(params.cwd,process.cwd())
    sessionId=method==='session/new'?randomUUID():params.sessionId
    if(method==='session/load'&&mode==='instantLoad')waits.session=0
    process.send({method,sessionId,waits})
    process.once('message',message=>{
      assert.equal(message,'opened')
      if(method==='session/load'&&mode==='rejectLoad')return send({id,error:{code:-1,message:'offline'}})
      delay(waits.session,()=>reply(method==='session/new'?{sessionId}:{}))
    })
  } else if(method==='session/prompt') {
    assert.equal(params.sessionId,sessionId)
    assert.equal(prompt,undefined)
    prompt=id
    if(mode==='drop')return process.send({method},()=>process.exit(1))
    process.send({method,text:params.prompt[0].text})
    delay(waits.first,()=>update('agent_thought_chunk'))
  } else if(method==='session/cancel') {
    assert.equal(params.sessionId,sessionId)
    if(mode==='silent')return process.send({method})
    process.send({method},()=>send({id:prompt,result:{stopReason:'cancelled'}}))
  } else assert.fail(method)
})
process.on('message',message=>{
  if(message==='opened')return
  assert.equal(message,'finish')
  update('agent_message_chunk')
  send({id:prompt,result:{stopReason:'end_turn'}})
})
process.on('disconnect',()=>process.exit(1))
