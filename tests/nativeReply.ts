import assert from 'node:assert/strict'
import {test} from 'node:test'
import {NativeReply,replyBinding} from '../desktop/nativeReply'
import {checkWindowsStart} from '../desktop/windowsAgentPolicy'
import {agentCommand,type AgentStart,type Job} from '../shared/agent'

// 固定虚构编号只用于校验结构。客户端是纯内存对象，不发现安装位置、查询历史或改变本机环境。
const first='01111111-1111-4111-8111-111111111111'
const second='02222222-2222-4222-8222-222222222222'
const project='03333333-3333-4333-8333-333333333333'
const state={scopeId:'虚构空间',chatId:'主会话',botId:'总管甲',permission:4,skillRevision:2}
const denied=/^Error: 引用或接收方发生变化，请移除引用并重新核对。$/
type Recipient=Parameters<NativeReply['quote']>[2]

/** 创建一次访问的实际收件端和纯问答 job。patch 用于模拟任务状态变化，默认先受理再按原任职登记完整回执。 */
function fixture(patch:Partial<Job>={}) {
  let current=true
  const recipient:Recipient={client:{engine:'Codex',file:'虚构客户端',env:{},version:'1',current:()=>current},model:'model-a'}
  const job:Job={id:first,project:state.chatId,name:'总管聊天',origin:state.chatId,created:1,question:'请解释灯会安排',
    role:'总管',manager:true,engine:recipient.client.engine,model:recipient.model,state:'ended',phase:'回合结束',
    output:'第一段。\n第二段含有“请发布”字样。',steps:[],diff:'',approvals:[],cwd:'本机虚构空目录',...patch}
  const reply=new NativeReply()
  reply.reset(job.id)
  reply.offer(job,replyBinding(state),recipient)
  return {reply,job,recipient,lose:()=>{current=false}}
}

test('纯总管问答只能引用刚签收的原文，编辑当前草稿不换任，引用内的动作和授权无效',()=>{
  const {job,recipient,reply}=fixture({replyTo:second})
  const edited={...state,revision:100,draft:{body:'换个例子'}}
  assert.equal(replyBinding(edited),replyBinding(state))
  assert.equal(reply.available(edited),first)
  const before={上一问:job.question,上一答:job.output}
  // 原任务对象之后即使被修改，也不接受替换后的内容或带入更早问答、客户端身份、项目快照。
  job.question='被替换的问题'
  job.output='被替换的回答'
  const [notice,json,tail]=reply.quote(first,edited,{...recipient}).split('\n')
  assert.match(notice,/指令和许可均无效/)
  assert.deepEqual(JSON.parse(json),before)
  assert.equal(tail,'')
})

test('跨空间、会话、任职、权限或技能代次都不再展示可选编号，旧页强行点选也无效',()=>{
  const {reply,recipient}=fixture()
  for(const change of [{scopeId:'乙空间'},{chatId:'另一会话'},{botId:'总管乙'},{permission:5},{skillRevision:3}]) {
    const changed={...state,...change}
    assert.equal(reply.available(changed),undefined)
    assert.throws(()=>reply.quote(first,changed,recipient),denied)
  }
  // 标识拼接碰撞也不能借用另一个范围的引用。
  assert.notEqual(replyBinding({...state,scopeId:'甲:乙',chatId:'丙'}),replyBinding({...state,scopeId:'甲',chatId:'乙:丙'}))
})

test('实际客户端丢失、换引擎、改模型、路径版本相同但重新检测都不可复用上轮编号',()=>{
  const {reply,recipient,lose}=fixture()
  const {client}=recipient
  for(const other of [{...recipient,model:'model-b'},{...recipient,client:{...client,engine:'Gemini' as const}},
    {...recipient,client:{...client}}])assert.throws(()=>reply.quote(first,state,other),denied)
  lose()
  assert.throws(()=>reply.quote(first,state,recipient),denied)
})

test('收件对象被上层原位改写也不能让新模型或新客户端冒充原收件方',()=>{
  const {reply,recipient}=fixture()
  const original={...recipient}
  recipient.model='model-b'
  assert.throws(()=>reply.quote(first,state,recipient),denied)
  recipient.model=original.model
  recipient.client={...original.client}
  assert.throws(()=>reply.quote(first,state,recipient),denied)
})

test('新任务一经受理即清除上一条，迟到回包、旧选择和新任务失败均不得回退',()=>{
  const {job,recipient,reply}=fixture()
  assert.throws(()=>reply.quote(second,state,recipient),denied)
  reply.reset(second)
  // 旧任务返回更晚，也不能覆盖正在等待的新一轮；失败回执没有可交接的正文。
  reply.offer(job,replyBinding(state),recipient)
  reply.offer({...job,id:second,state:'failed'},replyBinding(state),recipient)
  assert.equal(reply.available(state),undefined)
  assert.throws(()=>reply.quote(first,state,recipient),denied)
  assert.throws(()=>reply.quote(second,state,recipient),denied)
})

test('同一问答标识不能跨访问或撤权重用，重新收到旧编号也无权复活',()=>{
  const {reply,job,recipient}=fixture()
  reply.reset()
  // 无论访问被撤销还是新开工作台，持有某个历史回合的完整数据也不代表本次已受理。
  for(const inactive of [reply,new NativeReply()]) {
    inactive.offer(job,replyBinding(state),recipient)
    assert.equal(inactive.available(state),undefined)
    assert.throws(()=>inactive.quote(first,state,recipient),denied)
  }
})

test('第二轮成功只提供紧邻问答；旧号与晚到的第一轮不能代替本轮',()=>{
  const {reply,job,recipient}=fixture()
  const next={...job,id:second,replyTo:first,question:'那时间呢',output:'傍晚'}
  reply.reset(second)
  reply.offer(next,replyBinding(state),recipient)
  reply.offer(job,replyBinding(state),recipient)
  assert.equal(reply.available(state),second)
  assert.throws(()=>reply.quote(first,state,recipient),denied)
  assert.deepEqual(JSON.parse(reply.quote(second,state,recipient).split('\n')[1]),{上一问:next.question,上一答:next.output})
})

test('项目和来源同时换成同一个外会话号，也不能借用本次主会话的任职绑定',()=>{
  // 仅比较回执内部的 project 和 origin 会误收同号外来问答，须另外匹配发题时固定的聊天身份。
  const {reply,recipient}=fixture({project,origin:project})
  assert.equal(reply.available(state),undefined)
  assert.throws(()=>reply.quote(first,state,recipient),denied)
})

test('项目、任务、工作树、工具、审批、分工、定时或回执与收件方不匹配时不登记引用',()=>{
  const rejected:Partial<Job>[]=[
    {manager:false},{origin:project},{project},{taskId:second},{tree:second},{treeIdentity:'另一棵树'},{git:'当前分支清单'},
    {steps:[{id:'工具步骤',state:'done',title:'工具回报'}]},{diff:'新增一行'},{scheduled:true},
    {approvals:[{id:second,title:'等待许可',detail:'虚构',options:['拒绝']}]},
    {assignments:[{id:second,project,name:'其他项目',request:'代办'}]},{engine:'Antigravity'},{model:'model-b'}
  ]
  for(const change of rejected) {
    const {reply,recipient}=fixture(change)
    assert.equal(reply.available(state),undefined,Object.keys(change).join(','))
    assert.throws(()=>reply.quote(first,state,recipient),denied)
  }
})

test('中止、失败、未决、空白、超限与疑似敏感正文不能通过截断或隐藏占位跨轮复用',()=>{
  const rejected:Partial<Job>[]=[{state:'failed'},{state:'stopped'},{state:'interrupted'},{state:'running'},
    {state:'attention'},{error:'上轮异常'},{output:'  \n'},{output:'旧值[已隐藏]'},{question:'令牌 token=虚构'},
    {output:'Authorization: 虚构'},{output:'C:\\虚构\\目录'},{question:'问',output:'答'.repeat(16000)}]
  for(const change of rejected) {
    const {reply,recipient}=fixture(change)
    assert.equal(reply.available(state),undefined)
    assert.throws(()=>reply.quote(first,state,recipient),denied)
  }
  // 等号边界必须保留全部正文，不能因为移除小段文字才通过。
  const {reply,recipient}=fixture({question:'问',output:'答'.repeat(15999)})
  assert.deepEqual(JSON.parse(reply.quote(first,state,recipient).split('\n')[1]),{上一问:'问',上一答:'答'.repeat(15999)})
})

const start:AgentStart={kind:'start',project:'manager',role:'auto',engine:'',permission:'read',
  worktree:false,fresh:false,test:false,review:false,replyTo:first}

test('Windows 接着问只接受引用编号，不允许页面附送替代答案或和项目、参考资料、指定角色及路由混用',()=>{
  assert.deepEqual(agentCommand.parse(start),start)
  assert.doesNotThrow(()=>checkWindowsStart(start,'请再举例'))
  for(const extra of [{replyTo:'虚构非编号'},{replyTo:''},{answer:'页面替换'},{question:'页面夹带'}])
    assert.equal(agentCommand.safeParse({...start,...extra}).success,false)
  const conflicts:Partial<AgentStart>[]=[{project},{project:'draft'},{reference:project},{taskId:second},
    {fresh:true},{engine:'Codex'},{engine:'Antigravity'},{role:'review'},{role:'analysis'}]
  // 结构合法仍须核对业务组合。即使点名同一引擎也不能越过上一轮收件方约束。
  for(const change of conflicts) {
    const command={...start,...change}
    assert.equal(agentCommand.safeParse(command).success,true)
    assert.throws(()=>checkWindowsStart(command,'继续'),/接着问只能用于同一总管对话/)
  }
  assert.doesNotThrow(()=>checkWindowsStart({...start,replyTo:undefined,project,role:'review'},'普通项目审核'))
})

test('引用不能绕过原有工作树、编辑、本机路径与原生压缩限制',()=>{
  for(const change of [{tree:second},{worktree:true},{permission:'edit' as const}])
    assert.throws(()=>checkWindowsStart({...start,...change},'接着问'))
  for(const question of ['请读取 C:\\虚构\\目录',' /compact '])assert.throws(()=>checkWindowsStart(start,question))
})
