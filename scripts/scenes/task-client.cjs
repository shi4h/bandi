// 仅供离线实窗。模型 ID 来自角色设置，独立记录每次真正收到的 turn/start。
const {appendFileSync,existsSync,readFileSync,watch,writeFileSync}=require('node:fs')
const {join}=require('node:path')
const {homedir}=require('node:os')
const {createInterface}=require('node:readline')
const assert=require('node:assert/strict')
const root=homedir()
assert.equal(__dirname,join(root,'.local/bin'))
if(process.argv.includes('--version')) {
  console.log('1.0.0')
  process.exit(0)
}
assert.equal(process.cwd(),join(root,'demo'))
const scene=readFileSync(join(root,'scene'),'utf8')
const log=join(root,'calls')
const send=frame=>console.log(JSON.stringify(frame))
const turn={id:'turn'}
const ids={threadId:'thread',turnId:turn.id}
let role
function complete(text) {
  send({method:'item/completed',params:{...ids,item:{type:'agentMessage',id:'reply',phase:'final_answer',text}}})
  send({method:'turn/completed',params:{...ids,turn:{...turn,status:'completed'}}})
}

// 受托回合以一次性审批、实际文件和测试进程退出码提供同版证据。
let approved
function delegatedStep(count) {
  const cwd=process.cwd()
  const writing=role==='development'
  const id='operation'
  const item=writing?{type:'fileChange',id,changes:[{path:'app.ts',kind:{type:'update'},diff:'增加第 '+count+' 次改动'}]}:
    {type:'commandExecution',id,cwd,command:'node --test login.test.mjs'}
  approved=()=>{
    const {execFileSync,spawnSync}=require('node:child_process')
    if(writing) {
      writeFileSync('app.ts','// 校验版本 '+count+'\n')
      const diff=execFileSync('/usr/bin/git',['diff','--','app.ts'],{encoding:'utf8'})
      send({method:'turn/diff/updated',params:{...ids,diff}})
      send({method:'item/completed',params:{...ids,item:{...item,status:'completed'}}})
      return complete('离线开发回执 '+count)
    }
    const result=spawnSync(process.execPath,['--test','login.test.mjs'],{encoding:'utf8'})
    assert.equal(result.status,1)
    assert.match(result.stdout,/ERR_ASSERTION/)
    send({method:'item/completed',params:{...ids,item:{...item,status:'failed',exitCode:result.status,aggregatedOutput:result.stdout}}})
    complete('[FAIL]\nv1-24 '+(count===1?'上轮旧意见':'本轮测试缺项'))
  }
  send({method:'item/started',params:{...ids,item}})
  send({method:'item/'+item.type+'/requestApproval',id:'approve',params:{...ids,itemId:id,...(!writing&&{cwd,command:item.command})}})
}

function receive(params) {
  appendFileSync(log,JSON.stringify({role,approval:params.approvalPolicy,sandbox:params.sandboxPolicy})+'\n')
  const calls=readFileSync(log,'utf8').trim().split('\n').map(JSON.parse)
  const count=calls.filter(row=>row.role===role).length
  if(scene==='lost')return process.exit(0)
  if(scene==='pause')return
  if(role==='analysis')return complete(JSON.stringify({goal:'离线检查登录入口',scope:'登录页',logic:'核对输入',
    acceptance:Array.from({length:24},(_,i)=>'原验收条件 '+(i+1)).join('\n')}))
  if(scene==='delegated'&&(role==='test'||count===1))return delegatedStep(count)
  if(role==='development') {
    if(count===1)return complete('离线开发回执')
    // 等实窗核对自动返修期间的三个入口，再允许测试、审核回执到达。
    const gate=join(root,'release')
    const watcher=watch(root,release)
    function release() {
      if(!existsSync(gate))return
      watcher.close()
      if(scene==='delegated')return delegatedStep(count)
      complete('离线返修回执')
    }
    release()
    return
  }
  assert.ok(['test','review'].includes(role))
  if(count===1)return complete('[FAIL]\n上轮旧意见')
  complete('[FAIL]\n'+(role==='test'?'本轮测试缺项':'本轮审核否决'))
}

createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params,result}=JSON.parse(line)
  if(id==='approve') {
    assert.equal(result.decision,'accept')
    return approved()
  }
  const reply=result=>send({id,result})
  if(method==='initialize')return reply({userAgent:'oncue/1.0.0'})
  if(method==='initialized')return
  if(method==='config/read')return reply({config:{}})
  if(method==='thread/start'||method==='thread/resume') {
    role=params.model
    return reply({modelProvider:'offline',thread:{id:'thread',modelProvider:'offline',turns:[]},cwd:params.cwd,
      model:role,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly',networkAccess:false}})
  }
  if(method==='turn/start') {
    reply({turn})
    receive(params)
    return
  }
  if(method==='turn/interrupt') {
    reply({})
    send({method:'turn/completed',params:{...ids,turn:{...turn,status:'interrupted'}}})
    return
  }
  throw Error('意外调用 '+method)
})
