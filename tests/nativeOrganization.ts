import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import fs,{mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {nativeCheckout} from '../desktop/nativeCheckout'
import {initializeNativeDelivery} from '../desktop/nativeDeliveryRecords'
import {initializeNativeQueue} from '../desktop/nativeQueueChanges'
import {initializeNativeRuns} from '../desktop/nativeRunLog'
import {OrganizationService,resolveInput} from '../desktop/organization'
import {initializeOrganizationQuestions} from '../desktop/organizationQuestionStore'
import {bindings} from '../desktop/orgFolders'
import {initializeOrg} from '../desktop/orgRecords'
import {registerWork} from '../desktop/orgWork'
import {directory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import type {ToolSettings} from '../shared/local'
import {skills} from '../shared/orgSkills'
import {orgLabel,orgPostLabel} from '../shared/orgLabels'

const windows={skip:process.platform!=='win32'}
const config={engine:'Codex',skills:[...skills]}
const lead={...config,botName:'项目负责人',name:'同名项目'}
const source='入口.ts'

/** 分工页只列可授权项时仍按完整清单识别同名。任职和目录同用短号，空缺或历史署名不按名字补成现任。 */
test('同名目录与任职短号始终可区分，唯一名称和空缺保留原署名',()=>{
  const first={id:'0011abcdef',name:'展台'},second={id:'0022abcdef',name:'展台'}
  const members=[first,second,{id:'0033abcdef',name:'复核'}]
  assert.equal(orgLabel(first,members),'展台 · 11abcdef')
  assert.equal(orgLabel(second,members),'展台 · 22abcdef')
  assert.equal(orgLabel(members[2],members),'复核')
  // 撤任后只剩同名现任时，原编号仍可追溯。只有无任职编号的空缺不允许回填。
  assert.equal(orgPostLabel({postId:first.id,name:first.name},[second]),'展台 · 11abcdef')
  assert.equal(orgPostLabel({postId:null,name:first.name},[second]),first.name)
  assert.equal(orgLabel(second,[second]),second.name)
})

/** 仅用本轮的虚构库、两个同名检出与可控制的检测结果。所有选择走宿主 paths，页面不持有目录授权。 */
function setup(t:TestContext,git?:string) {
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-org-files-')),origin=directory(base)
  const profile=join(base,'本机库'),a=join(base,'甲','前端'),b=join(base,'乙','前端')
  for(const path of [profile,a,b])mkdirSync(path,{recursive:true})
  writeFileSync(join(a,source),'// 甲的资料')
  writeFileSync(join(b,source),'// 乙的资料')
  // 只有显式提供的 Git 能进入本例。普通测试清空查找路径，不调用本机客户端、终端程序或凭据。
  const path=process.env.PATH
  process.env.PATH=git?dirname(git):''
  // 与 Windows 工作区使用同一个库标识和表结构，不能借旧组织试验库恰好存在的表掩盖新版初始化问题。
  const records=new Records(profile,{nativeWork:true,chatIsolation:true,initialize(db,scope){
    initializeOrg(db,scope)
    initializeOrganizationQuestions(db)
    initializeNativeQueue(db)
    initializeNativeDelivery(db)
    initializeNativeRuns(db)
  }})
  const {db}=records,service=new OrganizationService(db),files=nativeCheckout(records,service)
  t.after(()=>{
    db.close()
    if(path===undefined)delete process.env.PATH
    else process.env.PATH=path
    // 只回收本次创建、经确认身份未发生变化的临时父目录，不对原有项目或用户记录执行清理。
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,origin.identity)
    rmSync(base,{recursive:true,force:true})
  })
  const settings:ToolSettings={choice:'',versions:{},busy:false,roles:{development:{engine:'',model:''},review:{engine:'',model:''}}}
  service.bindNativeTools(()=>settings)
  let view=service.handle({op:'open',requestId:randomUUID()}).view!
  const personal=view.scope.id
  /** 按最后一份成功视图发出请求，保留不带业务输入的失败回执用于越权和冲突断言。 */
  function request(op:string,data:object={},paths:string[]=[]) {
    const reply=service.handle({requestId:randomUUID(),scopeId:view.scope.id,revision:view.scope.revision,op,...data},paths)
    if(reply.view)view=reply.view
    return reply
  }
  /** 成功请求必须明确无错误。任何失败不能被当作空列表、无权限或配置已保存。 */
  function run(op:string,data:object={},paths:string[]=[]) {
    const reply=request(op,data,paths)
    assert.equal(reply.error,undefined,op+' 返回 '+reply.error)
    return reply
  }
  /** 预览只传候选号，别名故意相同，验证授权按稳定编号而非名称。 */
  function selection(paths=[a,b]) {
    const ids=run('pick',{direct:true},paths).candidates!.map(row=>row.id)
    return run('preview',{ids}).preview!.map(({id,name})=>({id,alias:name}))
  }
  /** 每次重新进入签发独立查看凭据，核对宿主允许的实际资源清单。 */
  async function enter() {
    const key={scopeId:view.scope.id,revision:view.scope.revision,viewId:randomUUID()}
    const reply=await files.handle({...key,kind:'begin'})
    assert.equal(reply.checkout.error,undefined)
    assert.deepEqual(reply.resources,view.resources.filter(row=>row.available||row.needsRefresh).map(row=>row.id))
    return key
  }
  return {base,a,b,personal,db,service,files,settings,request,run,selection,enter,get view(){return view}}
}

test('新库无客户端可创建零目录项目与初始草案，检查只使用宿主公开状态',windows,async t=>{
  const f=setup(t),{service,settings,run}=f
  assert.throws(()=>service.bindNativeTools(()=>settings),/SCOPE_DENIED/)
  const other=new OrganizationService(f.db)
  const scope=other.handle({op:'open',requestId:randomUUID()}).view!.scope
  // 演练入口和副窗均不能自行升级为原生多选入口。
  const key={requestId:randomUUID(),scopeId:scope.id,revision:scope.revision}
  assert.equal(other.handle({...key,op:'pick',direct:true},[f.a]).error,'SCOPE_DENIED')
  assert.throws(()=>new OrganizationService(f.db,true).bindNativeTools(()=>settings),/SCOPE_DENIED/)
  run('project',{...lead,selection:[]})
  assert.deepEqual(f.view.posts[0].skills,skills)
  assert.deepEqual(f.view.resources,[])
  await f.enter()
  run('draft',{postId:f.view.scope.leadId,body:'先整理这份需求',override:''})
  assert.equal(f.view.posts[0].draft,'先整理这份需求')
  const missing=run('engineCheck').engineCheck!
  assert.equal(missing.local?.choice,'')
  assert.ok(missing.clients.every(row=>row.status==='未检测到'))
  // 同一修订重新读取。不得因另一个引擎可用而自动选择它或伪造上游登录成功。
  settings.choice='Antigravity'
  settings.versions.Antigravity='模拟版本'
  const check=run('engineCheck').engineCheck!
  assert.equal(check.local?.choice,'Antigravity')
  assert.equal(check.clients.find(row=>row.engine==='Antigravity')?.version,'模拟版本')
  assert.equal(check.clients.find(row=>row.engine==='Codex')?.status,'未检测到')
  assert.doesNotMatch(JSON.stringify(check),/先整理这份需求/)
})

test('原生交付的访问印记独立于原审批，只绑定本次进入的个人或项目，不给团队及旧页面',windows,t=>{
  const f=setup(t),{service,run,personal}=f
  const own=service.nativeOwner(personal)
  assert.throws(()=>service.actionOwner(personal),/SCOPE_DENIED/)
  assert.throws(()=>service.verifyCheckout(personal,f.view.scope.revision),/SCOPE_DENIED/)
  run('team',{name:'测试组'})
  assert.throws(()=>service.nativeOwner(personal),/SCOPE_DENIED/)
  assert.throws(()=>service.nativeOwner(f.view.scope.id),/SCOPE_DENIED/)
  // 同一范围重新进入须换印记，切换原审批不能用来冒领本机交付授权。
  run('select',{targetId:personal})
  assert.notEqual(service.nativeOwner(personal),own)
  run('project',{...lead,selection:[]})
  const id=f.view.scope.id,owner=service.nativeOwner(id)
  assert.notEqual(owner,service.actionOwner(id))
  service.detachReview()
  assert.equal(service.nativeOwner(id),owner)
  run('select',{targetId:id})
  assert.notEqual(service.nativeOwner(id),owner)
  service.resetBrief()
  assert.throws(()=>service.nativeOwner(id),/SCOPE_DENIED/)
})

test('直接选择只展开本人勾选项，取消、替换、重复和未获授的候选不能进入新项目',windows,t=>{
  const f=setup(t),{request,run,a,b,db}=f
  assert.equal(request('pick',{direct:true,paths:[a]}).error,'INVALID_REQUEST')
  assert.equal(request('pick',{direct:true},[a,a.toUpperCase()]).error,'INVALID_REQUEST')
  assert.equal(request('pick',{direct:true},Array(25).fill(a)).error,'SOURCE_LIMIT')
  assert.equal(request('pick',{direct:true},[join(a,'不存在')]).error,'SOURCE_CHANGED')
  const [first,other]=run('pick',{direct:true},[a,b]).candidates!
  renameSync(b,join(f.base,'未选择'))
  run('preview',{ids:[first.id]})
  // 取消的一项被移走不影响已核对的原件。强行额外授予它则必须回滚整份项目、任职和目录。
  const selection=[{id:first.id,alias:'前端'}]
  assert.equal(request('project',{...lead,selection,grants:[first.id,other.id]}).error,'SCOPE_DENIED')
  assert.equal(db.prepare('SELECT COUNT(*) n FROM org_resources').get()?.n,0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM org_scopes').get()?.n,1)
  run('preview',{ids:[]})
  assert.equal(request('project',{...lead,selection}).error,'SOURCE_CHANGED')
  run('preview',{ids:[first.id]})
  renameSync(a,join(f.base,'原件'))
  mkdirSync(a)
  assert.equal(request('project',{...lead,selection}).error,'SOURCE_CHANGED')
  assert.equal(request('preview',{ids:[first.id]}).error,'SCOPE_DENIED')
})

test('同名多仓首任、追加任职及跨项目复用分别授权，解绑后重新选择不给回旧权限',windows,t=>{
  const f=setup(t),{run,request}=f,selection=f.selection()
  run('project',{...lead,selection,grants:[selection[1].id]})
  const [a,b]=f.view.resources
  assert.equal(a.name,b.name)
  assert.notEqual(a.id,b.id)
  assert.deepEqual(f.view.posts[0].resources,[b.id])
  run('appoint',{...config,botId:'research',grants:[a.id]})
  assert.deepEqual(f.view.posts[1].resources,[a.id])
  const original=f.view.scope.id
  run('select',{targetId:f.personal})
  // 同一检出位置和同一公共身份可由另一项目独立使用，但不能出借授权、联系人、草稿或资源号。
  run('project',{...lead,selection:f.selection([f.a])})
  assert.notEqual(f.view.resources[0].id,a.id)
  assert.deepEqual(f.view.posts[0].resources,[])
  assert.equal(request('appoint',{...config,botId:'research',grants:[a.id]}).error,'SCOPE_DENIED')
  run('appoint',{...config,botId:'research'})
  assert.deepEqual(f.view.posts[1].resources,[])
  assert.equal(request('refresh',{resourceId:a.id}).error,'SCOPE_DENIED')
  run('select',{targetId:original})
  const target={resourceId:a.id}
  const {reviewId}=run('impact',{target})
  run('remove',{target,reviewId})
  run('bind',{selection:f.selection([f.a])})
  assert.notEqual(f.view.resources[1].id,a.id)
  assert.deepEqual(f.view.posts[1].resources,[])
  assert.deepEqual(f.view.posts[0].resources,[b.id])
})

test('撤销任职后按原编号直接读取目录也必须为空，同一公共身份在另一项目的授权保持独立',windows,t=>{
  const f=setup(t),{run,db}=f
  /** 刻意复用同一个公共 Bot 和同一物理检出，授权号与任职必须按项目重新建立。 */
  function create() {
    const selection=f.selection([f.a])
    run('project',{...lead,selection})
    const resource=f.view.resources[0].id
    run('appoint',{...config,botId:'research',grants:[resource]})
    return {scope:f.view.scope.id,post:f.view.posts[1].id,resource}
  }
  const a=create()
  run('select',{targetId:f.personal})
  const b=create()
  run('select',{targetId:a.scope})
  assert.equal(bindings(db,a.scope,a.post)[0].id,a.resource)
  // 原权限记录可供历史核对，不得在实时读取时成为继续使用原目录的凭据。
  const target={postId:a.post}
  run('remove',{target,reviewId:run('impact',{target}).reviewId})
  assert.equal(bindings(db,a.scope,a.post).length,0)
  assert.equal(bindings(db,a.scope)[0].id,a.resource)
  assert.equal(bindings(db,b.scope,b.post)[0].id,b.resource)
  run('appoint',{...config,botId:'research'})
  assert.equal(bindings(db,a.scope,f.view.posts[1].id).length,0)
  assert.equal(bindings(db,a.scope,a.post).length,0)
})

test('Windows 未改配置的重复确认不更换任职权限、访问印记或项目修订，真实变化和旧修订仍须核对',windows,t=>{
  const f=setup(t),{run,request,service}=f,selection=f.selection()
  run('project',{...lead,selection,grants:selection.map(item=>item.id)})
  const {scope,posts:[post]}=f.view,owner=service.nativeOwner(scope.id)
  const data={requestId:randomUUID(),postId:post.id,engine:post.engine,
    skills:[...post.skills].reverse(),resources:[...post.resources].reverse()}
  // 还原勾选顺序不属于授权变化，不能仅因用户查看配置就使旧工作与原任务联系人失效。
  run('configure',data)
  run('configure',data)
  assert.equal(f.view.posts[0].permission,post.permission)
  assert.equal(f.view.scope.revision,scope.revision)
  assert.equal(service.nativeOwner(scope.id),owner)
  assert.equal(request('configure',{...data,engine:'Antigravity'}).error,'REQUEST_CONFLICT')
  // 真实变更仍推进权限，之后即便内容相同也不能跳过旧窗口、其他任职或无效能力的核验。
  const updated={...data,engine:'Antigravity',requestId:randomUUID()}
  run('configure',updated)
  assert.equal(f.view.posts[0].permission,post.permission+1)
  assert.equal(request('configure',{...updated,requestId:randomUUID(),revision:scope.revision}).error,'REVISION_CONFLICT')
  assert.equal(request('configure',{...updated,requestId:randomUUID(),postId:randomUUID()}).error,'SCOPE_DENIED')
  assert.equal(request('configure',{...updated,requestId:randomUUID(),skills:['项目跟进','项目跟进']}).error,'INVALID_REQUEST')
})

test('手动重建只刷新本次选择的原件，暂停受影响旧分工并保留本人查看实时变动的资格',windows,async t=>{
  const f=setup(t),{run,request,db}=f,selection=f.selection()
  run('project',{...lead,selection,grants:selection.map(row=>row.id)})
  const [a,b]=f.view.resources,scopeId=f.view.scope.id,postId=f.view.posts[0].id
  db.exec('BEGIN')
  registerWork(db,scopeId,{id:'甲',postId,title:'开发',resourceIds:[a.id],approvalId:'旧许可'})
  registerWork(db,scopeId,{id:'复核',postId,title:'复核',dependsOn:['甲']})
  registerWork(db,scopeId,{id:'乙',postId,title:'另一个仓库',resourceIds:[b.id]})
  db.exec('COMMIT')
  // 两仓先后变动，索引不能在打开页面时静默替换，旧输入必须在全部相关目录重核后才能重新生成。
  for(const row of [a,b])writeFileSync(join(row.path,source),'// 已更新的资料')
  run('sync')
  assert.ok(f.view.resources.every(row=>!row.available&&row.needsRefresh&&!row.modules.length))
  const key={...await f.enter(),resourceId:a.id}
  assert.ok(f.files.grant(key).binding)
  const before={scopeId,postId,revision:f.view.scope.revision}
  assert.throws(()=>resolveInput(db,before),/SOURCE_CHANGED/)
  assert.equal(request('refresh').error,'INVALID_REQUEST')
  run('refresh',{resourceId:a.id})
  assert.equal(f.files.grant(key).checkout.error,'REVISION_CONFLICT')
  assert.equal(f.view.resources[0].available,true)
  assert.equal(f.view.resources[1].needsRefresh,true)
  assert.deepEqual(f.view.work.map(row=>row.status),['已暂停','已暂停','等待中'])
  assert.equal(f.view.work[0].approvalExpired,true)
  assert.match(f.view.work[0].reason,/索引已更新/)
  assert.throws(()=>resolveInput(db,before),/REVISION_CONFLICT/)
  run('refresh',{resourceId:b.id})
  assert.equal(resolveInput(db,{...before,revision:f.view.scope.revision}).sources.length,2)
  // 同名替身不能通过刷新接管先前的权限。用户需解绑后重新选择，再另行授权。
  renameSync(f.a,join(f.base,'已移动'))
  mkdirSync(f.a)
  run('refresh',{resourceId:a.id})
  assert.equal(f.view.resources[0].available,false)
  assert.equal(f.view.resources[0].needsRefresh,undefined)
  assert.equal(f.view.resources[1].available,true)
})

test('甲乙甲切换、重载和晚到正文不能借同一原件继续旧查看或向原终端输入',windows,async t=>{
  const f=setup(t),{files,run}=f
  run('project',{...lead,selection:f.selection()})
  const [a,b]=f.view.resources,key=await f.enter()
  const first={...key,resourceId:a.id},other={...key,resourceId:b.id}
  assert.equal(files.grant(first).binding?.path,f.a)
  assert.equal(files.grant(other).binding?.path,f.b)
  const layer=await files.handle({...first,kind:'list',path:''})
  const {path,stamp}=layer.checkout.layer!.entries.find(row=>row.path===source)!
  const read={...first,kind:'preview',path,stamp}
  assert.equal((await files.handle(read)).checkout.preview?.text,'// 甲的资料')
  assert.equal((await files.handle({...read,...other})).checkout.error,'SOURCE_CHANGED')
  // 在文件异步读取期间完成两次切换。即使当前修订未变，原回执的正文也不能进入新页面。
  const pending=files.handle(read)
  run('select',{targetId:f.personal})
  run('project',{...lead,selection:f.selection([f.a])})
  const foreign=f.view.resources[0].id
  run('select',{targetId:key.scopeId})
  assert.equal(f.view.scope.revision,key.revision)
  const stale=await pending
  assert.equal(stale.checkout.preview,undefined)
  assert.equal(stale.checkout.error,'SCOPE_DENIED')
  assert.equal(files.grant(first).checkout.error,'SCOPE_DENIED')
  const fresh=await f.enter()
  assert.equal(files.grant({...fresh,resourceId:foreign}).checkout.error,'SCOPE_DENIED')
  assert.equal(files.grant({...fresh,resourceId:a.id}).binding?.path,f.a)
  f.service.resetBrief()
  assert.equal(files.grant({...fresh,resourceId:a.id}).checkout.error,'SCOPE_DENIED')
})

test('一个同名根的上级被改为联接时不探测替身，另一仓与手动终端仍可独立使用',windows,async t=>{
  const f=setup(t),{files,run}=f
  run('project',{...lead,selection:f.selection()})
  const [a,b]=f.view.resources,key=await f.enter()
  const parent=dirname(f.a),moved=join(f.base,'原父目录')
  renameSync(parent,moved)
  symlinkSync(dirname(f.b),parent,'junction')
  const spy=t.mock.method(fs,'lstatSync')
  const answer=await files.handle({...key,kind:'list',resourceId:a.id,path:''})
  assert.equal(answer.checkout.invalidRoot,true)
  assert.ok(!spy.mock.calls.some(({arguments:[path]})=>path===f.a||path===f.b))
  assert.equal(files.grant({...key,resourceId:b.id}).binding?.path,f.b)
  // 恢复物理位置并不能解封旧页，回到项目后必须重新签发。
  unlinkSync(parent)
  renameSync(moved,parent)
  assert.equal(files.grant({...key,resourceId:a.id}).checkout.error,'SOURCE_CHANGED')
  assert.equal(files.grant({...await f.enter(),resourceId:a.id}).binding?.path,f.a)
})

const git=process.env.BANDI_TEST_GIT
test('原生多仓只对本次指定的 Git 检出生成状态，不向上探测同名普通目录',{skip:windows.skip||!git},async t=>{
  assert.ok(git&&isAbsolute(git))
  const f=setup(t,git),{base,files}=f
  const empty=join(base,'空模板')
  mkdirSync(empty)
  // 不联网、不提交、不写真实配置。全新初始仓库只有一份未跟踪的虚构文本，另一个目录没有 Git。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:base,USERPROFILE:base,
    XDG_CONFIG_HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(base,'空配置'),GIT_ATTR_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CEILING_DIRECTORIES:base,LC_ALL:'C'}
  execFileSync(git,['init','-b','main','--template='+empty],{env,cwd:f.a,windowsHide:true,timeout:10000,stdio:'pipe'})
  f.run('project',{...lead,selection:f.selection()})
  const [a,b]=f.view.resources,key=await f.enter()
  const status=await files.handle({...key,kind:'status',resourceId:a.id})
  assert.equal(status.checkout.git?.state,'ready')
  assert.equal(status.checkout.git?.branch,'main')
  assert.deepEqual(status.checkout.git?.changes.map(row=>row.path),[source])
  assert.equal((await files.handle({...key,kind:'status',resourceId:b.id})).checkout.git?.state,'none')
})
