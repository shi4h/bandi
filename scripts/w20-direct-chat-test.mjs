import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {testArea} from './win-test-area.mjs'
import {directChat} from './w20-direct-chat.mjs'
import {directChatProof,directChatShots} from './w20-direct-chat-proof.mjs'
import {checkMeter} from './w20-direct-chat-scope.mjs'

const modes=['qchat-one','qchat-two']

/** 直接按观察顺序列出预期计量，故意让双名额的第二个任务先结束，个人清单仍需等第一项结束。 */
function sample(mode){
  const single=mode===modes[0],名额=single?1:2
  const order=single?'VVVVAVVVVAVVVVAVVVVA':'VVVVVVVVAAVVVVAVVVVA'
  const 实传=[...order].map((stage,i)=>({用途:stage==='V'?'verify':'ask',耗时毫秒:1+i,请求字节:17+i,
    响应字节:97+i,实报Token:i%2?null:i+1,费用:null}))
  const 相对时间=[
    {受理毫秒:0,确认毫秒:1,排队毫秒:2,预留毫秒:20,开始毫秒:24,结束毫秒:51},
    {受理毫秒:4,确认毫秒:5,排队毫秒:6,预留毫秒:single?52:25,开始毫秒:single?53:26,结束毫秒:single?61:36},
    {受理毫秒:8,确认毫秒:9,排队毫秒:10,预留毫秒:70,开始毫秒:71,结束毫秒:84}]
  const prefix='组合一-主聊'+(single?'一':'二')+'名额'
  const 截图=['等待-1440','核对-1280','重开-1024','原队列-1024'].map(text=>prefix+text+'.png')
  return {操作:'脚本代点',来源:'真实第三方 Codex',结果:{场景:'组合一',名额,入口:'主会话个人问答',任务数:3,普通问题:1,
    普通问题新增任务:0,独立核验次数:16,本题答复:4,任务核验前启动:0,队列尝试:3,个人尝试:1,普通问题队列记录:0,
    首组等待名额:true,均无前序:true,首组重叠:!single,三项归零后主聊:true,本题资料:0,本题记忆:0,
    主聊受理提示毫秒:5,主聊答复显示毫秒:201,主聊服务启动毫秒:null,含糊追问待指定:true,重开逐字一致:4,未自动补发:true,
    额外窗口:0,顺序:['登录','翻页','个人清单','主会话个人问答'],相对时间,截图,实传}}
}

/** 坏批即使只有最后一笔失败也不能计入前十九笔，错误只用固定短码。 */
function reject(mode,data){
  let n=0
  assert.throws(()=>directChatProof(mode,data,()=>{n++}),/^Error: DIRECT_CHAT_[A-Z_]+$/)
  assert.equal(n,0)
}

for(const mode of modes)test(mode+' 两档各三任务和一次主会话问答，核对齐全后逐笔汇总',()=>{
  const data=sample(mode),rows=[]
  directChatProof(mode,data,row=>rows.push(row))
  assert.deepEqual(rows,data.结果.实传)
  assert.equal(directChatShots[mode],data.结果.截图.map(name=>name.slice(0,-4)).join(' '))
  for(const other of [...modes,'qone','qtwo','qhead'].filter(m=>m!==mode))reject(other,data)
  for(const edit of [{来源:'原生客户端环回合成答复'},{操作:'本人点击'},{原稿:'虚构'}])reject(mode,{...data,...edit})
  for(const key of Object.keys(data.结果)){
    const next=sample(mode)
    delete next.结果[key]
    reject(mode,next)
  }
})

test('拒绝沿用四条队列、缺个人主聊、未选择原任务却追加及改动前三份任务',()=>{
  for(const mode of modes){
    const data=sample(mode)
    for(const edit of [{入口:'普通问题'},{任务数:4},{普通问题新增任务:1},{队列尝试:4},{个人尝试:0},
      {普通问题队列记录:1},{首组等待名额:false},{三项归零后主聊:false},{本题记忆:1},{本题资料:1},
      {主聊受理提示毫秒:-1},{主聊受理提示毫秒:208},{主聊服务启动毫秒:1},{含糊追问待指定:false},
      {重开逐字一致:3},{额外窗口:1},{未自动补发:false},{截图:data.结果.截图.toReversed()}])
      reject(mode,{...data,结果:{...data.结果,...edit}})
  }
})

test('真实启动须来自三张任务原卡，未预留、预留重叠但未启动重叠、错序和提早启动均拒绝',()=>{
  const invalid=[
    [0,0,{受理毫秒:1}],[0,0,{预留毫秒:9}],[0,0,{排队毫秒:0}],[0,1,{预留毫秒:38}],
    [0,2,{开始毫秒:null}],[1,1,{开始毫秒:51,结束毫秒:63}],[1,2,{预留毫秒:42}],
    [1,2,{结束毫秒:70}],[1,1,{账号:'虚构'}]]
  for(const [index,row,edit] of invalid){
    const mode=modes[index],data=sample(mode)
    Object.assign(data.结果.相对时间[row],edit)
    reject(mode,data)
  }
})

test('后三轮不能混入第二对队列问题、错误用途、未知费用改零、超额计量或机构字段',()=>{
  const mode=modes[1],data=sample(mode),rows=data.结果.实传
  const qtwo=[...rows.slice(0,10),...rows.slice(0,10)]
  for(const 实传 of [rows.slice(0,-1),[...rows,rows[19]],qtwo,Array(20)])
    reject(mode,{...data,结果:{...data.结果,实传}})
  for(const edit of [{费用:0},{实报Token:0},{耗时毫秒:1.5},{请求字节:65537},{响应字节:4194305},
    {用途:'verify'},{输入:'虚构正文'}]){
    const changed=sample(mode)
    Object.assign(changed.结果.实传[19],edit)
    reject(mode,changed)
  }
})

test('相同用途和计量数被重写也须识别，只能在本批原件追加个人实答',t=>{
  const {root:profile}=testArea(t,'win-report'),mode=modes[1],work={mode,ui:{profile}}
  const path=join(profile,'meter.jsonl')
  const lines=sample(mode).结果.实传.map(row=>JSON.stringify({stage:row.用途,elapsedMs:row.耗时毫秒,
    requestBytes:row.请求字节,responseBytes:row.响应字节,status:200,tokens:row.实报Token})+'\n')
  checkMeter(work,0)
  writeFileSync(path,lines.slice(0,15).join(''),{flag:'wx'})
  checkMeter(work,15)
  writeFileSync(path,lines.slice(15).join(''),{flag:'a'})
  checkMeter(work)
  writeFileSync(path,' ',{flag:'a'})
  assert.throws(()=>checkMeter(work),/DIRECT_CHAT_CHANGED/)
})

test('两档只允许既定实装角色，环回、旧目录及运行时替换在启动前终止',async t=>{
  const {root}=testArea(t,'win-report'),previous=process.env
  try{
    const parent=join(root,'bandi-w20-test_000'),output=join(parent,'shots')
    mkdirSync(output,{recursive:true})
    const keys=['home','python','node','cli','repo','binary']
    const paths=Object.fromEntries(keys.map(key=>[key,'X:\\虚构\\'+key]))
    const normal={...paths,scratch:'X:\\虚构\\bandi-questions-test_001'}
    const runtime=JSON.stringify(normal)
    process.env={TMP:parent,TEMP:parent,TMPDIR:parent,BANDI_W20_CANDIDATE:'1',BANDI_WIN_ACCEPTANCE:'installed',BANDI_CODEX_RUNTIME:runtime}
    let calls=0
    const launch=()=>{calls++;throw Error('不得启动实窗')}
    const run=change=>directChat({mode:modes[0],stage:'installed',runtime,output,launch,...change})
    for(const change of [{mode:'qtwo'},{stage:'stage'},{output:root},{runtime:'{}'}])
      await assert.rejects(run(change),/DIRECT_CHAT_/)
    // 只设本次测试进程虚构值，确认不是仅凭字符串非空就允许进入实际启动分支。
    process.env.BANDI_CODEX_RUNTIME=JSON.stringify({...normal,home:'X:\\虚构\\bandi-w20-loop-test_003'})
    await assert.rejects(run({runtime:process.env.BANDI_CODEX_RUNTIME}),/DIRECT_CHAT_RUNTIME/)
    process.env.BANDI_CODEX_RUNTIME=runtime
    writeFileSync(join(parent,'workspace-w20.json'),'虚构',{flag:'wx'})
    await assert.rejects(run({}),/DIRECT_CHAT_USED/)
    assert.equal(calls,0)
  }finally{process.env=previous}
})
