import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {OrganizationService} from '../desktop/organization'
import {initializeOrg} from '../desktop/orgRecords'
import type {OrgAnswer} from '../shared/org'
import type {PlanCommand} from '../shared/plan'
import {PlanRequests} from '../src/planRequest'

type Query=NonNullable<Window['organization']>
type Batch=Extract<PlanCommand,{kind:'batch'}>

/** 单一虚构片段只指定本次生成的本地范围，用于区分同文重试与不同范围的新请求。 */
function batch(scopeId:string=randomUUID()):Batch{
  return {kind:'batch',message:'核对虚构图标',items:[{index:0,scopeId}]}
}

test('PLAN-01 写入后回执丢失，用户重查时只回原草案，完成后同文可另建新批',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec("BEGIN;CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER);INSERT INTO bots VALUES('research','资料 Bot',1)")
  const personal=randomUUID()
  initializeOrg(db,personal)
  db.exec('COMMIT')
  // 首次仍让服务完成本地提交，只在向窗口交回结果时故意断开。
  const service=new OrganizationService(db),requests=new PlanRequests(),command=batch(personal)
  const receipts:OrgAnswer[]=[]
  const query:Query=async action=>{
    const receipt=service.handle(action)
    receipts.push(receipt)
    if(receipts.length===1)throw Error('虚构断开')
    return receipt
  }
  await assert.rejects(requests.send(command,query),/OUTCOME_UNKNOWN/)
  assert.equal(receipts.length,1)
  assert.equal(receipts[0].plan?.draftIds?.length,1)
  // 重挂后的新对象和两端空白不改变服务的意图，同一轮双击也只进行一次复查。
  const retry:Batch={message:' '+command.message+' ',items:command.items,kind:'batch'}
  const answers=await Promise.all([requests.send(retry,query),requests.send(command,query)])
  assert.equal(receipts.length,2)
  assert.deepEqual(answers,[receipts[0],receipts[0]])
  assert.equal(db.prepare('SELECT count(*) AS n FROM plan_drafts').get()?.n,1)
  // 用户已拿到确定结果，此时相同正文可发起下一批，不能无限复查旧结果。
  const next=await requests.send(command,query)
  assert.notEqual(next.requestId,receipts[0].requestId)
  assert.notDeepEqual(next.plan?.draftIds,receipts[0].plan?.draftIds)
  assert.equal(db.prepare('SELECT count(*) AS n FROM plan_batches').get()?.n,2)
})

test('PLAN-01 错号拒绝、空答复和未知错误不能释放原号，明确拒绝后重试另取编号',async()=>{
  const requests=new PlanRequests(),command=batch(),ids:string[]=[]
  // 即使错号带有可信业务拒绝，也不能借此释放本次用户选择。
  const query:Query=async({requestId})=>{
    ids.push(requestId)
    switch(ids.length){
      case 1:return {requestId:randomUUID(),error:'SCOPE_DENIED'}
      case 2:return {requestId:randomUUID(),plan:{notice:'已保存'}}
      case 3:return {requestId,plan:{}}
      case 4:return {requestId,error:'UNAVAILABLE'}
      case 5:return {requestId,error:'OUTCOME_UNKNOWN'}
      case 6:return {requestId,error:'REVISION_CONFLICT'}
      default:return {requestId,plan:{problem:'原范围已失效'}}
    }
  }
  for(let i=0;i<4;i++)await assert.rejects(requests.send(command,query),/OUTCOME_UNKNOWN/)
  assert.equal((await requests.send(command,query)).error,'OUTCOME_UNKNOWN')
  assert.equal((await requests.send(command,query)).error,'REVISION_CONFLICT')
  assert.equal(new Set(ids).size,1)
  // 服务明确返回的业务问题由用户纠正，不能把原编号继续用在新的一轮。
  assert.ok((await requests.send(command,query)).plan?.problem)
  assert.ok((await requests.send(command,query)).plan?.problem)
  assert.equal(new Set(ids).size,3)
})

test('PLAN-01 超时后没有后台补发，迟到答复不能清除后来一轮尚未核实的编号',async()=>{
  const requests=new PlanRequests(15),command=batch(),ids:string[]=[]
  let late!:()=>void
  const query:Query=async({requestId})=>{
    ids.push(requestId)
    if(ids.length===1)return new Promise<OrgAnswer>(resolve=>{
      late=()=>resolve({requestId,plan:{notice:'第一轮迟到'}})
    })
    if(ids.length===3)throw Error('新一轮断开')
    return {requestId,plan:{notice:'已核实'}}
  }
  await assert.rejects(requests.send(command,query),/OUTCOME_UNKNOWN/)
  await new Promise(resolve=>setTimeout(resolve,35))
  assert.equal(ids.length,1)
  assert.ok((await requests.send(command,query)).plan?.notice)
  // 已成功完成首轮，再模拟新一批丢失，然后让第一批的旧答复到达。
  await assert.rejects(requests.send(command,query),/OUTCOME_UNKNOWN/)
  late()
  await requests.send(command,query)
  assert.equal(ids[0],ids[1])
  assert.notEqual(ids[1],ids[2])
  assert.equal(ids[2],ids[3])
})

test('PLAN-01 多个未核实意图按窗口、范围、版本和核对号隔离，改动不影响原请求',async()=>{
  const one=new PlanRequests(),two=new PlanRequests(),original=batch()
  const edit:Extract<PlanCommand,{kind:'edit'}>={kind:'edit',sessionId:randomUUID(),scopeId:randomUUID(),
    draftId:randomUUID(),revision:1,baseVersion:1,edit:{kind:'confirm',reviewId:randomUUID()}}
  const ids:string[]=[]
  const offline:Query=async({requestId})=>{ids.push(requestId);throw Error('仅模拟')}
  // 调用后原组件可能直接改动表单；正在等待的命令始终以点击时的内容为准。
  const mutable=structuredClone(original)
  const first=one.send(mutable,offline)
  mutable.items[0].scopeId=randomUUID()
  await assert.rejects(first,/OUTCOME_UNKNOWN/)
  await assert.rejects(two.send(original,offline),/OUTCOME_UNKNOWN/)
  await assert.rejects(one.send(mutable,offline),/OUTCOME_UNKNOWN/)
  // 同一任务若修订或核对号有变化，就是新的决定，不可复用原确认号对应的请求。
  await assert.rejects(one.send(edit,offline),/OUTCOME_UNKNOWN/)
  await assert.rejects(one.send({...edit,revision:2},offline),/OUTCOME_UNKNOWN/)
  await assert.rejects(one.send({...edit,edit:{kind:'confirm',reviewId:randomUUID()}},offline),/OUTCOME_UNKNOWN/)
  assert.equal(new Set(ids).size,6)
  const accepted:Query=async({requestId})=>({requestId,plan:{notice:'已保存'}})
  assert.equal((await one.send(original,accepted)).requestId,ids[0])
  assert.equal((await one.send(edit,accepted)).requestId,ids[3])
})
