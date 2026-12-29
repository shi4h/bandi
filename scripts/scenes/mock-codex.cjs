const {createInterface}=require('node:readline')

/** 将 packet（JSON 对象）作为一帧 stdio 消息回送给真实适配器。 */
function send(packet) {
  process.stdout.write(JSON.stringify(packet)+'\n')
}

/** 按 SCENE（场景名）模拟一个回合的流式通知，包含过程消息与可能缺失或重复的最终消息。 */
function completeTurn() {
  const turn={id:'turn'}
  const ids={threadId:'thread',turnId:turn.id}
  send({method:'turn/started',params:{...ids,turn}})
  const phases=['commentary']
  if(process.env.SCENE!=='missing')phases.push('final_answer')
  if(process.env.SCENE==='duplicate')phases.push('final_answer')
  for(const [i,phase] of phases.entries()) {
    const item={id:'message-'+i,type:'agentMessage',phase}
    const delta=['[PASS] 预检通过','[FAIL] 验证失败','[PASS] 第二份结论'][i]
    send({method:'item/agentMessage/delta',params:{...ids,itemId:item.id,delta}})
    send({method:'item/completed',params:{...ids,item}})
  }
  send({method:'turn/completed',params:{...ids,turn:{...turn,status:'completed'}}})
}

createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line)
  if(method==='initialized')return
  const responses={
    initialize:{},'config/read':{config:{}},
    'thread/start':{thread:{id:'thread'},cwd:process.cwd(),approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}},
    'turn/start':{turn:{id:'turn'}}
  }
  if(!Object.hasOwn(responses,method))throw Error('意外的 RPC 调用 '+method)
  send({id,result:responses[method]})
  if(method==='turn/start')completeTurn()
})
