import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {runInNewContext} from 'node:vm'
import {join} from 'node:path'
import {checkOrder,snapshot} from './w20-rule-order-watch.mjs'
import {ruleOrderDigest,ruleOrderProof} from './w20-rule-order.mjs'

/** 仅使用虚构的两组计量和固定界面报告。未知 Token 与已知计数并存，不能在复查中被补零。 */
function sample(){
  const 实传=Array.from({length:10},(_,i)=>({用途:i%5===4?'ask':'verify',请求字节:101+i,
    响应字节:200+i,耗时毫秒:i,费用:null,实报Token:i%2===0?null:4}))
  const 操作='脚本代点',来源='真实第三方 Codex'
  const report={操作,来源,主窗新增:0,项目规则分钟:10,本次分钟:5,后续分钟:10,后续引用:'本机核对后逐字选用',
    步骤引擎:['Codex','Codex'],任职默认:'Codex',独立已确认计划:2,项目调度:2,独立核验次数:8,本题答复:2,
    自动补发:0,截图:['组合五-核对两项-1440.png','组合五-本次答复-1280.png','组合五-下次答复-1024.png'],实传}
  // 顺序独立于驱动构造，避免把驱动缺陷复制到预期。
  const data={候选:7,场景:'qrule',操作,来源,计量摘要:ruleOrderDigest(实传),已确认计划:[1,1,2,2,2],
    已签收答复:[0,1,1,2,2],实传累计:[0,5,5,10,10],首单签收后再拟定:true,首单结算早于第二单确认:true,
    同一任职规则分钟:10,显式逐字选用:1,本次例外分钟:5,后续分钟:10,确认前规则对照:2,输入答复逐字回查:2,
    同窗重载:1,重载新增计量:0,重载残留草稿:0}
  return {data,report}
}

test('同一份原报告与顺序旁证核对，增发、旧版、多余字段、先拟两份均拒绝',()=>{
  const {data,report}=sample()
  assert.equal(ruleOrderProof('qrule',data,report),true)
  // 计量和时序相同也必须分别签发，不能改写旧版或接受自称的后续版本。
  assert.equal(ruleOrderProof('qrule',{...data,候选:8},report,8),true)
  for(const [候选,version] of [[8,7],[7,8],[9,9],['8','8']])
    assert.throws(()=>ruleOrderProof('qrule',{...data,候选},report,version),/RULE_ORDER_PROOF/)
  for(const change of [{候选:6},{已确认计划:[2,2,2,2,2]},{首单签收后再拟定:false},{重载新增计量:1},
    {重载残留草稿:1},{同窗重载:0},{首单结算早于第二单确认:false},{正文:'不可携带'}])
    assert.throws(()=>ruleOrderProof('qrule',{...data,...change},report),/RULE_ORDER_PROOF/)
  // 即使传输序列完全一致，来源、项目规则及截图对不上也不许入档。
  for(const change of [{操作:'本人'},{来源:'环回'},{项目规则分钟:5},{自动补发:1},{截图:[...report.截图].reverse()}])
    assert.throws(()=>ruleOrderProof('qrule',data,{...report,...change}),/RULE_ORDER_PROOF/)
  assert.throws(()=>ruleOrderProof('rules',data,report),/RULE_ORDER_PROOF/)
})

test('逐笔绑定原件计量，不将未知当已知，不接受替换题序与错批',()=>{
  for(const change of [{用途:'ask'},{实报Token:0},{实报Token:1},{请求字节:0},{响应字节:4},{耗时毫秒:-1},{费用:0},{多余:1}]){
    const {data,report}=sample()
    Object.assign(report.实传[0],change)
    assert.throws(()=>ruleOrderProof('qrule',data,report),/RULE_ORDER_PROOF/)
  }
  const {report}=sample()
  assert.throws(()=>ruleOrderDigest(report.实传.slice(0,-1)),/RULE_ORDER_PROOF/)
  assert.throws(()=>ruleOrderDigest([...report.实传,...report.实传]),/RULE_ORDER_PROOF/)
})

test('运行中的五个核对点不能跳步、换任期、事后新增计量或重写首张回执',()=>{
  const {report:{实传}}=sample(),prior=[]
  for(const [plans,received] of [[1,0],[1,1],[2,1],[2,2],[2,2]]){
    const entry={owner:'a'.repeat(64),plans,received,before:plans===2,rows:实传.slice(0,5*received)}
    assert.throws(()=>checkOrder(prior,{...entry,plans:plans+1}),/RULE_ORDER_PHASE/)
    assert.throws(()=>checkOrder(prior,{...entry,before:!entry.before}),/RULE_ORDER_PHASE/)
    if(prior.length)assert.throws(()=>checkOrder(prior,{...entry,owner:'b'.repeat(64)}),/RULE_ORDER_CHANGED/)
    // 原先未上报的数量在下一个节点突然变为正数仍是原件不一致。
    if(prior.length>=2)assert.throws(()=>checkOrder(prior,{...entry,rows:[{...实传[0],实报Token:5},...entry.rows.slice(1)]}),/RULE_ORDER_CHANGED/)
    checkOrder(prior,entry)
    prior.push(entry)
  }
  assert.throws(()=>checkOrder(prior,prior.at(-1)),/RULE_ORDER_PHASE/)
})

/** 建立只存在于内存中的单项目原件，用真正的 SQL 复核关联。用不到工作区路径，也绝不构造桌面应用。 */
function seed(db){
  db.exec("PRAGMA application_id=0x42445233; PRAGMA user_version=1;"+
    "CREATE TABLE org_scopes(id,leadId,leadRevision,kind,name); INSERT INTO org_scopes VALUES(1,2,1,'project','样例');"+
    "CREATE TABLE org_posts(scope,id,engine,active); INSERT INTO org_posts VALUES(1,2,'Codex',1);"+
    "CREATE TABLE org_rules(scope,postId,id,body,revoked); INSERT INTO org_rules VALUES(1,2,3,'默认十分钟',NULL);"+
    "CREATE TABLE plan_versions(scope,taskId,confirmedAt,review,version,draftId); CREATE TABLE plan_drafts(scope,draftId,status,form);"+
    "CREATE TABLE queue_items(scope,taskId,id,lane,body,source,state,attemptId); CREATE TABLE queue_attempts(itemId,id,state,startedAt,endedAt);"+
    "CREATE TABLE queue_budgets(scope,taskId,revision,amount,ceiling); CREATE TABLE queue_calls(attemptId,taskId,scope,sessionId,state);"+
    "CREATE TABLE queue_read_answers(attemptId,text); CREATE TABLE attempts(id)")
  // 首单五分钟已签收，第二单十分钟只确认并追加一份额度。
  for(const id of [1,2]){
    const input=id===1?'五':'十',form={steps:[{input,postId:2,override:'',resourceIds:[]}]}
    const source={taskId:id,scope:1,postId:2,engine:'Codex',input,paths:[]}
    db.prepare('INSERT INTO plan_versions VALUES(1,?,?,?,1,?)').run(id,'2026-01-0'+id,JSON.stringify({snapshot:{form}}),id)
    db.prepare("INSERT INTO plan_drafts VALUES(1,?,'confirmed',?)").run(id,JSON.stringify(form))
    db.prepare('INSERT INTO queue_items VALUES(1,?,?,4,?,?,?,?)').run(id,id,input,JSON.stringify(source),id===1?'done':'queued',id===1?5:null)
    db.prepare('INSERT INTO queue_budgets VALUES(1,?,1,1,1)').run(id)
  }
  db.exec("INSERT INTO queue_attempts VALUES(1,5,'done','2026-01-01T01:00:00Z','2026-01-01T01:01:00Z');"+
    "INSERT INTO queue_calls VALUES(5,1,1,4,'ended'); INSERT INTO queue_read_answers VALUES(5,'答五')")
}

/** 将主进程只读函数放在独立上下文。只映射本测试内存句柄，拒绝任何实际文件访问或跨测试改写。 */
function memory(change=''){
  const db=new DatabaseSync(':memory:')
  try{
    seed(db)
    if(change)db.exec(change)
    const profile='虚构',database=join(profile,'bandi-p3-review.sqlite')
    const params={profile,database,project:'样例',rule:'默认十分钟',tasks:[{id:1,question:'五'},{id:2,question:'十'}],answers:['答五']}
    // 仅定义内存工厂，确保生产函数仍以只读且不开扩展的方式连接。
    class Memory{
      constructor(name,options){
        assert.ok(name===database&&options.readOnly===true&&options.allowExtension===false)
        return {prepare:db.prepare.bind(db),exec:db.exec.bind(db),close(){}}
      }
    }
    const runtime={getBuiltinModule:key=>key==='node:sqlite'?{DatabaseSync:Memory}:process.getBuiltinModule(key)}
    const app={getPath:()=>profile,isPackaged:true}
    return runInNewContext('('+snapshot.toString()+')({app},params)',{process:runtime,app,params})
  }finally{db.close()}
}

test('纯内存原件严格校验答复、同次额度、输入、确认先后和是否提前起草',()=>{
  const facts=memory()
  assert.ok(facts.plans===2&&facts.received===1&&facts.before)
  assert.equal(memory("UPDATE plan_versions SET confirmedAt='2026-01-01' WHERE taskId=2").before,false)
  assert.throws(()=>memory("INSERT INTO plan_drafts VALUES(1,9,'open',NULL)"),/RULE_ORDER_COUNTS/)
  assert.throws(()=>memory('UPDATE queue_budgets SET amount=2'),/RULE_ORDER_BINDING/)
  assert.throws(()=>memory("UPDATE queue_items SET body='偷换'"),/RULE_ORDER_INPUT/)
  assert.throws(()=>memory("UPDATE queue_read_answers SET text='答十'"),/RULE_ORDER_RECEIPT/)
  assert.throws(()=>memory("UPDATE queue_calls SET state='held'"),/RULE_ORDER_RECEIPT/)
  assert.throws(()=>memory("UPDATE queue_items SET state='claimed' WHERE taskId=2"),/RULE_ORDER_EARLY/)
})
