import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import type {TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {Channel} from '../desktop/channel'
import {inspectTask} from '../desktop/dispatch'
import {directory} from '../desktop/projectIndex'
import {LiveCodex} from '../desktop/providers/liveCodex'
import {LiveDocument} from '../desktop/providers/liveDocument'
import {questionProvider} from '../desktop/providers/questions'
import {ProviderInstances} from '../desktop/providers/registry'
import {Records} from '../desktop/records'
import {memoryPipe} from './w20ContextQuestion'

const meter={op:'meter',status:200,elapsedMs:10,requestBytes:42,responseBytes:64,tokens:22}
export const facts=['原计划虚构活动 6 月 18 日开始。','评审建议推迟到 6 月 20 日。']
export const message='两项虚构资料中的日期冲突。'
export const note='待核实：请活动负责人确认 18 日还是 20 日。'
export const feedback=[{text:'列明两个日期的冲突',required:true},{text:'补充负责人的姓名',required:false}]

/** 复用问答的封闭守卫和四证，额外提供本次文档所需的本机配置原件摘要，不启动客户端或读取私人配置。 */
function host(signature:string) {
  const h=memoryPipe()
  h.pipe.signature=signature
  /** 模拟当前原生终态，固定只有一份计量。缺守卫、错号等反例可在提交前单独变更控制帧。 */
  function answer(text:string,citations=[1,2]) {
    h.frames.push(h.guard(),{op:'delta',text:text.slice(0,1)},meter,{op:'answer',answer:{text,citations}})
  }
  /** 只在测试内检查任务包没有夹带其他资料。原始题目和签名不作为测量结果写入文件。 */
  function asks() {
    return h.commands.flatMap(row=>'packet' in row?[row.packet as {
      question:string;excerpts:{text:string;number:number}[]
    }]:[])
  }
  return {...h,answer,asks}
}

/** 同一物理库重开仍创建两个全新的内存实例。只有显式验证可取新票，连接、订阅和回查都不预置执行资格。 */
function connect(root:string,signature:string) {
  const records=new Records(root)
  const personal=host(signature),paper=host(signature),providers=new ProviderInstances()
  const question=new LiveCodex(records,providers,()=>personal.pipe,()=>{})
  const document=new LiveDocument(records,()=>paper.pipe)
  const api=new Channel(records,questionProvider(providers,records),{document,quick:document.quick})
  const {scopeId,chatId,revision}=records.locate()
  const view={scopeId,chatId,viewId:randomUUID(),revision}
  const action=(op:string)=>({...view,op,requestId:randomUUID()})
  assert.equal(api.handle(action('view.subscribe')).viewId,view.viewId)
  /** 重新验证时检查四个独立放行和零次本题，不能把问答的四证套给文档。 */
  async function verify() {
    assert.deepEqual(paper.commands,[])
    assert.equal(document.status(true).state,'checking')
    await setImmediate()
    assert.equal(document.status().state,'ready')
    assert.equal(paper.commands.length,5)
    assert.deepEqual(paper.asks(),[])
  }
  /** 断开先撤销内存授权再关闭数据库，避免内存替身持有下一次重开服务的身份。 */
  function close() {
    api.close()
    document.close()
    providers.close()
    records.db.close()
  }
  return {records,api,view,action,question,personal,document,paper,verify,close}
}

/** 只用两份当批虚构资料的第一段，按原窗口协议获取定稿。未选段落不得进入后续任务包。 */
async function ask(s:ReturnType<typeof connect>,paths:string[]) {
  const {api,action,records,personal,view,question}=s
  question.status(true)
  await setImmediate()
  assert.equal(question.status().state,'ready')
  const {permission,skillRevision}=records.locate()
  const selected=api.handle(action('source.pick'),paths).previews
  assert.ok(selected&&selected.length===2)
  const items=selected.map(({id})=>({id,location:'第 1 段'}))
  assert.equal(api.handle({...action('source.replace'),items}).accepted,++view.revision)
  assert.equal(api.handle({...action('draft.save'),body:'虚构活动日期是否一致？',engine:'Codex'}).accepted,++view.revision)
  // 单次确认仅产生问答定稿，没有任务和文档核验记录。实际问答复用受理与守卫，只有收件方为内存端。
  const reviewId=api.handle({...action('chat.check'),permission,skillRevision}).review?.delivery?.id
  assert.ok(reviewId)
  personal.answer(message)
  assert.equal(api.handle({...action('chat.send'),reviewId}).accepted,++view.revision)
  await setImmediate()
  const answer=api.handle(action('chat.history')).history?.items[0]
  assert.ok(answer&&answer.state==='completed'&&answer.text===message)
  assert.equal(personal.asks().length,1)
  return answer.attemptId
}

/** 每个例子都从空库建立一份个人问答，再另外核验文档。重开仅指本例自己创建的临时库。 */
export async function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir())
  const root=mkdtempSync(join(parent,'bandi-w20-paper-'))
  const origin=directory(root).identity,signature=randomBytes(32).toString('hex')
  const paths=facts.map((text,i)=>{
    const path=join(root,'虚构材料'+i+'.txt')
    writeFileSync(path,text+'\n\n未选的另一段文字',{flag:'wx'})
    return path
  })
  let s=connect(root,signature)
  let asks=0
  t.after(()=>{
    s.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===origin)
    rmSync(root,{recursive:true})
  })
  const attemptId=await ask(s,paths)
  const status=()=>s.api.handle({...s.action('task.status'),attemptId})
  assert.equal(status().status?.offer,undefined)
  assert.deepEqual(s.paper.commands,[])
  /** 只提交快捷提议的可编辑字段。页面不能代填定稿、原件片段、当前核验批次或执行目标。 */
  async function prepare() {
    await s.verify()
    const quick=status().status?.quick
    assert.ok(quick&&quick.message===message)
    const {revision,goal,criteria,indices,owner,engine}=quick
    const input={revision,goal,criteria,indices,owner,engine,attemptId}
    const response=s.api.handle({...s.action('task.prepare'),input})
    assert.equal(response.status?.draft?.revision,1)
    return {...s.action('task.review'),input:{attemptId,revision:1}}
  }
  /** 成功重选后仅使用服务返回的视图票。故意倒序传入路径，必须以原选区次序核对。 */
  function ticket() {
    const input={attemptId,revision:1}
    const response=s.api.handle({...s.action('task.review'),input},[...paths].reverse())
    const offer=response.status?.offer
    assert.ok(offer?.live&&offer.reviewId)
    assert.deepEqual(offer.excerpts,facts)
    assert.ok(!JSON.stringify(response).includes(signature))
    return {...s.action('task.confirm'),input:{...input,reviewId:offer.reviewId}}
  }
  /** 原件路径由宿主重新提供，重开不带入旧票、旧问答实例或旧文档实例。 */
  function reopen(changed=false) {
    asks+=s.paper.asks().length
    s.close()
    s=connect(root,changed?randomBytes(32).toString('hex'):signature)
    assert.deepEqual(s.paper.commands,[])
    return s
  }
  const inspect=(confirmationId:string)=>inspectTask(s.records,s.view,confirmationId)
  return {get s(){return s},paths,attemptId,prepare,ticket,status,reopen,inspect,calls:()=>asks+s.paper.asks().length}
}
