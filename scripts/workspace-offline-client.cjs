// 只供本地协议回归，不能放进应用或归档为真实引擎证据。写操作仅限本轮新库内的受控虚构单行。
const fs=require('node:fs'),path=require('node:path')
const lines=require('node:readline').createInterface({input:process.stdin})
const send=frame=>process.stdout.write(JSON.stringify(frame)+'\n')
const result=(id,result)=>send({id,result})
const acp=(id,result)=>send({jsonrpc:'2.0',id,result})
const notice=(method,params)=>send({method,params:{threadId:'thread-local',turnId:'turn-local',...params}})
const end=text=>{
  notice('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:19},total:{totalTokens:19}}})
  notice('item/completed',{item:{type:'agentMessage',id:'message',text}})
  notice('turn/completed',{turn:{id:'turn-local',status:'completed'}})
}
let patch,after,before,file
const approved='export const add = n => n + 3;\n'
let pending
const cwd=process.cwd()
const sample=()=>/^native-check-\w{6}$/.test(path.basename(path.dirname(cwd)))&&path.basename(cwd)==='fiction'&&
  fs.existsSync(path.join(path.dirname(cwd),'profile','bandi-workspace.sqlite'))&&fs.realpathSync.native(cwd)===cwd
/** 只在协议替身中提供固定耗时与已知短答，验证双客户端调度和取样。只读任务不能打开任何项目。 */
function reportText(text,reply,increment){
  const news=['上午摆放三张蓝桌','午后准备六把红椅','星期五准备两块绿板','周六核对四盏白灯',
    '上午陈列五盆紫花','午后清点九张黄卡','星期四摆放七把蓝伞','周日挂好八盏红灯']
  const body=news.find(entry=>text.includes(entry))
  if(!body)return false
  // 首段、增量、终态分开，避免所有回报都晚于中文输入，导致无法验证并发输入体验。
  const prefix='离线通知：'
  setTimeout(()=>increment(prefix),540)
  setTimeout(()=>increment(body.slice(0,2)),1650)
  setTimeout(()=>reply(prefix+body,body.slice(2)),5600)
  return true
}
/** 离线客户端仅验证临时题目的协议往返，不访问任何真实记录。任何未知题面都显式拒绝。 */
function personalAnswer(text){
  // 四个任职使用不同题号，仅勾一条规则。核实送到模拟管道的完整文字，混入跨任职标记或目录时不给答复。
  const site=text.match(/仅核对场次([1-4])号的座位/)
  if(site){
    const body='场次'+site[1]+'号限坐'+(Number(site[1])+1)+'人'
    const labels=text.match(/场次\d号/g)??[]
    if(!text.includes(body)||labels.length!==2||new Set(labels).size!==1||
      /未选入规则|商城研发|外部历史|字段说明|小程序|前端甲|复核丙/.test(text))process.exit(21)
    return JSON.stringify({text:body,citations:[1]})
  }
  const simple=text.match(/登记号 (A[A-F0-9]{14})/)
  if(simple)return simple[1]
  const number=text.match(/虚构题号 ([BC][A-F0-9]{14})/)
  if(number){
    const memory=text.match(/希望示例使用虚构展签代号 (K[A-F0-9]{14})/)
    return number[1]+' '+(memory?.[1]??'无')
  }
  const ids=text.match(/本期展签号 (NOW[A-F0-9]{10})，借阅时限 5 分钟。/)
  if(ids&&!/OLD[A-F0-9]|10 分钟/.test(text))return JSON.stringify({text:ids[1]+' 5分钟',citations:[1]})
  // 文档任务携带的两段必须和本次问答一致，不能因为命中题号就跳过实际的选材、引用或回执检查。
  const tag=text.match(/虚构题号 (Q[A-F0-9]{12})/)
  if(!text.includes('6 月 18 日上线')||!text.includes('6 月 20 日上线')||text.includes('不选此段'))process.exit(18)
  if(text.includes('任务数据')){
    const revised=text.includes('退回版本及意见')&&text.includes('将周三评审建议调到首段')
    const final='待核实：上线日期有冲突，请产品负责人确认，最终拍板人姓名未知。'
    const body=revised?'2,1\n'+final+'\n1|1|新版首段改为周三评审建议。\n2|0|两份资料均未给出拍板人姓名。':'1,2\n'+final
    return JSON.stringify({text:body,citations:[1,2]})
  }
  if(tag)return JSON.stringify({text:tag[1]+'。原计划6 月 18 日，建议6 月 20 日，日期冲突，待产品负责人确认，最终拍板人姓名未知。',citations:[1,2]})
  process.exit(19)
}
let personal=false
lines.on('line',line=>{
  const {id,method,params,result:reply}=JSON.parse(line)
  if(method==='initialize'){
    if(params.protocolVersion===1)return acp(id,{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.0.0'},agentCapabilities:{}})
    personal=params.clientInfo?.name==='bandi'
    return result(id,{userAgent:(personal?'bandi':'oncue')+'/1.0.0'})
  }
  if(method==='session/new')return acp(id,{sessionId:'review'})
  if(method==='session/prompt'){
    const text=params.prompt[0].text
    const chunk=value=>send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'review',update:{sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:value}}}})
    if(reportText(text,(_,tail)=>{
      chunk(tail)
      acp(id,{stopReason:'end_turn',usage:{totalTokens:20}})
    },chunk))return
    if(!text.includes('纯函数文本断言')||!text.includes('row.mjs')||!text.includes('3 项通过。'))process.exit(17)
    // 只在本次独立临时库制造一次真实终态但缺正文的场景。重开校验原号，下一次须走独立许可。
    const root=__dirname
    if(root&&/^native-check-[a-z0-9]{6}$/i.test(path.basename(root))&&fs.realpathSync.native(root)===root&&
      fs.readFileSync(path.join(root,'profile','fiction.scope'),'utf8')==='bandi-workspace-isolated-1'&&
      text.includes('房间号为空时保留空列')&&!fs.existsSync(path.join(root,'复核终止'))){
      fs.writeFileSync(path.join(root,'复核终止'),'max_tokens',{flag:'wx'})
      chunk('[PASS]\n仅收到首段')
      return acp(id,{stopReason:'max_tokens'})
    }
    send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'review',update:{sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:'[PASS]\n离线协议样本，核实开发差异和三项测试。'}}}})
    acp(id,{stopReason:'end_turn',usage:{totalTokens:20}})
    return
  }
  if(method==='config/read')return result(id,{config:{}})
  if(method==='turn/interrupt'&&pending){
    clearTimeout(pending)
    pending=undefined
    result(id,{})
    notice('turn/completed',{turn:{id:'turn-local',status:'interrupted'}})
    return
  }
  if(method==='thread/start')return result(id,{modelProvider:'offline',thread:{id:'thread-local',ephemeral:true,modelProvider:'offline'},
    cwd:params.cwd,model:params.model,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly',networkAccess:false}})
  if(method==='turn/start'){
    const text=params.input[0].text
    result(id,{turn:{id:'turn-local'}})
    if(personal){
      notice('item/started',{item:{type:'agentMessage',id:'message'}})
      return end(personalAnswer(text))
    }
    // 只有本地协议端制造延迟、断线和中断，不能把定时器或客户端占位值装入产品。
    if(text.includes('排队样本失联'))return setTimeout(()=>process.exit(23),650)
    const receipt=text.match(/已接收补充-[0-9a-f]{16}/)?.[0]
    if(receipt&&text.includes('仅模拟短信，验证码 5 分钟有效')&&!text.includes('10 分钟'))
      return end(receipt+'\n使用模拟短信。验证码 5 分钟有效。')
    const delay=text.includes('排队样本甲')?12500:text.includes('排队样本乙')?13500:text.includes('排队样本丙')?4000:0
    if(delay){pending=setTimeout(()=>end('离线答复：已核对两项。'),delay);return}
    if(reportText(text,end,delta=>notice('item/agentMessage/delta',{itemId:'message',delta}))){
      notice('item/started',{item:{type:'agentMessage',id:'message'}})
      return
    }
    if(text.includes('本次请求：上一题的另一种颜色'))return end(text.includes('上一答')&&text.includes('两盏红灯')?'整理两盏红灯':'缺少引用')
    if(text.includes('本次请求：虚构花市中有三盏蓝灯'))return end('三')
    if(!text.includes('apply_patch'))return end('离线协议只读回报')
    if(!sample())process.exit(3)
    file=text.includes('calc.mjs')?'calc.mjs':'row.mjs'
    before=fs.readFileSync(file,'utf8')
    const rows=['room, phone, name','name, phone, room','name, room, phone']
      .map(columns=>"export const row = (name, room, phone) => ["+columns+"].join(',');\n")
    if(file==='row.mjs'&&rows.includes(before))after=rows[rows.indexOf(before)+1]
    else if(file==='calc.mjs'&&before==='export const add = n => n + 1;\n')after=approved
    if(!after||!text.includes(after.trim()))process.exit(4)
    patch={type:'fileChange',id:'edit',changes:[{path:file,kind:{type:'update',move_path:null},diff:'@@ -1 +1 @@\n-'+before+'+'+after}]}
    setTimeout(()=>{
      notice('item/started',{item:patch})
      send({id:73,method:'item/fileChange/requestApproval',params:{threadId:'thread-local',turnId:'turn-local',itemId:'edit'}})
    },80)
  }
  if(id===73){
    if(reply?.decision==='accept'&&sample()&&fs.readFileSync(file,'utf8')===before){
      fs.writeFileSync(file,after)
      notice('item/completed',{item:{...patch,status:'completed'}})
    }else notice('item/completed',{item:{...patch,status:'declined'}})
    end('离线协议开发说明，没有自行启动测试。')
  }
})
