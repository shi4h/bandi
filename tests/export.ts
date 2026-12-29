import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {Channel} from '../desktop/channel'
import {inspectTask} from '../desktop/dispatch'
import {submitDocument} from '../desktop/document'
import {Records} from '../desktop/records'
import {finish,report,setup} from './documentFixture'

type Data=ReturnType<typeof setup>

/** 只注入当前虚构任务的模拟资格，任何意外启动都会直接报错。每个窗口都有独立视图号。 */
function connect(data:Data,options:{other?:boolean;normal?:boolean;reopen?:boolean}={}) {
  const records=options.reopen?new Records(data.root):data.records
  const api=new Channel(records,undefined,options.normal?undefined:{
    target:()=>data.claim.target,simulate:async()=>{throw Error('交付不应重启尝试')}
  })
  const address=options.other?data.other:data.address
  const view={...address,viewId:randomUUID(),revision:records.locate(address).revision}
  const subscribe={...view,op:'view.subscribe',requestId:randomUUID()}
  assert.equal(api.handle(subscribe).viewId,view.viewId)
  return {api,view,records,subscribe}
}

/** 每例通过既有虚构问答和任务尝试生成首版，不用预填验收记录替代用户决定。 */
async function published(t:TestContext,accept=true) {
  const data=setup(t)
  await finish(data)
  const {address,confirmationId,records,root}=data
  const {version,deliveryId,digest}=submitDocument(records,address,confirmationId)
  const {api,view,subscribe}=connect(data)
  t.after(()=>api.close())
  // 同一操作只绑定实际展示的那一版。其他属性一律由本地服务复查。
  const observed={...view,confirmationId,version,deliveryId,digest}
  const action={...observed,op:'task.accept',requestId:randomUUID()}
  const path=join(root,'虚构周报.md')
  if (accept) assert.equal(api.handle(action).status?.work?.review?.accepted,true)
  return {...data,api,subscribe,view,observed,action,path}
}

type Sample=Awaited<ReturnType<typeof published>>

/** 使用宿主路径取得一次性核对号。返回确认意图只含摘要、版本和标识，不能指定输出路径。 */
function ticket({observed,api,path}:Pick<Sample,'observed'|'api'|'path'>) {
  const response=api.handle({...observed,op:'task.exportPrepare',requestId:randomUUID()},[path])
  assert.ok(response.preview,response.error)
  const {exportId,bytes,digest,version}=response.preview
  assert.equal(bytes,Buffer.byteLength(report,'utf8'))
  assert.equal(digest,observed.digest)
  assert.equal(version,observed.version)
  assert.equal(response.preview.path,path)
  return {preview:response.preview,confirm:{...observed,op:'task.exportConfirm',requestId:randomUUID(),exportId}}
}

/** 对照同一任务、原聊天与记忆数量，避免把文件授权误作额外的模型或长期记忆意图。 */
function counts({records,confirmationId,address}:Sample,exports:number) {
  const names=['document_acceptances','document_exports','documents','task_runs','chat_history','personal_memory']
  const rows=names.map(name=>records.db.prepare('SELECT count(*) n FROM '+name).get()?.n)
  assert.deepEqual(rows,[1,exports,1,1,1,0])
  assert.equal(inspectTask(records,address,confirmationId).taskState,'completed')
}

test('DOC-03 原生路径与页面参数分开，验收前、普通窗口和跨聊天都无导出权限',async t=>{
  const data=await published(t,false)
  const {observed,api,path,action}=data
  const prepare={...observed,op:'task.exportPrepare',requestId:randomUUID()}
  assert.equal(api.handle(prepare,[path]).error,'REVISION_CONFLICT')
  assert.equal(api.handle({...action,path}).error,'INVALID_REQUEST')
  assert.equal(api.handle({...action,digest:'e'.repeat(64)}).error,'REVISION_CONFLICT')
  // 普通启动没有任务执行器。就算掌握完整版本和真实标识，也不能从问答通道打开交付权限。
  const normal=connect(data,{normal:true})
  assert.equal(normal.api.handle({...action,...normal.view}).error,'CAPABILITY_UNVERIFIED')
  assert.equal(api.handle(action).status?.work?.review?.accepted,true)
  assert.equal(normal.api.handle({...prepare,...normal.view},[path]).error,'CAPABILITY_UNVERIFIED')
  const other=connect(data,{other:true})
  assert.equal(other.api.handle({...prepare,...other.view},[path]).error,'SCOPE_DENIED')
  // 多余路径、正文、变更后的摘要或多个选择项都应在任何文件写入前被拒绝。
  for (const extra of [{path},{paths:[path]},{body:'其他文字'},{exportId:randomUUID()}])
    assert.equal(api.handle({...prepare,...extra}).error,'INVALID_REQUEST')
  assert.equal(api.handle({...prepare,deliveryId:randomUUID()},[path]).error,'REVISION_CONFLICT')
  assert.equal(api.handle(prepare,[path,path]).error,'INVALID_REQUEST')
  assert.equal(api.handle(prepare,[path+'.txt']).error,'EXPORT_FAILED')
  assert.equal(fs.existsSync(path),false)
  counts(data,0)
})

test('DOC-03 同版双窗口只接受一次，迟到的旧按钮不能再编辑、退回或改变决定',async t=>{
  const data=await published(t,false)
  const {api,action,confirmationId,address,records}=data
  const peer=connect(data,{reopen:true})
  t.after(()=>peer.records.db.close())
  const seen={...peer.view,confirmationId,version:1}
  const before=peer.api.handle({...seen,op:'task.version',requestId:randomUUID()})
  assert.equal(before.status?.work?.review?.canAccept,true)
  // 另一个连接先完成决定。重复答复返回同一个决定，新操作则必须刷新。
  const answer=api.handle(action).status?.work?.review
  const repeated=peer.api.handle({...action,...peer.view,requestId:randomUUID()})
  assert.ok(answer?.accepted)
  assert.deepEqual(repeated.status?.work?.review,answer)
  const edit={...seen,op:'task.edit',body:'晚到的修改',requestId:randomUUID()}
  const back={...seen,op:'task.return',items:[{text:'晚到的退回',required:true}],requestId:randomUUID()}
  assert.equal(peer.api.handle(edit).error,'REVISION_CONFLICT')
  assert.equal(peer.api.handle(back).error,'REVISION_CONFLICT')
  assert.equal(inspectTask(records,address,confirmationId).taskState,'completed')
  counts(data,0)
})

test('DOC-03 原生选框取消与明确取消均不写入，换目标后初始核对号不能复用',async t=>{
  const data=await published(t)
  const {api,path,observed}=data
  const prepare={...observed,op:'task.exportPrepare',requestId:randomUUID()}
  const old=ticket(data)
  assert.equal(old.preview.exists,false)
  assert.equal(api.handle(prepare,[]).preview,undefined)
  assert.equal(api.handle(old.confirm).error,'REVISION_CONFLICT')
  // 第二次选择的新文件也先取消，记录明确答复，不能在同一核对号上改作允许。
  const current=ticket(data)
  const cancel={...current.confirm,op:'task.exportCancel',requestId:randomUUID()}
  const cancelled=api.handle(cancel).status?.work?.lastExport
  assert.equal(cancelled?.state,'cancelled')
  assert.deepEqual(api.handle(cancel).status?.work?.lastExport,cancelled)
  assert.equal(api.handle(current.confirm).error,'REVISION_CONFLICT')
  assert.equal(api.handle({...cancel,op:'task.exportConfirm'}).error,'REQUEST_CONFLICT')
  assert.equal(fs.existsSync(path),false)
  counts(data,1)
})

test('W20 导出核对五分钟到点拒绝，不留取消或覆盖回执，重选只给原版新号',async t=>{
  const data=await published(t)
  const {api,path}=data
  fs.writeFileSync(path,'虚构旧稿',{flag:'wx'})
  // 仅替换本例进程的时间，模拟睡眠唤醒后墙钟已到点、单调时钟尚未走满。
  const start=Date.now()
  const clock=t.mock.method(Date,'now',()=>start)
  const first=ticket(data)
  assert.equal(first.preview.expiresAt,start+300000)
  clock.mock.mockImplementation(()=>first.preview.expiresAt)
  // 过期不产生任何写入或取消记录，原稿内容和验收版本均应不动。
  assert.equal(api.handle(first.confirm).error,'REVISION_CONFLICT')
  assert.equal(fs.readFileSync(path,'utf8'),'虚构旧稿')
  counts(data,0)
  clock.mock.restore()
  const fresh=ticket(data)
  assert.equal(fresh.preview.version,first.preview.version)
  assert.notEqual(fresh.preview.exportId,first.preview.exportId)
  // 即使使用新请求号重放旧目标也不能消费新预览，时钟回拨不得恢复已过期的那一号。
  assert.equal(api.handle({...first.confirm,requestId:randomUUID()}).error,'REVISION_CONFLICT')
  assert.equal(api.handle({...fresh.confirm,op:'task.exportCancel'}).status?.work?.lastExport?.state,'cancelled')
  assert.equal(fs.readFileSync(path,'utf8'),'虚构旧稿')
  counts(data,1)
})

test('DOC-03 同一核对号不能跨视图、重订阅、换版、授权失效或超时使用',async t=>{
  const data=await published(t)
  const {api,subscribe,path,records}=data
  const peer=connect(data)
  const {confirm}=ticket(data)
  assert.equal(peer.api.handle({...confirm,...peer.view}).error,'REVISION_CONFLICT')
  assert.equal(api.handle({...confirm,...peer.view}).error,'SCOPE_DENIED')
  assert.equal(api.handle(confirm,[path]).error,'INVALID_REQUEST')
  // 重新订阅和只读换版都会放弃尚未答复的目标，即使仍在原聊天也不能沿用。
  api.handle(subscribe)
  assert.equal(api.handle(confirm).error,'REVISION_CONFLICT')
  const stale=ticket(data)
  const {view,confirmationId}=data
  assert.equal(api.handle({...view,op:'task.version',confirmationId,requestId:randomUUID()}).error,undefined)
  assert.equal(api.handle(stale.confirm).error,'REVISION_CONFLICT')
  // 只替换当前测试进程时钟，不等待五分钟也不改变电脑设置。
  const expired=ticket(data)
  const future=performance.now()+301000
  const clock=t.mock.method(performance,'now',()=>future)
  try {assert.equal(api.handle(expired.confirm).error,'REVISION_CONFLICT')} finally {clock.mock.restore()}
  const revoked=ticket(data)
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.equal(api.handle(revoked.confirm).error,'SCOPE_DENIED')
  assert.equal(fs.existsSync(path),false)
  assert.equal(records.db.prepare('SELECT count(*) n FROM document_exports').get()?.n,0)
})

test('DOC-03 新建逐字保真，重复确认和旧回执查回均不二次覆盖，位置仅当前服务可用',async t=>{
  const data=await published(t)
  const {api,observed,path,records}=data
  const {preview,confirm}=ticket(data)
  assert.equal(preview.exists,false)
  assert.equal(fs.existsSync(path),false)
  const first=api.handle(confirm)
  const last=first.status?.work?.lastExport
  assert.equal(last?.state,'succeeded')
  assert.equal(last?.size,Buffer.byteLength(report))
  assert.equal(last?.canReveal,true)
  assert.deepEqual(fs.readFileSync(path),Buffer.from(report,'utf8'))
  // 定位只请求保存成功的原始核对号，主进程以外的接口不能附带任意路径。
  const reveal={...confirm,op:'task.exportReveal',requestId:randomUUID()}
  assert.equal(api.handle({...reveal,path}).error,'INVALID_REQUEST')
  assert.equal(api.handle(reveal).location,path)
  const after=records.db.prepare('SELECT * FROM document_exports').get()!
  assert.equal(after.beforeDigest,null)
  assert.equal(after.afterDigest,observed.digest)
  assert.ok(!JSON.stringify(after).includes(JSON.stringify(path)))
  // 文件已经由用户改动。回查成功只说明当时的结果，重复请求不应重写，定位也不能自动选中替身。
  fs.writeFileSync(path,'用户随后改写的虚构文字')
  assert.equal(api.handle(reveal).error,'SOURCE_CHANGED')
  assert.equal(api.handle(confirm).status?.work?.lastExport?.state,'succeeded')
  assert.equal(api.handle({...confirm,requestId:randomUUID()}).error,'REVISION_CONFLICT')
  assert.equal(api.handle({...confirm,op:'task.exportCancel'}).error,'REQUEST_CONFLICT')
  // 同一业务请求可在另一连接查原回执，不能凭数据库记录重新授予定位或写入资格。
  const peer=connect(data,{reopen:true})
  t.after(()=>peer.records.db.close())
  const result=peer.api.handle({...confirm,...peer.view})
  assert.equal(result.status?.work?.lastExport?.exportId,confirm.exportId)
  assert.equal(result.status?.work?.lastExport?.canReveal,undefined)
  assert.equal(peer.api.handle({...reveal,...peer.view}).error,'SOURCE_CHANGED')
  assert.equal(fs.readFileSync(path,'utf8'),'用户随后改写的虚构文字')
  counts(data,1)
})

test('DOC-03 旧目标在确认前被换掉必须重选，单独批准覆盖后核对原件与新版摘要',async t=>{
  const data=await published(t)
  const {api,path,records,observed}=data
  const replacement='同名替换后的外部说明'
  fs.writeFileSync(path,'虚构旧稿',{flag:'wx'})
  const first=ticket(data)
  assert.equal(first.preview.exists,true)
  assert.equal(first.preview.size,Buffer.byteLength('虚构旧稿'))
  // Windows 可能把最近移走的同名文件创建时间赋给后来的覆盖文件，提交后仍须核对文件号和正文。
  fs.renameSync(path,path+'.原稿')
  fs.writeFileSync(path,replacement,{flag:'wx'})
  // 第一份核对不能覆盖新出现的同名对象。只有重选和新决定才可授权当前目标。
  const stopped=api.handle(first.confirm)
  assert.equal(stopped.status?.work?.lastExport?.state,'changed')
  assert.equal(stopped.status?.work?.review?.accepted,true)
  assert.equal(fs.readFileSync(path,'utf8'),replacement)
  const next=ticket(data)
  assert.equal(api.handle(first.confirm).status?.work?.lastExport?.state,'changed')
  const saved=api.handle(next.confirm)
  assert.equal(saved.status?.work?.lastExport?.state,'succeeded')
  assert.deepEqual(fs.readFileSync(path),Buffer.from(report,'utf8'))
  // 不能用新文件的哈希充当覆盖前基线，回执不存正文和完整目录。
  const proof=records.db.prepare('SELECT * FROM document_exports WHERE exportId=?').get(next.confirm.exportId)!
  assert.equal(proof.beforeDigest,createHash('sha256').update(replacement).digest('hex'))
  assert.equal(proof.beforeSize,Buffer.byteLength(replacement))
  assert.equal(proof.afterDigest,observed.digest)
  assert.equal(proof.afterSize,Buffer.byteLength(report))
  counts(data,2)
})

test('DOC-03 两个独立窗口预览同一空目标，先保存者生效，后一窗口须重新选择',async t=>{
  const data=await published(t)
  const peer=connect(data,{reopen:true})
  t.after(()=>peer.records.db.close())
  const first=ticket(data)
  const other=ticket({api:peer.api,observed:{...data.observed,...peer.view},path:data.path})
  assert.notEqual(first.confirm.exportId,other.confirm.exportId)
  assert.equal(data.api.handle(first.confirm).status?.work?.lastExport?.state,'succeeded')
  // 即使预期正文相同，原来不存在的文件已出现，仍不可擅自把新建改作覆盖。
  assert.equal(peer.api.handle(other.confirm).status?.work?.lastExport?.state,'changed')
  assert.equal(fs.readFileSync(data.path,'utf8'),report)
  assert.equal(data.api.handle(first.confirm).status?.work?.lastExport?.state,'succeeded')
  counts(data,2)
})

test('DOC-03 预留失败与刷盘异常都保留原件，导出失败后允许重选，验收决定不回退',async t=>{
  const data=await published(t)
  const {api,path,records,action}=data
  fs.writeFileSync(path,'保留虚构旧稿',{flag:'wx'})
  const prior=ticket(data)
  assert.equal(api.handle({...prior.confirm,requestId:action.requestId}).error,'REQUEST_CONFLICT')
  const {db}=records
  db.exec("CREATE TRIGGER stop_export BEFORE INSERT ON document_exports BEGIN SELECT RAISE(ABORT,'模拟预留失败'); END")
  assert.equal(api.handle(prior.confirm).error,'UNAVAILABLE')
  db.exec('DROP TRIGGER stop_export')
  assert.equal(fs.readFileSync(path,'utf8'),'保留虚构旧稿')
  counts(data,0)
  // 文件刷盘必须发生在事务之外，故障只能清理自己的暂存件且不能把操作系统路径回传给窗口。
  const fault=ticket(data)
  const before=fs.readdirSync(data.root)
  let locked=true
  const flush=t.mock.method(fs,'fsyncSync',()=>{
    locked=db.isTransaction
    throw Error('虚构私密故障路径')
  })
  const failure=api.handle(fault.confirm)
  flush.mock.restore()
  assert.equal(locked,false)
  assert.ok(!JSON.stringify(failure).includes('虚构私密故障路径'))
  assert.equal(failure.status?.work?.lastExport?.state,'failed')
  assert.equal(failure.status?.work?.review?.accepted,true)
  assert.equal(fs.readFileSync(path,'utf8'),'保留虚构旧稿')
  assert.deepEqual(fs.readdirSync(data.root),before)
  // 重送旧号只返回失败，随后明确重选才可有一次新的实际覆盖。
  assert.equal(api.handle(fault.confirm).status?.work?.lastExport?.state,'failed')
  assert.equal(api.handle(ticket(data).confirm).status?.work?.lastExport?.state,'succeeded')
  assert.equal(fs.readFileSync(path,'utf8'),report)
  counts(data,2)
})

test('DOC-03 实际已写却丢失成功回执，重启按原请求查询待核实，拒绝重试或取消掩盖',async t=>{
  const data=await published(t)
  const {api,path,records,observed}=data
  const peer=connect(data,{reopen:true})
  t.after(()=>peer.records.db.close())
  const old=ticket({api:peer.api,observed:{...observed,...peer.view},path})
  const {confirm}=ticket(data)
  records.db.exec("CREATE TRIGGER lose_export BEFORE UPDATE ON document_exports BEGIN SELECT RAISE(ABORT,'模拟回执丢失'); END")
  const answer=api.handle(confirm)
  assert.equal(answer.error,'UNAVAILABLE')
  assert.equal(fs.readFileSync(path,'utf8'),report)
  records.db.exec('DROP TRIGGER lose_export')
  // 与丢失回执并发的另一个预览不能抢在未知状态之前改写或取消。
  const cancel={...old.confirm,op:'task.exportCancel'}
  assert.equal(peer.api.handle(cancel).error,'OUTCOME_UNKNOWN')
  counts(data,1)
  api.close()
  records.db.close()
  const restarted=connect(data,{reopen:true})
  t.after(()=>restarted.records.db.close())
  const latest={...observed,...restarted.view}
  const status=restarted.api.handle({...confirm,...restarted.view}).status?.work
  assert.equal(status?.review?.accepted,true)
  assert.equal(status?.lastExport?.state,'unknown')
  assert.equal(status?.lastExport?.size,undefined)
  // 即使用户已自行改写该文件，新的请求也不能以原来“成功”的内容覆盖。
  fs.writeFileSync(path,'待核实期间的虚构内容')
  const again=restarted.api.handle({...latest,op:'task.exportPrepare',requestId:randomUUID()},[path])
  assert.equal(again.error,'OUTCOME_UNKNOWN')
  assert.equal(restarted.api.handle({...confirm,...restarted.view}).status?.work?.lastExport?.state,'unknown')
  assert.equal(fs.readFileSync(path,'utf8'),'待核实期间的虚构内容')
  assert.equal(restarted.records.db.prepare('SELECT count(*) n FROM document_exports').get()?.n,1)
})

test('DOC-03 覆盖提交前原件已经保留时撤权，应还原文件，旧窗口不再看到回执或位置',async t=>{
  const data=await published(t)
  const {path,api,records}=data
  fs.writeFileSync(path,'原件未获准发布',{flag:'wx'})
  const original=fs.statSync(path,{bigint:true})
  const {confirm}=ticket(data)
  const rename=fs.renameSync
  t.mock.method(fs,'renameSync',(...args:Parameters<typeof rename>)=>{
    rename(...args)
    // 精确模拟同一目录内容复核期间撤销有效任职。此时已获准的旧版本也不能继续对外写出。
    if (args[0]===path) {
      assert.equal(records.db.isTransaction,false)
      records.db.exec('UPDATE posts SET active=0')
    }
  })
  const reply=api.handle(confirm)
  assert.equal(reply.error,'SCOPE_DENIED')
  assert.equal(reply.status,undefined)
  assert.equal(reply.location,undefined)
  assert.equal(fs.readFileSync(path,'utf8'),'原件未获准发布')
  assert.equal(fs.statSync(path,{bigint:true}).ino,original.ino)
  // 原事务独立结清失败状态，不能让撤权抹去验收，也不为新权限伪造可用的导出。
  assert.equal(records.db.prepare('SELECT state FROM document_exports').get()?.state,'failed')
  assert.equal(records.db.prepare('SELECT count(*) n FROM document_acceptances').get()?.n,1)
})

test('DOC-03 抢占覆盖位置时向原范围提示保留区，不返回绝对路径，拒绝再写',async t=>{
  const data=await published(t)
  const {api,path,root,observed}=data
  fs.writeFileSync(path,'用户批准替换的旧稿',{flag:'wx'})
  const {confirm}=ticket(data)
  const link=fs.linkSync
  t.mock.method(fs,'linkSync',(...args:Parameters<typeof link>)=>{
    // 只有在外部程序抢先占用最终位置时才需要人工核实，不能自行将用户的新文件移走。
    if (args[1]===path&&!fs.existsSync(path)) fs.writeFileSync(path,'随后另存的稿件',{flag:'wx'})
    return link(...args)
  })
  const reply=api.handle(confirm)
  const last=reply.status?.work?.lastExport
  assert.equal(last?.state,'unknown')
  assert.equal(last?.recovery,'.bandi-'+confirm.exportId)
  assert.ok(!JSON.stringify(reply).includes(JSON.stringify(root).slice(1,-1)))
  const backup=join(root,last!.recovery!,'原件.md')
  assert.equal(fs.readFileSync(backup,'utf8'),'用户批准替换的旧稿')
  assert.equal(fs.readFileSync(path,'utf8'),'随后另存的稿件')
  // 回执和验收决定仍可查，未核实前禁止重选、再次写入或借定位入口打开其他文件。
  assert.equal(api.handle({...observed,op:'task.exportPrepare',requestId:randomUUID()},[path]).error,'OUTCOME_UNKNOWN')
  assert.equal(api.handle({...confirm,op:'task.exportReveal',requestId:randomUUID()}).error,'SOURCE_CHANGED')
  counts(data,1)
})
