import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Records} from '../desktop/records'
import {initializeOrg} from '../desktop/orgRecords'
import {OrganizationService,resolveInput} from '../desktop/organization'
import {registerWork} from '../desktop/orgWork'
import type {OrgView} from '../shared/org'

const extension={initialize:initializeOrg}
const defaults={engine:'Codex',skills:['项目跟进']}

/** 使用全新临时库和真实服务校验入口，统一保留最近一次有效视图用于验证陈旧请求。 */
function setup(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-org-'))
  const {db}=new Records(root,extension)
  t.after(()=>db.close())
  const service=new OrganizationService(db)
  let view=service.handle({op:'open',requestId:randomUUID()}).view!
  const personal=view.scope.id
  /** 在当前范围生成唯一意图，允许测试用原始字段模拟迟到请求。 */
  function intent(op:string,data:object={}) {
    return {op,requestId:randomUUID(),scopeId:view.scope.id,revision:view.scope.revision,...data}
  }
  /** 确认回执与具体意图匹配，未成功不能当作空清单。 */
  function run(op:string,data:object={},paths:string[]=[]) {
    const action=intent(op,data)
    const reply=service.handle(action,paths)
    assert.equal(reply.error,undefined,op+' 收到 '+reply.error)
    assert.equal(reply.requestId,action.requestId)
    if (reply.view) view=reply.view
    return reply
  }
  /** 真实枚举虚构父目录，仅预览指定名称，服务后续只能按编号确认。 */
  function selection(parent:string,names:string[]) {
    const choices=run('pick',{},[parent]).candidates!
    const ids=choices.filter(row=>names.includes(row.name)).map(row=>row.id)
    const rows=run('preview',{ids}).preview!
    return rows.map(({id,name})=>({id,alias:name}))
  }
  return {root,personal,db,service,intent,run,selection,get view(){return view}}
}

/** 拿稳定范围、任职及可见修订模拟每次预览。不能靠名称或 Bot 编号选择收件人。 */
function address(view:OrgView) {
  return {scopeId:view.scope.id,postId:view.posts[0].id,revision:view.scope.revision}
}

test('个人总管独立，取消、无目录专属、重复提交、候选越界以及旧库原样保留',t=>{
  const f=setup(t)
  const {root,personal,run,db,service,intent}=f
  const chief=f.view.posts[0]
  assert.equal(chief.id,f.view.scope.leadId)
  assert.equal(chief.name,'AI 总管')
  assert.equal(f.view.bots.find(bot=>bot.name==='资料 Bot')!.id,'research')
  assert.notEqual(chief.botId,f.view.bots.find(bot=>bot.name==='资料 Bot')!.id)
  // 选择器取消和无效负责人不生成半个项目或专属身份。
  assert.deepEqual(run('pick').candidates,[])
  assert.equal(service.handle(intent('project',{...defaults,name:'无效',selection:[],botId:randomUUID()})).error,'SCOPE_DENIED')
  assert.equal(db.prepare('SELECT COUNT(*) n FROM org_scopes').get()?.n,1)
  const create=intent('project',{...defaults,name:'项目甲',botName:'专属甲',selection:[]})
  const view=service.handle(create).view!
  // 同号双击只创建一次，不允许异内容重用旧回执。
  assert.equal(service.handle(create).view?.scope.id,view.scope.id)
  assert.equal(service.handle({...create,name:'乙'}).error,'REQUEST_CONFLICT')
  assert.equal(view.scope.leadId,view.posts[0].id)
  assert.equal(view.scope.leadRevision,1)
  assert.deepEqual(view.resources,[])
  // 个人服务不能因组织增加项目而展示其他范围的聊天。
  assert.equal(db.prepare('SELECT COUNT(*) n FROM chats WHERE scope<>?').get(personal)?.n,0)
  assert.equal(view.bots.some(bot=>bot.name==='专属甲'),false)
  const before=db.prepare('SELECT COUNT(*) n FROM org_bots').get()?.n
  const p1=join(root,'bandi-p1.sqlite')
  writeFileSync(p1,'隔离样本，模拟不应被读取的文件')
  // 仅重新打开本次 P2 库，首任、个人身份和旧文件均不重建。
  const second=new Records(root,extension)
  assert.equal(second.identity().scopeId,personal)
  assert.equal(second.db.prepare('SELECT COUNT(*) n FROM org_bots').get()?.n,before)
  second.db.close()
  assert.equal(readFileSync(p1,'utf8'),'隔离样本，模拟不应被读取的文件')
})

test('同一公共 Bot 在两团队及两项目分别取回配置、草稿和规则，专属身份与撤销决定不串用',t=>{
  const f=setup(t)
  const {run,personal,db,service,intent}=f
  run('public',{name:'共同成员'})
  const botId=f.view.bots.find(bot=>bot.name==='共同成员')!.id
  const contexts:ReturnType<typeof address>[]=[]
  let exclusive='',memoryId=''
  for (const [index,name] of ['甲','乙','团队一','团队二'].entries()) {
    const config={botId,engine:index%2?'Antigravity':'Codex',skills:[index%2?'资料整理':'代码复核']}
    if (index<2) run('project',{name,...config,selection:[]})
    else {
      run('team',{name})
      run('appoint',config)
    }
    // 强行复用甲的专属身份、已确认规则或精确入口都被拒绝。
    const postId=f.view.posts[0].id
    if (!index) {
      run('appoint',{...defaults,botName:'甲的复核者'})
      exclusive=f.view.posts[1].botId
    } else {
      assert.equal(service.handle(intent('appoint',{...defaults,botId:exclusive})).error,'SCOPE_DENIED')
      assert.equal(service.handle(intent('forget',{postId,memoryId})).error,'SCOPE_DENIED')
      assert.doesNotMatch(JSON.stringify(f.view),/甲的复核者|仅甲可见/)
    }
    // 甲使用一次覆盖，其他范围仍按各自默认配置，个人总管不随项目获得权限。
    run('draft',{postId,body:'草稿'+name,override:index?'':'Antigravity'})
    run('remember',{postId,body:'仅'+name+'可见'})
    if (!index) memoryId=f.view.posts[0].memories[0].id
    contexts.push(address(f.view))
    run('select',{targetId:personal})
  }
  for (const [i,key] of contexts.entries()) {
    const view=run('select',{targetId:key.scopeId}).view!
    const input=resolveInput(db,key)
    assert.deepEqual(input.memories.map(row=>row.body),['仅'+view.scope.name+'可见'])
    assert.equal(input.draft,'草稿'+view.scope.name)
    assert.equal(input.botId,botId)
    // 配置与本次覆盖分别核对，同一身份在其他团队的任职编号不能用于本地输入。
    assert.equal(input.engine,i===2?'Codex':'Antigravity')
    assert.equal(view.posts[0].engine,i%2?'Antigravity':'Codex')
    assert.deepEqual(input.skills,[i%2?'资料整理':'代码复核'])
    assert.throws(()=>resolveInput(db,{...key,postId:contexts[(i+1)%4].postId}),/SCOPE_DENIED/)
  }
  run('select',{targetId:contexts[0].scopeId})
  run('forget',{postId:contexts[0].postId,memoryId})
  assert.throws(()=>resolveInput(db,contexts[0]),/REVISION_CONFLICT/)
  assert.deepEqual(resolveInput(db,address(f.view)).memories,[])
  assert.equal(db.prepare('SELECT COUNT(*) n FROM attempts').get()?.n,0)
})

test('勾选二排除一、同名不同检出、显式授权、局部变化、移动替换、无损解绑',t=>{
  const f=setup(t)
  const {run,root,db,service,intent,selection}=f
  const a=join(root,'甲'),b=join(root,'乙')
  for (const dir of ['前端','服务','小程序']) mkdirSync(join(a,dir),{recursive:true})
  mkdirSync(join(b,'前端'),{recursive:true})
  const file=join(a,'前端','package.json')
  writeFileSync(file,'{}')
  writeFileSync(join(a,'服务','pom.xml'),'<project/>')
  writeFileSync(join(b,'前端','go.mod'),'module sample')
  // 伪造路径、未预览选择、确认前清单漂移均不得新增绑定或项目。
  assert.equal(service.handle(intent('pick',{paths:[a]})).error,'INVALID_REQUEST')
  const choice=run('pick',{},[a]).candidates![0]
  const project={...defaults,name:'导出',botName:'组长'}
  assert.equal(service.handle(intent('project',{...project,selection:[{id:choice.id,alias:'甲'}]})).error,'SOURCE_CHANGED')
  // 关闭建项目弹窗后，即使拿到旧预览编号也不能恢复刚取消的目录授权。
  const canceled=selection(a,['前端'])
  run('cancel')
  assert.equal(service.handle(intent('project',{...project,selection:canceled})).error,'SCOPE_DENIED')
  const stale=selection(a,['前端','服务'])
  writeFileSync(file,'{"changed":1}')
  assert.equal(service.handle(intent('project',{...project,selection:stale})).error,'SOURCE_CHANGED')
  run('project',{...project,selection:selection(a,['前端','服务'])})
  assert.doesNotMatch(JSON.stringify(f.view),/小程序/)
  assert.equal(resolveInput(db,address(f.view)).sources.length,0)
  // 两个同名目录分别识别，Bot 只能看到明确获授的那一份。
  run('bind',{selection:selection(b,['前端'])})
  const [web,backend,other]=f.view.resources
  assert.equal(web.name,other.name)
  assert.notEqual(web.path,other.path)
  assert.deepEqual(other.modules[0].stack,['Go'])
  const key=address(f.view)
  run('configure',{...defaults,postId:key.postId,resources:[web.id]})
  const first=resolveInput(db,address(f.view))
  assert.deepEqual(first.sources.map(row=>row.id),[web.id])
  // 只更新变化模块，其他行保留完整内容及时间。
  writeFileSync(join(a,'前端','index.ts'),'// 虚构变更')
  assert.throws(()=>resolveInput(db,address(f.view)),/SOURCE_CHANGED/)
  run('refresh')
  assert.notEqual(f.view.resources[0].modules[0].version,web.modules[0].version)
  assert.deepEqual(f.view.resources.slice(1),[backend,other])
  // 移动后同名重建也没有原授权；依赖目录的等待步骤暂停，旧索引不可见。
  db.exec('BEGIN')
  registerWork(db,key.scopeId,{id:'文件',title:'核对文件',postId:key.postId,resourceIds:[web.id]})
  db.exec('COMMIT')
  renameSync(join(a,'前端'),join(a,'原件'))
  mkdirSync(join(a,'前端'))
  run('refresh')
  assert.equal(f.view.work[0].status,'已暂停')
  assert.deepEqual(f.view.resources[0].modules,[])
  assert.throws(()=>resolveInput(db,address(f.view)),/SOURCE_CHANGED/)
  const target={resourceId:web.id}
  const {reviewId}=run('impact',{target})
  run('remove',{target,reviewId})
  assert.deepEqual(resolveInput(db,address(f.view)).sources,[])
  assert.equal(readFileSync(join(a,'原件','package.json'),'utf8'),'{"changed":1}')
  assert.equal(service.handle(intent('configure',{...defaults,postId:key.postId,resources:[web.id]})).error,'SCOPE_DENIED')
})

test('撤任预览变化需重看，原入口和回执失效，等待项仅用户可撤回，重任不带回旧记忆',t=>{
  const f=setup(t)
  const {db,run,intent,service}=f
  const botId=f.view.bots[0].id
  run('project',{...defaults,name:'甲',botId,selection:[]})
  const {postId,scopeId}=address(f.view)
  run('remember',{postId,body:'甲原规则'})
  run('appoint',{botName:'乙成员',...defaults})
  const other=f.view.posts[1].id
  const key=address(f.view)
  const target={postId}
  // 模拟核对期间又出现一条依赖链，陈旧影响清单不能用来撤销。
  const old=run('impact',{target})
  run('cancel')
  assert.equal(service.handle(intent('remove',{target,reviewId:old.reviewId})).error,'REVISION_CONFLICT')
  const pending=run('impact',{target})
  db.exec('BEGIN')
  registerWork(db,scopeId,{id:'一',postId,title:'核对',approvalId:'待批准'})
  registerWork(db,scopeId,{id:'二',postId:other,title:'汇总',dependsOn:['一']})
  registerWork(db,scopeId,{id:'三',postId:other,title:'独立事项'})
  db.exec('COMMIT')
  assert.equal(service.handle(intent('remove',{target,reviewId:pending.reviewId})).error,'REVISION_CONFLICT')
  const checked=run('impact',{target})
  assert.deepEqual(checked.impact?.map(row=>row.id),['一','二'])
  run('remove',{target,reviewId:checked.reviewId})
  assert.equal(f.view.scope.leadId,null)
  assert.equal(f.view.scope.leadRevision,2)
  assert.deepEqual(f.view.work.map(row=>row.status),['已暂停','已暂停','等待中'])
  assert.equal(f.view.work[0].approvalExpired,true)
  assert.throws(()=>resolveInput(db,key),/SCOPE_DENIED/)
  run('withdraw',{workId:'一'})
  run('appoint',{...defaults,botId})
  assert.equal(f.view.work[0].status,'已撤回')
  assert.equal(f.view.work[1].status,'已暂停')
  assert.doesNotMatch(JSON.stringify(f.view),/甲原规则/)
  // 原地址不能回落到新任职，重新打开只能先到个人空间。
  assert.equal(service.handle(intent('select',{targetId:scopeId,postId})).error,'SCOPE_DENIED')
  assert.equal(service.handle({op:'open',requestId:randomUUID()}).view?.scope.id,f.personal)
})

test('两项目同名目录的真实输入分开，另一连接撤权后旧窗口与回执均不能再取原作用域资料',t=>{
  const f=setup(t)
  const {run,personal,db,service,intent,root,selection}=f
  const botId=f.view.bots[1].id
  const saved:OrgView[]=[]
  for (const [name,manifest] of [['甲','go.mod'],['乙','tsconfig.json']]) {
    const parent=join(root,name)
    mkdirSync(join(parent,'服务'),{recursive:true})
    writeFileSync(join(parent,'服务',manifest),'虚构')
    writeFileSync(join(parent,'服务','.git'),'gitdir: 仅模拟工作树标记')
    // 甲乙都显式授予本项目的目录。即使同名，引用甲的资源编号也不得通过乙的配置校验。
    run('project',{...defaults,name,botId,selection:selection(parent,['服务'])})
    const postId=f.view.posts[0].id
    if (saved.length) {
      const foreign=intent('configure',{postId,...defaults,resources:[saved[0].resources[0].id]})
      assert.equal(service.handle(foreign).error,'SCOPE_DENIED')
    }
    run('configure',{...defaults,postId,resources:[f.view.resources[0].id]})
    run('remember',{postId,body:name+'的规则'})
    const input=run('input',{postId}).input!
    assert.deepEqual(input.sources[0].modules[0].sources,[manifest,'.git'])
    assert.deepEqual(input.memories.map(item=>item.body),[name+'的规则'])
    saved.push(f.view)
    run('select',{targetId:personal})
  }
  const [a,b]=saved
  run('select',{targetId:a.scope.id})
  const postId=a.posts[0].id
  const draft=intent('draft',{postId,body:'撤权前的甲稿',override:''})
  const latest=service.handle(draft).view!
  const key=address(latest)
  const oldInput=intent('input',key)
  assert.equal(service.handle(oldInput).input?.draft,'撤权前的甲稿')
  // 在另一连接按最新影响清单移出原任，旧窗口不得再凭保存成功的回执查看原文。
  const other=new Records(root,extension)
  t.after(()=>other.db.close())
  const next=new OrganizationService(other.db)
  next.handle({op:'open',requestId:randomUUID()})
  next.handle(intent('select',{scopeId:personal,targetId:key.scopeId}))
  const target={postId}
  const change={target,scopeId:key.scopeId,revision:key.revision}
  const {reviewId}=next.handle(intent('impact',change))
  assert.equal(next.handle(intent('remove',{...change,reviewId})).view?.posts.length,0)
  assert.equal(service.handle(draft).error,'SCOPE_DENIED')
  assert.equal(service.handle(oldInput).error,'REVISION_CONFLICT')
  assert.throws(()=>resolveInput(db,key),/SCOPE_DENIED/)
  // 重载甲只保留在任名单，复用同一公共身份的乙仍可独立取得自己的档案。
  const reopened=run('select',{targetId:key.scopeId}).view!
  assert.doesNotMatch(JSON.stringify(reopened),/撤权前的甲稿|甲的规则/)
  run('select',{targetId:b.scope.id})
  const otherInput=run('input',{postId:b.posts[0].id}).input!
  assert.doesNotMatch(JSON.stringify(otherInput),/甲的规则|go\.mod/)
  assert.deepEqual(otherInput.memories.map(item=>item.body),['乙的规则'])
  assert.equal(service.handle(oldInput).error,'SCOPE_DENIED')
})
