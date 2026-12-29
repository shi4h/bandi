import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {changeLead,leadTerms} from '../desktop/lead'
import {resolveInput} from '../desktop/organization'
import {appoint,scopeOf} from '../desktop/orgRecords'
import {meterBlock,reserveCall,setCapacity} from '../desktop/queueMeter'
import {atomic} from '../desktop/queueRecords'
import type {BriefCard,BriefField} from '../shared/brief'
import type {BriefCommand} from '../shared/briefCommand'
import {moveCard,orderCards} from '../shared/briefOrder'
import {taskRecipient} from '../shared/leadTasks'
import {BriefReader,proofOf} from '../src/briefRequest'
import {briefFixture as fixture} from './briefFixture'

type Fixture=ReturnType<typeof fixture>
type Sample=keyof Fixture['ids']
type Read={sql:string,args:string,result:string}
const fields:BriefField[]=['todo','risk','wait','duration','due','impact']

/** 仅观察本次同步调用在独立连接上执行的语句、绑定参数和返回值。原 SQL 与原结果照常传递，不模拟业务。 */
function observe<T>(db:DatabaseSync,operation:()=>T){
  const prepare=db.prepare.bind(db),reads:Read[]=[]
  assert.equal(Object.hasOwn(db,'prepare'),false)
  // 只替换这一个临时连接的实例方法。退出观察后立即撤回，不影响其他测试与业务连接。
  Object.defineProperty(db,'prepare',{configurable:true,value(sql:string){
    const statement=prepare(sql)
    return new Proxy(statement,{
      /** 保留 SQLite 原生接收者。记录实际读取，单独 prepare 但未执行的语句不计请求。 */
      get(target,key){
        const fn=Reflect.get(target,key)
        if(typeof fn!=='function')return fn
        if(key!=='all'&&key!=='get'&&key!=='run')return fn.bind(target)
        return (...args:unknown[])=>{
          const result=Reflect.apply(fn,target,args)
          // 返回内容仅用于断言范围、标记，不输出原值或将其写入证据。
          reads.push({sql:sql.trim().replace(/\s+/g,' '),args:JSON.stringify(args),result:JSON.stringify(result)??''})
          return result
        }
      }
    })
  }})
  try{return {value:operation(),reads}}
  finally{Reflect.deleteProperty(db,'prepare')}
}

test('核实共用目录占用时只返回冲突与否，不把未选项目路径或会话交出数据库',t=>{
  const {db,ids}=fixture(t)
  atomic(db,()=>{
    setCapacity(db,2,1)
    reserveCall(db,{scope:ids.other,sessionId:'丙的独立占用',taskId:null,paths:['D:/合成/丙的受限子目录']},randomUUID())
  })
  const {reads,value}=observe(db,()=>meterBlock(db,{scope:ids.care,sessionId:'甲的待查项',taskId:null,paths:['D:/合成']}))
  assert.equal(value,'directory')
  // 保留原父子目录互斥。多个项目共享全局名额和目录时，也只能获知本次是否可用。
  assert.ok(reads.every(row=>!row.result.includes(ids.other)))
  for(const row of reads)assert.doesNotMatch(row.result,/丙的独立占用|丙的受限子目录|sessionId|paths/)
})

/** 唯一放行的跨范围读取是进入项目后已有侧栏的名称目录。任何未选项目的明细、原任务或标记出现都失败。 */
function verifyScope(ctx:Fixture,reads:Read[],selected:Sample,visit=false){
  let navigation=0,requests=0
  for(const {sql,args,result} of reads){
    if(sql==='SELECT id,name,kind FROM org_scopes ORDER BY rowid'){
      navigation++
      continue
    }
    // 无范围的个人总管与公共身份仅作权限依据。业务结果还要检查绑定值，防止只查了空项目而漏记请求。
    const trace=sql+args+result
    for(const [name,id] of Object.entries(ctx.ids)){
      if(name!==selected)assert.ok(!trace.includes(id),'发现未选项目的请求或数据')
    }
    // 防止无条件聚合后只返回数量而躲过项目号检查。未绑定选中范围的查询只允许个人总管、公共身份或连接版本。
    if(args.includes(ctx.ids[selected]))requests++
    else assert.ok(sql==='PRAGMA data_version'||sql==='SELECT id,name FROM org_bots WHERE home IS NULL ORDER BY rowid'||
      sql==="SELECT p.botId FROM org_scopes s JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId WHERE s.kind='personal' AND p.active=1",
      '存在未限定项目的业务查询，来源表为 '+sql.match(/FROM (\w+)/i)?.[1])
    const markers=trace.match(/样本标记-[a-z]+/g)??[]
    assert.ok(markers.every(x=>visit&&x==='样本标记-'+selected),'看到了其他项目的草稿或记忆')
  }
  assert.ok(requests>0,'观察器未捕获原项目读取')
  assert.equal(navigation,visit?1:0)
}

/** 只经主窗受限简报协议读值，拒绝命令号串用及附带原任务、草稿、审批正文的应答。 */
function brief(ctx:Fixture,command:BriefCommand){
  const requestId=randomUUID()
  const reply=ctx.service.handle({op:'brief',requestId,command})
  assert.equal(reply.requestId,requestId)
  assert.equal(reply.error,undefined)
  assert.ok(reply.brief)
  assert.doesNotMatch(JSON.stringify(reply.brief),/样本标记-|核对结果|等待测试许可|审批正文/)
  return reply.brief
}

/** 仅选择甲、乙。记录请求生命周期，选择本身不应触发全量工作总览或其他项目查询。 */
function compare(ctx:Fixture,chosen=fields){
  const {db,ids}=ctx
  const begin=observe(db,()=>brief(ctx,{kind:'begin',scopes:[ids.care,ids.empty],fields:chosen}))
  assert.equal(begin.reads.length,0)
  const {viewId}=begin.value
  assert.ok(viewId)
  const first=observe(db,()=>brief(ctx,{kind:'read',scopeId:ids.care,viewId}))
  const second=observe(db,()=>brief(ctx,{kind:'read',scopeId:ids.empty,viewId}))
  // 独立核对两份实际读取结果，连另一个已选项目的标识都不能出现在本次单项目查询中。
  verifyScope(ctx,first.reads,'care')
  verifyScope(ctx,second.reads,'empty')
  const care=first.value.card,empty=second.value.card
  assert.ok(care?.item&&empty)
  assert.equal(care.todo,1)
  assert.equal(empty.todo,0)
  assert.equal(empty.item,undefined)
  assert.equal(care.at,empty.at)
  return {care,empty,reads:[...first.reads,...second.reads]}
}

/** 依据工作台返回的查看标识和原引用重新定位，只有实际进入项目后才允许取该项目详情。 */
function back(ctx:Fixture,card:BriefCard){
  const {scopeId,stamp,viewId,item}=card
  assert.ok(item)
  const proof={scopeId,stamp,viewId}
  const navigation=observe(ctx.db,()=>brief(ctx,{kind:'locate',proof,ref:item.ref}))
  verifyScope(ctx,navigation.reads,'care')
  const {jump}=navigation.value
  assert.ok(jump?.target.page==='work')
  const {stepId,taskId}=jump.target
  // 使用主窗实际传递的原引用，不给访问接口补充其他项目号或任务步骤。
  const visited=observe(ctx.db,()=>ctx.service.handle({op:'visit',requestId:randomUUID(),
    targetId:scopeId,origin:item.ref,proof:jump.proof}))
  verifyScope(ctx,visited.reads,'care',true)
  const {view,error}=visited.value
  assert.equal(error,undefined)
  assert.ok(view)
  assert.equal(view.scope.id,ctx.ids.care)
  assert.equal(view.cards.length,1)
  assert.equal(view.cards[0].taskId,taskId)
  assert.equal(view.cards[0].steps[0].id,stepId)
  assert.equal(view.cards[0].steps[0].title,'等待测试许可')
  // 未选项目只允许出现在既有导航目录。移除该目录后严格排除其他项目号和任何跨范围标记。
  const {scopes,...details}=view
  for(const row of scopes)assert.deepEqual(Object.keys(row).sort(),['id','kind','name'])
  const data=JSON.stringify(details)
  for(const id of Object.values(ctx.ids))if(id!==scopeId)assert.ok(!data.includes(id))
  assert.ok(data.includes('样本标记-care'))
  assert.doesNotMatch(data,/样本标记-(?!care)/)
  return view
}

/** 负责人会话和成员直接联系分别走原输入预览。只返回断言所需的本地样本，不推送到真实引擎。 */
function inputs(ctx:Fixture){
  const {db,ids}=ctx
  return Object.entries(ids).flatMap(([name,scopeId])=>{
    const [{termId,leadRevision,postId}]=leadTerms(db,scopeId)
    if(!postId){assert.equal(name,'press');return []}
    const scope=scopeOf(db,scopeId)
    const address={scopeId,postId,revision:scope.revision}
    const previews=[resolveInput(db,address),resolveInput(db,{...address,termId,leadRevision})]
    // 本范围的两个预览都必须命中自己的正样本，免得空输入被误判为已隔离。
    for(const preview of previews){
      const marker='样本标记-'+name
      assert.deepEqual([preview.draft,...preview.memories.map(m=>m.body)],[marker,marker])
      assert.deepEqual(preview.sources,[])
      assert.deepEqual(JSON.stringify(preview).match(/样本标记-[a-z]+/g),[marker,marker])
    }
    return previews
  })
}

/** 本机可观察的是模拟队列输入、会话与回合关联及事件说明。外部原生续接、真实引擎入参和机器诊断日志未验证。 */
function evidence(ctx:Fixture){
  const {db,ids}=ctx
  const queue=db.prepare(`SELECT i.scope,i.lane,i.source,i.body,i.state,a.threadId,a.turnId,a.startedAt,a.endedAt,
    p.threadId AS originThread,p.turnId AS originTurn FROM queue_items i JOIN queue_attempts a ON i.attemptId=a.id
    JOIN plan_sample_attempts p ON p.scope=i.scope AND p.attemptId=a.id`).all()
  assert.equal(queue.length,1)
  const [attempt]=queue
  assert.equal(attempt.scope,ids.store)
  assert.ok(attempt.startedAt&&!attempt.endedAt&&attempt.state==='running')
  // 商城已经具备独立的非空原线程和输入，查简报不能在这个已存在的会话上续写或重启。
  assert.ok(attempt.threadId&&attempt.turnId)
  assert.equal(attempt.threadId,attempt.originThread)
  assert.equal(attempt.turnId,attempt.originTurn)
  assert.equal(JSON.parse(String(attempt.source)).input,'自动检查虚构商品')
  const events=db.prepare('SELECT seq,label,detail FROM queue_events ORDER BY seq').all()
  assert.equal(events.filter(row=>row.label==='模拟已启动').length,1)
  // 个人会话、调度和审批侧不能凭空多一项，记录本地事件与历史而不读取任何外部日志。
  const personal=['attempts','chat_history','chat_events','personal_memory','task_runs','revision_runs']
  for(const name of personal)assert.equal(db.prepare('SELECT count(*) AS n FROM '+name).get()?.n,0)
  // 聊天表以范围和聊天号为复合主键，没有隐式行号，按原键稳定对照两个个人入口。
  const records={queue,events,chats:db.prepare('SELECT body,revision FROM chats ORDER BY scope,id').all(),
    receipts:db.prepare('SELECT notice FROM queue_receipts').all(),
    changes:db.prepare('SELECT kind,detail,proof FROM plan_events').all(),
    history:db.prepare('SELECT review FROM plan_versions').all()}
  assert.doesNotMatch(JSON.stringify(records),/样本标记-/)
  // 只在当前测试内保留对照，既核实每项已确认的独立记忆，也确认没有创建新的长期写入。
  const memory=db.prepare('SELECT scope,body,revoked FROM org_rules ORDER BY rowid').all()
  assert.equal(memory.length,7)
  return {records,memory,previews:inputs(ctx),writes:db.prepare('SELECT total_changes() AS n').get()?.n}
}

test('只查甲乙时丙无业务请求，定位和访问甲只加载该项目获准内容',t=>{
  const ctx=fixture(t)
  const {care,empty}=compare(ctx)
  assert.equal(care.item?.risk,'approval')
  assert.equal(empty.state,'full')
  assert.deepEqual(care.counts,{approval:1})
  // 除选中字段与不透明定位标识外，不向简报返回项目正文、未选项目元数据或模拟线程。
  assert.deepEqual(Object.keys(care).sort(),['at','counts','fields','item','nearest','scopeId','stamp','state','todo','viewId'])
  assert.deepEqual(Object.keys(care.item!).sort(),['due','duration','impact','ref','risk','task','wait'])
  assert.equal(JSON.stringify([care,empty]).includes(ctx.ids.other),false)
  const view=back(ctx,care)
  const [post]=view.posts
  assert.equal(post.draft,'样本标记-care')
  assert.deepEqual(post.memories.map(m=>m.body),['样本标记-care'])
  t.diagnostic('甲乙各查一次，丙项目业务请求 0。进入甲后另取导航目录，仅含范围编号、名称与类型。')
})

test('T14/T15 手调乙后甲换任并撤权，迟到简报不得恢复旧卡，项目与任务分别联系现任和原交付人',async t=>{
  const ctx=fixture(t),{db,ids,service}=ctx
  const {care,empty}=compare(ctx)
  const changes=db.prepare('SELECT total_changes() AS n')
  const attempts=db.prepare('SELECT id,state FROM queue_attempts ORDER BY id')
  const active=attempts.all()
  assert.equal(active.length,1)
  const before=changes.get()
  const ordered=orderCards([empty,care],fields)
  assert.deepEqual(ordered,[care,empty])
  assert.deepEqual(moveCard(ordered,ids.empty,-1),[empty,care])
  assert.deepEqual(changes.get(),before)
  const original=back(ctx,care).cards[0]
  assert.equal(original.lead?.postId,original.delivery.postId)

  // 再查同一对项目。服务已经生成甲卡，在返回给窗口读取器前换任并撤销本次查看。
  const replies:BriefCard[]=[]
  const reader=new BriefReader(async command=>{
    const {value,reads}=observe(db,()=>service.handle({op:'brief',requestId:randomUUID(),command}))
    if (value.error) {
      assert.equal(command.kind,'verify')
      assert.equal(command.proof.scopeId,ids.care)
      assert.equal(reads.length,0)
      throw Error(value.error)
    }
    assert.ok(value.brief)
    if (command.kind==='verify') {
      assert.equal(command.proof.scopeId,ids.empty)
      verifyScope(ctx,reads,'empty')
    }
    if (command.kind==='read') {
      const {scopeId,viewId}=command
      verifyScope(ctx,reads,scopeId===ids.care?'care':'empty')
      assert.ok(value.brief.card)
      replies.push(value.brief.card)
      if (scopeId===ids.care) {
        const scope=scopeOf(db,scopeId)
        atomic(db,()=>{
          const postId=appoint(db,scope,{botName:'甲继任',skills:['项目跟进'],engine:'Codex'})
          changeLead(db,scopeId,{postId,leadRevision:scope.leadRevision})
        })
        assert.ok(brief(ctx,{kind:'revoke',scopeId,viewId}).valid)
      }
    }
    return value.brief
  })
  await assert.rejects(reader.read([ids.care,ids.empty],fields),{message:'SCOPE_DENIED'})
  assert.deepEqual(replies.map(card=>card.scopeId),[ids.care,ids.empty])
  const [late,other]=replies
  assert.ok(await reader.verify([other]))
  assert.equal(service.handle({op:'visit',requestId:randomUUID(),targetId:ids.care,proof:proofOf(late)}).error,'SCOPE_DENIED')
  reader.close()

  // 回到原项目走新入口，不借用已失效的简报授权。两次联系都只取指定收件人的草稿。
  const {view}=service.handle({op:'visit',requestId:randomUUID(),targetId:ids.care})
  assert.ok(view)
  const [current]=view.cards
  assert.equal(view.terms[0].postId,view.scope.leadId)
  assert.equal(view.terms[0].draft,'')
  assert.equal(current.taskId,original.taskId)
  assert.equal(current.lead?.name,'甲继任')
  assert.deepEqual(current.delivery,original.delivery)
  assert.deepEqual(current.steps,original.steps)
  const contact={op:'taskContact',scopeId:ids.care,revision:view.scope.revision}
  const stale=service.handle({...contact,requestId:randomUUID(),target:taskRecipient(original,'lead')})
  assert.equal(stale.error,'REVISION_CONFLICT')
  for (const role of ['lead','delivery'] as const) {
    const target=taskRecipient(current,role)
    const reply=service.handle({...contact,requestId:randomUUID(),target})
    assert.equal(reply.contact?.target.postId,role==='lead'?view.scope.leadId:original.delivery.postId)
    assert.equal(reply.contact?.body,'')
  }
  assert.deepEqual(attempts.all(),active)
})

test('仅读计数时不读影响和期限，未选丙的请求在查表前即被拒绝，诊断只给错误码',t=>{
  const ctx=fixture(t)
  const {care,reads}=compare(ctx,['todo'])
  assert.deepEqual(Object.keys(care.item!),['ref'])
  assert.ok(!reads.some(read=>read.sql.includes('task_marks')))
  // 单独模拟越界请求，与上一例用户仅查甲乙的正常分支区分，错误应答不得回显输入或卡片。
  const requestId=randomUUID()
  const blocked=observe(ctx.db,()=>ctx.service.handle({op:'brief',requestId,
    command:{kind:'read',viewId:care.viewId,scopeId:ctx.ids.other}}))
  assert.equal(blocked.reads.length,0)
  assert.deepEqual(blocked.value,{requestId,error:'SCOPE_DENIED'})
})

test('查看前后七个项目的十四份预览仅含自己的标记，模拟队列来源、会话、记忆与本地事件不变',t=>{
  const ctx=fixture(t)
  const before=evidence(ctx)
  assert.equal(before.previews.length,14)
  const {care}=compare(ctx)
  const view=back(ctx,care)
  const [{postId,termId,leadRevision}]=view.terms
  // 从已访问的甲项目再经正式输入接口检查，防止服务因上次查看乙而保留乙的标记。
  const input={op:'input',scopeId:view.scope.id,revision:view.scope.revision,termId,leadRevision,postId}
  const reply=ctx.service.handle({...input,requestId:randomUUID()})
  assert.equal(reply.error,undefined)
  assert.equal(reply.input?.draft,'样本标记-care')
  assert.deepEqual(reply.input?.memories.map(m=>m.body),['样本标记-care'])
  assert.doesNotMatch(JSON.stringify(reply),/样本标记-(?!care)/)
  // 已知其他项目的任职号也不能替代原任职。核对错误回执与整个观察区间的累计写入量。
  const requestId=randomUUID()
  const foreign=scopeOf(ctx.db,ctx.ids.other).leadId
  assert.deepEqual(ctx.service.handle({...input,requestId,postId:foreign}),{requestId,error:'SCOPE_DENIED'})
  assert.deepEqual(evidence(ctx),before)
  t.diagnostic('14 份输入预览跨项目标记命中 0，1 个在途模拟线程、7 条原任职记忆、队列事件与本库累计写入量均未改变。')
  t.diagnostic('未验证真实引擎输入、外部客户端原生续接、机器诊断日志和真人操作。')
})
