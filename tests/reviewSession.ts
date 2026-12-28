import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {exportExample,exportHeader,runExportChecks,runLoginChecks} from '../desktop/reviewChecks'
import {runReviewSession,verifyReviewReceipt,type ReviewInput,type ReviewFile} from '../desktop/reviewSession'

type ExportInput=Extract<ReviewInput,{kind:'export'}>
type LoginInput=Extract<ReviewInput,{kind:'login'}>

/** 只为纯函数测试构造虚构的服务归属；两仓基准和每份文件版本相互独立，无需创建或读取目录。 */
function binding(version:number){
  const sourceStamp=String(version).repeat(64)
  return {scopeId:randomUUID(),taskId:randomUUID(),developerId:randomUUID(),reviewerId:randomUUID(),
    planVersion:1,version,sourceStamp,testStamp:sourceStamp}
}

/** 主动运行样本检查后才构造收件。第二版可仅运行列检查，供验证“用例已补但尚未运行”的缺口。 */
function delivery(version=2,runEmpty=true):ExportInput{
  const files:ReviewFile[]=[
    {repo:'前端',base:'a'.repeat(40),name:'导出模板.csv',hash:'1'.repeat(64)},
    {repo:'服务',base:'b'.repeat(40),name:'字段约定.csv',hash:'2'.repeat(64)}
  ]
  const caseText=version>1?exportExample:undefined
  if(caseText)files.push({repo:'前端',base:files[0].base,name:'空房间号用例.csv',hash:'3'.repeat(64)})
  // 固定明细与未来的真实服务构造保持相同形状，单测不会借审批名义执行任何程序。
  const test=runExportChecks(exportHeader,runEmpty?caseText:undefined)
  const patch='@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话'
  return {...binding(version),kind:'export',files,patch,agreement:exportHeader,test,...(caseText?{caseText}:{})}
}

test('REVIEW-01 同一输入的独立复核取得不同会话与回执，收件快照不共享引用',()=>{
  const data=delivery(),saved=structuredClone(data)
  const first=runReviewSession(data),next=runReviewSession(data)
  assert.deepEqual(data,saved)
  assert.equal(first.inputStamp,next.inputStamp)
  assert.equal(new Set([first.sessionId,next.sessionId,first.receiptId,next.receiptId,data.test.attemptId]).size,5)
  // 文件实际位置、测试和版本都可追溯，完整虚构数据行无需写入复核摘要。
  assert.ok(first.passed&&verifyReviewReceipt(data,JSON.parse(JSON.stringify(first))))
  for(const file of data.files)assert.ok(first.seen.some(line=>line.includes(file.name)&&line.includes(file.base.slice(0,10))))
  assert.ok(!JSON.stringify(first).includes('小禾'))
  assert.match(first.unverified.join(''),/未运行实际导出程序/)
  // 输入事后改变不能继续使用原回执，另一会话的结果也不受本次修改影响。
  data.files[0].hash='a'.repeat(64)
  first.seen[0]='替换摘要'
  assert.equal(verifyReviewReceipt(data,next),false)
  assert.equal(verifyReviewReceipt(saved,first),false)
  assert.equal(verifyReviewReceipt(saved,next),true)
})

test('REVIEW-01 首版映射固定命令观察，重新载入首版可用内存单项检查，均不能替代新版补测',()=>{
  const first=delivery(1)
  const local=runReviewSession(first)
  assert.ok(local.passed&&local.unverified.some(item=>item.includes('空房间号')))
  // 这里只验证已批准命令的映射契约。真实命令回执由独立审批联测提供，本测试从不模拟一次启动计数。
  const mapped:ExportInput={...first,test:{...first.test,source:'approved'}}
  const previous=runReviewSession(mapped)
  assert.ok(verifyReviewReceipt(mapped,previous))
  assert.ok(!verifyReviewReceipt(first,previous))
  const next=delivery(2,false)
  // 第二版已收到完整用例但本版只跑了列顺序。两种来源的首版回执均不能补齐第二项。
  assert.equal(runReviewSession(next).passed,false)
  assert.equal(verifyReviewReceipt(next,previous),false)
  next.test=mapped.test
  assert.equal(runReviewSession(next).passed,false)
  next.test=runExportChecks(exportHeader,exportExample)
  assert.ok(verifyReviewReceipt(next,runReviewSession(next)))
})

test('REVIEW-01 白名单逐层拒绝额外字段、目录、开发私聊、旧许可及自由回显',()=>{
  const data=delivery()
  const invalid=[
    {...data,chat:'虚构开发私聊'}, {...data,approvalId:randomUUID()}, {...data,turnId:randomUUID()},
    {...data,patch:data.patch+'\n+另一行'}, {...data,caseText:exportExample+'另一项\n'},
    {...data,files:data.files.map(row=>({...row,path:'虚构目录'}))},
    {...data,test:{...data.test,command:'虚构命令'}},
    {...data,test:{...data.test,checks:data.test.checks.map(row=>({...row,observed:'虚构私聊'}))}}
  ]
  for(const input of invalid)assert.throws(()=>runReviewSession(input),/^Error: INVALID_REQUEST$/)
})

test('REVIEW-01 跨仓替换、基准不明、同人自审、未完成或错版测试均不得交接',()=>{
  const data=delivery()
  assert.throws(()=>runReviewSession({...data,developerId:data.reviewerId}),/SCOPE_DENIED/)
  assert.throws(()=>runReviewSession({...data,testStamp:'b'.repeat(64)}),/REVISION_CONFLICT/)
  assert.throws(()=>runReviewSession({...data,test:{...data.test,finishedAt:'2001-01-01T00:00:00Z'}}),/REVISION_CONFLICT/)
  // 两个仓可以有相同文件名，但空值用例必须来自同一前端版本，不能让服务仓或不同基线补齐。
  const [front,back,sample]=data.files
  for(const files of [[front,front,sample],[front,back,{...sample,base:back.base}],[front,back,{...sample,repo:back.repo}]])
    assert.throws(()=>runReviewSession({...data,files}),/SCOPE_DENIED|REVISION_CONFLICT/)
})

test('REVIEW-01 同版不同任务、角色、基准、测试尝试和重复检查均不能复用收件结论',()=>{
  const data=delivery()
  const receipt=runReviewSession(data)
  const {test}=data
  for(const field of ['scopeId','taskId','developerId','reviewerId'])
    assert.equal(verifyReviewReceipt({...data,[field]:randomUUID()},receipt),false)
  // 保持表头、目录名和测试结果全部相同，单独换掉一个归属条件即要求重新核对。
  assert.equal(verifyReviewReceipt({...data,planVersion:2},receipt),false)
  assert.equal(verifyReviewReceipt({...data,version:3},receipt),false)
  assert.equal(verifyReviewReceipt({...data,test:{...test,attemptId:randomUUID()}},receipt),false)
  assert.equal(verifyReviewReceipt(data,{...receipt,sessionId:randomUUID()}),false)
  assert.equal(verifyReviewReceipt(data,{...receipt,receiptId:randomUUID()}),false)
  // 即使收件声称全部通过，错误观察和重复项都要按明确的期望拒绝。
  const old=runExportChecks('姓名,电话,房间',exportExample)
  assert.equal(runReviewSession({...data,test:{...old,checks:old.checks.map(row=>({...row,passed:true}))}}).passed,false)
  assert.equal(runReviewSession({...data,test:{...test,checks:[test.checks[0],test.checks[0]]}}).passed,false)
})

test('REVIEW-01 同一任务的十分钟旧观察不得证明五分钟，始终列明真实短信未验证',()=>{
  const prior:LoginInput={...binding(1),kind:'login',minutes:10,test:runLoginChecks(10)}
  const old=runReviewSession(prior)
  const next:LoginInput={...prior,minutes:5,planVersion:2,version:2,sourceStamp:'2'.repeat(64),testStamp:'2'.repeat(64)}
  // 即使把旧版各条“通过”挪到新的测试摘要，实际经过秒数也与本轮要求不一致。
  const mismatched=runReviewSession(next)
  assert.equal(mismatched.passed,false)
  assert.equal(verifyReviewReceipt(next,mismatched),false)
  assert.equal(verifyReviewReceipt(next,old),false)
  next.test=runLoginChecks(5)
  const result=runReviewSession(next)
  assert.ok(verifyReviewReceipt(prior,old)&&verifyReviewReceipt(next,result))
  assert.match(result.unverified.join(''),/未验证真实短信/)
  assert.match(result.conclusion,/5 分钟/)
  assert.ok(result.seen.some(row=>row.includes('项目默认 10 分钟')))
})
