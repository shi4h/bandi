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
  if(process.env.SCENE==='collaboration')send({method:'item/completed',params:{...ids,item:{type:'collabAgentToolCall',
    id:'handoff',tool:'spawnAgent',prompt:'检查登录入口 token=示例内容',model:'mock',extra:'非展示字段',
    agentsStates:{member:{status:'completed',message:'已核对登录页'}}}}})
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

// 文件场景逐次等待真实适配器答复，把协议决定作为结果返回；全程不写入申请中的路径。
const requests=JSON.parse(process.env.FILE_REQUESTS||'[]')
const decisions=[]
/** 发送下一条合成工具申请，收到最后一个答复后结束当前回合。 */
function nextRequest() {
  const ids={threadId:'thread',turnId:'turn'}
  const request=requests.shift()
  if(!request) {
    const item={id:'report',type:'agentMessage',phase:'final_answer',text:JSON.stringify(decisions)}
    send({method:'item/completed',params:{...ids,item}})
    send({method:'turn/completed',params:{...ids,turn:{id:'turn',status:'completed'}}})
    return
  }
  const id='file-'+decisions.length
  const item={type:'fileChange',id,changes:request.changes,status:'inProgress',...request.item}
  if(!request.missing)send({method:'item/started',params:{...ids,item}})
  if(request.done)send({method:'item/completed',params:{...ids,item}})
  if(request.patch)send({method:'item/fileChange/patchUpdated',params:{...ids,itemId:id,changes:request.patch}})
  send({method:request.method||'item/fileChange/requestApproval',id,params:{...ids,itemId:id,...request.params}})
}

let opened
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params,result}=JSON.parse(line)
  if(method==='initialized')return
  if(!method&&process.env.FILE_REQUESTS) {
    decisions.push(result.decision)
    nextRequest()
    return
  }
  if(process.env.POLICY_SCENE) {
    if(method==='thread/start'||method==='thread/resume') {
      opened=params
      const type={'read-only':'readOnly','workspace-write':'workspaceWrite','danger-full-access':'dangerFullAccess'}[params.sandbox]??'readOnly'
      send({id,result:{thread:{id:'thread'},cwd:process.cwd(),approvalPolicy:params.approvalPolicy??'on-request',
        approvalsReviewer:process.env.POLICY_SCENE==='wrong'?'user':params.approvalsReviewer,sandbox:{type,networkAccess:false}}})
      return
    }
    if(method==='turn/start') {
      send({id,result:{turn:{id:'turn'}}})
      const ids={threadId:'thread',turnId:'turn'}
      send({method:'turn/started',params:{...ids,turn:{id:'turn'}}})
      send({method:'item/completed',params:{...ids,item:{id:'reply',type:'agentMessage',phase:'final_answer',text:JSON.stringify([opened,params])}}})
      send({method:'turn/completed',params:{...ids,turn:{id:'turn',status:'completed'}}})
      return
    }
  }
  const responses={
    initialize:{},'config/read':{config:{}},
    'thread/start':{thread:{id:'thread'},cwd:process.cwd(),approvalPolicy:process.env.FILE_REQUESTS?params.approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}},
    'turn/start':{turn:{id:'turn'}}
  }
  if(!Object.hasOwn(responses,method))throw Error('意外的 RPC 调用 '+method)
  send({id,result:responses[method]})
  if(method==='turn/start') {
    if(process.env.FILE_REQUESTS) {
      send({method:'turn/started',params:{threadId:'thread',turnId:'turn',turn:{id:'turn'}}})
      nextRequest()
    } else completeTurn()
  }
})
