import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {queryJobPage} from '../desktop/agentHistory'
import type {AgentTask,Job} from '../shared/agent'

function setupDb() {
  const db=new DatabaseSync(':memory:')
  db.exec(`ATTACH DATABASE ':memory:' AS local_projects;
    CREATE TABLE local_projects.folders(scope TEXT NOT NULL,chat TEXT NOT NULL,path TEXT,identity TEXT);
    CREATE TABLE local_projects.jobs(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,scope TEXT NOT NULL,project TEXT NOT NULL,body TEXT NOT NULL,running INTEGER NOT NULL);`)
  const scope=randomUUID(),home=randomUUID(),projA=randomUUID(),projB=randomUUID()
  db.prepare('INSERT INTO local_projects.folders VALUES(?,?,?,?)').run(scope,projA,'/demo/a','id-a')
  db.prepare('INSERT INTO local_projects.folders VALUES(?,?,?,?)').run(scope,projB,'/demo/b','id-b')
  return {db,scope,home,projA,projB}
}

function makeJob(overrides:Partial<Job>&{id:string;project:string;origin:string}):Job {
  return {
    name:'demo',created:1000,question:'默认问题',role:'主力开发',engine:'Codex',model:'',
    state:'ended',phase:'完成',output:'正常结果',steps:[],diff:'',approvals:[],tokens:0,cwd:'/demo',
    ...overrides
  }
}

test('历史真查询 · 按项目过滤突破前 15 条窗口限制',()=>{
  const {db,scope,home,projA,projB}=setupDb()
  const insert=db.prepare('INSERT INTO local_projects.jobs(seq,id,scope,project,body,running) VALUES(?,?,?,?,?,0)')
  const oldJob=makeJob({id:randomUUID(),project:projB,origin:home,name:'projB',question:'上周的支付退款接口修复',output:'已修复退款幂等'})
  insert.run(1,oldJob.id,scope,projB,JSON.stringify(oldJob))
  for(let i=2;i<=20;i++) {
    const job=makeJob({id:randomUUID(),project:projA,origin:home,name:'projA',question:'日常任务 '+i})
    insert.run(i,job.id,scope,projA,JSON.stringify(job))
  }
  const allRecent=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true},active:new Map(),redact:j=>j})
  assert.equal(allRecent.jobs.length,15)
  assert.equal(allRecent.jobs.some(j=>j.id===oldJob.id),false)

  const byProject=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true,project:projB},active:new Map(),redact:j=>j})
  assert.equal(byProject.jobs.length,1)
  assert.equal(byProject.jobs[0].id,oldJob.id)
})

test('历史真查询 · 支持关键词搜索、状态筛选并严格阻止敏感凭据侧信道匹配',()=>{
  const {db,scope,home,projA}=setupDb()
  const insert=db.prepare('INSERT INTO local_projects.jobs(seq,id,scope,project,body,running) VALUES(?,?,?,?,?,0)')
  const secretJob=makeJob({
    id:randomUUID(),project:projA,origin:home,state:'failed',
    question:'排查登录失败 password=TopSecretValue999',
    output:'收到错误响应 Bearer sk-super-secret-token-123456',
    error:'鉴权失败'
  })
  const okJob=makeJob({
    id:randomUUID(),project:projA,origin:home,state:'ended',
    question:'补充餐后评价门店链接',output:'已完成门店链接配置'
  })
  insert.run(1,secretJob.id,scope,projA,JSON.stringify(secretJob))
  insert.run(2,okJob.id,scope,projA,JSON.stringify(okJob))

  const leak1=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true,query:'TopSecretValue999'},active:new Map(),redact:j=>j})
  assert.equal(leak1.jobs.length,0)
  const leak2=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true,query:'sk-super-secret'},active:new Map(),redact:j=>j})
  assert.equal(leak2.jobs.length,0)

  const hit=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true,query:'门店链接'},active:new Map(),redact:j=>j})
  assert.deepEqual(hit.jobs.map(j=>j.id),[okJob.id])

  const failedOnly=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true,status:'failed'},active:new Map(),redact:j=>j})
  assert.deepEqual(failedOnly.jobs.map(j=>j.id),[secretJob.id])
})

test('历史真查询 · 支持按任务业务标题匹配且分页游标连续',()=>{
  const {db,scope,home,projA}=setupDb()
  const insert=db.prepare('INSERT INTO local_projects.jobs(seq,id,scope,project,body,running) VALUES(?,?,?,?,?,0)')
  const taskId=randomUUID()
  const jobIds:string[]=[]
  for(let i=1;i<=18;i++) {
    const id=randomUUID()
    jobIds.push(id)
    const job=makeJob({id,taskId:i===1?taskId:undefined,project:projA,origin:home,question:'回合 '+i,output:'含关键字 alpha'})
    insert.run(i,id,scope,projA,JSON.stringify(job))
  }
  const tasks:AgentTask[]=[{id:taskId,project:projA,title:'原始口语',displayTitle:'实现手机验证码登录',latest:jobIds[0],rounds:1,status:'已完成',phase:'完成',closed:true}]
  const byTitle=queryJobPage({db,scope,chatId:home,stateProject:false,tasks,cmd:{kind:'list',history:true,query:'手机验证码'},active:new Map(),redact:j=>j})
  assert.deepEqual(byTitle.jobs.map(j=>j.id),[jobIds[0]])

  const page1=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true,query:'alpha'},active:new Map(),redact:j=>j})
  assert.equal(page1.jobs.length,15)
  assert.equal(page1.older,4)
  const page2=queryJobPage({db,scope,chatId:home,stateProject:false,cmd:{kind:'list',history:true,query:'alpha',before:page1.older},active:new Map(),redact:j=>j})
  assert.equal(page2.jobs.length,3)
  assert.equal(page2.older,undefined)
})
