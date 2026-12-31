const {createInterface}=require('node:readline')

// 隔离进程只回显收到的审批选项，不执行命令、不连接客户端。
const sessionId='mock',decisions=[]
const gemini=process.argv.includes('--acp'),mode=process.argv.indexOf('--approval-mode')
let promptId
function send(packet){process.stdout.write(JSON.stringify({jsonrpc:'2.0',...packet})+'\n')}
function request(kind) {
  send({id:kind,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:kind,kind,title:'测试'},
    options:[{kind:'allow_always',optionId:'always',name:'永久'},{kind:'allow_once',optionId:'once',name:'允许'},
      {kind:'reject_once',optionId:'deny',name:'拒绝'}].filter(o=>!process.env.PERMANENT_ONLY||o.kind!=='allow_once')}})
}
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,result}=JSON.parse(line)
  if(method==='initialize')send({id,result:{agentInfo:{version:'1',name:gemini?'gemini-cli':'Antigravity ACP Server'}}})
  else if(method==='session/new')send({id,result:{sessionId,modes:{currentModeId:mode<0?'default':process.argv[mode+1]}}})
  else if(method==='session/prompt') {promptId=id;request('execute')}
  else if(!method) {
    decisions.push(result.outcome.optionId)
    if(id==='execute')return request('other')
    const text=JSON.stringify({sandbox:process.argv.includes('--sandbox'),decisions,mode:mode<0?null:process.argv[mode+1]})
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
    send({id:promptId,result:{stopReason:'end_turn'}})
  } else throw Error('意外的 ACP 调用 '+method)
})
