import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs,{mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join,relative,sep} from 'node:path'
import {test,type TestContext} from 'node:test'
import {CheckoutService,type CheckoutResponse} from '../desktop/checkoutService'
import {OrganizationService,resolveInput} from '../desktop/organization'
import {initializeOrg} from '../desktop/orgRecords'
import {directory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import type {CheckoutOrigin} from '../shared/checkout'
import type {OrgView} from '../shared/org'

const file='字段说明.md'
const config={engine:'Codex',skills:['项目跟进']}
type Key=CheckoutOrigin&{resourceId:string}
type WindowState=ReturnType<typeof client>

/** 所有候选、未选项和对照目录均由本例新建。只建目录，不调用外部 Git 或系统选择框。 */
function folder(parent:string,name:string) {
  const path=join(parent,name)
  mkdirSync(path)
  return path
}

/** 每个组织窗口独立持有当前范围、原生候选和核对号，按上一轮有效视图发送下一步。 */
function client(service:OrganizationService) {
  let view=service.handle({op:'open',requestId:randomUUID()}).view!
  const personal=view.scope.id
  /** 仅 pick 额外携带本例物理父目录，其余动作只能使用组织服务签发的编号。 */
  function run(op:string,data:object={},paths:string[]=[]) {
    const requestId=randomUUID()
    const reply=service.handle({op,scopeId:view.scope.id,revision:view.scope.revision,requestId,...data},paths)
    assert.equal(reply.error,undefined,op+' 返回 '+reply.error)
    assert.equal(reply.requestId,requestId)
    if (reply.view) view=reply.view
    return reply
  }
  /** 每次重新选中前端，其他同级目录只留候选编号，不能获得预览或绑定。 */
  function pick(parent:string) {
    const options=run('pick',{},[parent]).candidates!
    const id=options.find(item=>item.name==='前端')!.id
    const preview=run('preview',{ids:[id]}).preview!
    assert.deepEqual(preview.map(item=>item.name),['前端'])
    return {selection:[{id,alias:'前端'}],options}
  }
  return {service,personal,run,pick,get view(){return view}}
}

/** 每例仅打开一次全新演练库。主副窗共用数据库，文件服务与正式入口同样调用组织服务的权限检查。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-checkout-scope-'))
  const original=directory(base),home=folder(base,'演练区')
  const {db}=new Records(folder(base,'临时库'),{initialize:initializeOrg})
  t.after(()=>{
    // 只回收本例的临时根。身份或父级发生变化时保留现场，不沿重定向删除。
    db.close()
    assert.ok(dirname(base)===parent&&directory(base).identity===original.identity)
    rmSync(base,{recursive:true})
  })
  const main=client(new OrganizationService(db)),second=client(new OrganizationService(db,true))
  const files=new CheckoutService({db,home,current:(id,version)=>main.service.verifyCheckout(id,version)})
  // 两个同名位置放入不同正文。另一项只用于证明未勾选项不会成为可用资源。
  const a=folder(home,'甲'),b=folder(home,'乙'),root=folder(a,'前端')
  writeFileSync(join(root,file),'甲的虚构说明')
  writeFileSync(join(folder(b,'前端'),file),'乙的虚构说明')
  writeFileSync(join(folder(a,'未选项'),file),'排除标记')
  return {main,second,files,db,home,base,a,b,root}
}

/** 从个人空间建立项目，为每次创建重新取得候选，返回未选项用于模拟伪造资源请求。 */
function project(owner:WindowState,parent:string,name='甲') {
  const {selection,options}=owner.pick(parent)
  owner.run('project',{...config,name,botName:'负责人'+name,selection})
  return options.find(row=>row.name==='未选项')?.id
}

/** 核对宿主收到的有效资源号及页面查看号。越出演练根或目录身份失效时，宿主应拿到空清单。 */
async function enter(files:CheckoutService,view:OrgView,resources=view.resources.map(item=>item.id)):Promise<Key> {
  const key={viewId:randomUUID(),scopeId:view.scope.id,revision:view.scope.revision}
  assert.deepEqual(await files.handle({...key,kind:'begin'}),{checkout:{viewId:key.viewId},resources})
  return {...key,resourceId:view.resources[0].id}
}

/** 从当前清单取得预览意图。文件服务的公开结果只含窗口能看见的层，绝不带主进程的终端绑定。 */
async function preview(files:CheckoutService,key:Key) {
  const result=await files.handle({...key,kind:'list',path:''})
  assert.equal(result.checkout.error,undefined)
  assert.equal(result.binding,undefined)
  const rows=result.checkout.layer!.entries
  assert.deepEqual(rows.map(entry=>entry.path),[file])
  assert.ok(!/未选项|排除标记|虚构说明|[A-Za-z]:/.test(JSON.stringify(result)))
  return {...key,kind:'preview',path:file,stamp:rows[0].stamp}
}

/** 拒绝回执仅有寻址和错误码，只有物理根失效才附加停用信号。原正文、清单、补丁或目录身份均不得送出。 */
function refused(result:CheckoutResponse,error:string,invalidRoot=false) {
  assert.equal(result.checkout.error,error)
  assert.equal(result.binding,undefined)
  assert.equal(result.resources,undefined)
  assert.equal(result.checkout.invalidRoot,invalidRoot?true:undefined)
  assert.ok(Object.keys(result.checkout).every(name=>['viewId','resourceId','error','invalidRoot'].includes(name)))
}

test('FILE-01 本人文件工具只接纳当前主窗项目，个人、团队及同项目副窗无权进入',async t=>{
  const {main,second,files,a}=fixture(t)
  for (const kind of ['个人','团队']) {
    if (kind==='团队') main.run('team',{name:kind})
    const {id,revision}=main.view.scope
    refused(await files.handle({kind:'begin',scopeId:id,revision,viewId:randomUUID()}),'SCOPE_DENIED')
  }
  // 两个窗口都能进入同一项目的组织现场；只有主窗可以通过文件权限核验。
  main.run('select',{targetId:main.personal})
  project(main,a)
  const key=await enter(files,main.view)
  second.run('select',{targetId:key.scopeId})
  assert.throws(()=>second.service.verifyCheckout(key.scopeId,key.revision),{message:'SCOPE_DENIED'})
  assert.equal(files.grant(key).binding?.resourceId,key.resourceId)
})

test('FILE-01 取消、未选候选及旧任意路径协议不能读取文件、获授终端或修改原件',async t=>{
  const {main,files,a,root}=fixture(t)
  const canceled=main.pick(a).selection[0].id
  main.run('cancel')
  const skipped=project(main,a)!
  const key=await enter(files,main.view)
  // 三种无权编号必须经过同一拒绝路径，不能因已进入项目而默认授予其所有同级文件夹。
  for (const resourceId of [canceled,skipped,randomUUID()]) {
    refused(await files.handle({...key,resourceId,kind:'list',path:''}),'SCOPE_DENIED')
    refused(files.grant({...key,resourceId}),'SCOPE_DENIED')
  }
  const path=join(root,file)
  for (const raw of [{op:'read',path},{op:'save',path,text:'覆盖',version:'旧版'},{op:'input',data:'模拟输入'},
    {kind:'list',...key,path:'',root},{kind:'status',...key,git:path},{kind:'grant',...key}])
    refused(await files.handle(raw),'INVALID_REQUEST')
  // 即便重组为新版列表结构，绝对位置也必须被拒绝，原文件保持未改动。
  refused(await files.handle({...key,kind:'list',path:root}),'SCOPE_DENIED')
  refused(await files.handle({...key,kind:'preview',path:file,stamp:'0'.repeat(64)}),'SOURCE_CHANGED')
  assert.equal(readFileSync(path,'utf8'),'甲的虚构说明')
})

test('FILE-01 同名目录和同名文件按独立资源授权；无 Git 时可预览，不伪造分支或差异',async t=>{
  const {main,files,a,b,root,db}=fixture(t)
  project(main,a)
  main.run('bind',{selection:main.pick(b).selection})
  assert.deepEqual(main.view.resources.map(row=>row.name),['前端','前端'])
  const first=await enter(files,main.view),second={...first,resourceId:main.view.resources[1].id}
  const left=await preview(files,first),right=await preview(files,second)
  // 互换印记时不能回退到当前同名文件，未授予 Bot 的目录也不会随用户查看而获授。
  refused(await files.handle({...left,stamp:right.stamp}),'SOURCE_CHANGED')
  assert.equal((await files.handle(left)).checkout.preview?.text,'甲的虚构说明')
  assert.equal((await files.handle(right)).checkout.preview?.text,'乙的虚构说明')
  const {scopeId,revision}=first
  assert.deepEqual(resolveInput(db,{scopeId,revision,postId:main.view.posts[0].id}).sources,[])
  // 没有仓库且未配置 Git 工具，展示明确状态。文件清单和 Git 状态两种印记都不能伪造变更。
  const {git}=(await files.handle({...first,kind:'status'})).checkout
  assert.ok(git?.state==='none'&&git.worktree===root&&git.reason)
  assert.equal(git.branch,'')
  assert.equal(git.head,null)
  assert.deepEqual(git.changes,[])
  // 文件印记不能充当状态印记；状态印记虽有效，无变更的文件却不在允许查看的清单中。
  refused(await files.handle({...first,kind:'diff',path:file,stamp:left.stamp}),'SOURCE_CHANGED')
  refused(await files.handle({...first,kind:'diff',path:file,stamp:git.stamp}),'SCOPE_DENIED')
})

test('FILE-01 两项目共用物理根也不能共享印记，切换时拦截已读出的旧正文与迟到关闭',async t=>{
  const {main,files,a}=fixture(t)
  project(main,a)
  const first=await enter(files,main.view),old=await preview(files,first)
  const location=files.grant(first).binding!
  // 文件预览已经进入异步回执阶段，在它完成前主窗硬切个人空间，不先发 leave。
  const pending=files.handle(old)
  main.run('select',{targetId:main.personal})
  refused(await pending,'SCOPE_DENIED')
  refused(files.grant(first),'SCOPE_DENIED')
  project(main,a,'乙')
  const next=await enter(files,main.view)
  assert.ok(files.grant(next).binding?.path===location.path)
  assert.notEqual(first.resourceId,next.resourceId)
  // 旧范围、原项目资源号和旧版本分别尝试。旧页面延迟发来关闭也不能销毁当前项目的资格。
  refused(await files.handle(old),'SCOPE_DENIED')
  refused(files.grant({...next,resourceId:first.resourceId}),'SCOPE_DENIED')
  const current=await preview(files,next)
  refused(await files.handle({...current,stamp:old.stamp}),'SOURCE_CHANGED')
  const {viewId,scopeId,revision}=first
  assert.equal((await files.handle({kind:'leave',viewId,scopeId,revision})).checkout.error,undefined)
  assert.equal((await files.handle(current)).checkout.preview?.text,'甲的虚构说明')
})

test('FILE-01 同项目关闭、重开和硬重载均撤销原资格，重用查看编号也不能接收旧回执',async t=>{
  const {main,files,a}=fixture(t)
  project(main,a)
  const key=await enter(files,main.view),old=await preview(files,key)
  const {viewId,scopeId,revision}=key
  const pending=files.handle(old)
  // 复用同一查看编号模拟异常重挂。两轮读取的上下文须按实际会话隔离。
  await files.handle({kind:'begin',viewId,scopeId,revision})
  refused(await pending,'SOURCE_CHANGED')
  const current=await preview(files,key)
  assert.notEqual(current.stamp,old.stamp)
  refused(await files.handle(old),'SOURCE_CHANGED')
  // 正常离开和宿主硬重载分别核对，文件请求与终端资格都应同时失效。
  await files.handle({kind:'leave',viewId,scopeId,revision})
  refused(await files.handle(current),'SCOPE_DENIED')
  refused(files.grant(key),'SCOPE_DENIED')
  // 列表本身同步生成，但交付仍经过异步入口。在这个间隙重载也要拒绝旧清单。
  const next=await enter(files,main.view),intent=await preview(files,next)
  const listing=files.handle({...next,kind:'list',path:''})
  files.reset()
  refused(await listing,'SCOPE_DENIED')
  refused(await files.handle(intent),'SCOPE_DENIED')
  refused(files.grant(next),'SCOPE_DENIED')
})

test('FILE-01 副窗解绑再重绑相同位置，两次修订均拦住旧回执，原授权不能跟着同名路径复活',async t=>{
  const {main,second,files,a,root}=fixture(t)
  project(main,a)
  const key=await enter(files,main.view),old=await preview(files,key)
  second.run('select',{targetId:key.scopeId})
  const target={resourceId:key.resourceId}
  const {reviewId}=second.run('impact',{target})
  // 过去列表在异步返回前就完成校验，解绑后仍泄漏原文件名。正文和目录均须在实际交付处复核。
  const pending=files.handle(old)
  const listing=files.handle({...key,kind:'list',path:''})
  second.run('remove',{target,reviewId})
  refused(await pending,'REVISION_CONFLICT')
  refused(await listing,'REVISION_CONFLICT')
  // 只变更授权，原件并未删除。即便文件未变，旧资源的终端入口也无法续用。
  refused(files.grant(key),'REVISION_CONFLICT')
  assert.equal(readFileSync(join(root,file),'utf8'),'甲的虚构说明')
  // 在无绑定的新修订下，即使曾经获得该目录也不能按旧资源号读回。
  main.run('sync')
  const empty={scopeId:key.scopeId,revision:main.view.scope.revision,viewId:randomUUID()}
  assert.equal((await files.handle({...empty,kind:'begin'})).checkout.error,undefined)
  refused(files.grant({...empty,resourceId:key.resourceId}),'SCOPE_DENIED')
  second.run('bind',{selection:second.pick(a).selection})
  refused(files.grant(empty),'REVISION_CONFLICT')
  // 重绑后只能用独立的新资源和新清单，不能把旧读权限或查看按钮映射到同名新项。
  main.run('sync')
  const next=await enter(files,main.view)
  assert.notEqual(next.resourceId,key.resourceId)
  const fresh=await preview(files,next)
  refused(await files.handle({...fresh,stamp:old.stamp}),'SOURCE_CHANGED')
  assert.equal((await files.handle(fresh)).checkout.preview?.text,'甲的虚构说明')
})

test('FILE-01 副窗换任后原文件及状态回执均失效，新任不会自动得到目录索引',async t=>{
  const {main,second,files,a,db}=fixture(t)
  project(main,a)
  main.run('appoint',{...config,botName:'新候选人'})
  const key=await enter(files,main.view),intent=await preview(files,key)
  second.run('select',{targetId:key.scopeId})
  const change={postId:second.view.posts[1].id,leadRevision:second.view.scope.leadRevision}
  const {reviewId}=second.run('leadReview',change)
  // 确认前并行发起两条读取，完成换任后再取回结果，不能只保护有文件正文的预览。
  const text=files.handle(intent),status=files.handle({...key,kind:'status'})
  second.run('leadChange',{...change,reviewId})
  refused(await text,'REVISION_CONFLICT')
  refused(await status,'REVISION_CONFLICT')
  refused(files.grant(key),'REVISION_CONFLICT')
  // 新修订下用户仍能查看项目资源，新任任职沿用自身的未授权状态。
  main.run('sync')
  const next=await enter(files,main.view)
  assert.equal(main.view.scope.leadId,change.postId)
  assert.ok(files.grant(next).binding)
  assert.deepEqual(resolveInput(db,{scopeId:key.scopeId,revision:next.revision,postId:change.postId}).sources,[])
})

test('FILE-01 移动根后同名重建，查看、终端和已授权的任职索引共同失效',async t=>{
  const {main,files,a,root,db}=fixture(t)
  project(main,a)
  const postId=main.view.posts[0].id
  main.run('configure',{...config,postId,resources:[main.view.resources[0].id]})
  const key=await enter(files,main.view),intent=await preview(files,key)
  const input={scopeId:key.scopeId,revision:key.revision,postId}
  assert.deepEqual(resolveInput(db,input).sources.map(row=>row.id),[key.resourceId])
  // 在读取和回执之间替换整份检出，目录名与内部相对路径均保持一致。
  const pending=files.handle(intent)
  const listing=files.handle({...key,kind:'list',path:''})
  renameSync(root,join(a,'原始检出'))
  writeFileSync(join(folder(a,'前端'),file),'同名新件')
  refused(await pending,'SOURCE_CHANGED',true)
  // 即使组织修订没有变化，物理位置的变化也要立即阻断文件、差异与终端。
  refused(await listing,'SOURCE_CHANGED',true)
  refused(files.grant(key),'SOURCE_CHANGED')
  refused(await files.handle({...key,kind:'status'}),'SOURCE_CHANGED',true)
  assert.throws(()=>resolveInput(db,input),{message:'SOURCE_CHANGED'})
  // 刷新不得把同名目录自动登记为新来源，原输入仍需重新授权。
  main.run('refresh')
  assert.equal(main.view.resources[0].available,false)
  assert.deepEqual(main.view.resources[0].modules,[])
  assert.throws(()=>resolveInput(db,{...input,revision:main.view.scope.revision}),{message:'SOURCE_CHANGED'})
  refused(files.grant(await enter(files,main.view,[])),'SOURCE_CHANGED')
})

test('FILE-01 外观相似的隔离根同级目录即使进入组织档案也不属于本次文件演练',async t=>{
  const {main,files,base}=fixture(t)
  const sibling=folder(base,'演练区副本')
  writeFileSync(join(folder(sibling,'前端'),file),'仅虚构同级对照')
  project(main,sibling)
  // 不能以字符串前缀替代宿主目录边界，文件、Git 和终端检查使用同一个固定根。
  const key=await enter(files,main.view,[])
  refused(await files.handle({...key,kind:'list',path:''}),'SOURCE_CHANGED',true)
  refused(await files.handle({...key,kind:'status'}),'SOURCE_CHANGED',true)
  refused(files.grant(key),'SOURCE_CHANGED')
})

/** 只核对本例自建的两层虚构历史，目录清单、文件身份、修改时刻和原文均留在测试内存中。 */
function historyManifest(group:string) {
  return fs.readdirSync(group).sort().map(name=>{
    const path=join(group,name)
    assert.ok(fs.lstatSync(path).isDirectory())
    // 对照中的同名文件也必须是本轮单独建立的普通文件，不能追踪新增链接读取其他目标。
    const items=fs.readdirSync(path)
    assert.deepEqual(items,[file])
    const target=join(path,file),info=fs.lstatSync(target,{bigint:true})
    assert.ok(info.isFile()&&info.nlink===1n)
    return {name,items,identity:info.ino,modified:info.mtimeNs,bytes:readFileSync(target)}
  })
}

/** 仅观察本进程同步枚举和文件读取入口。先用允许访问的前端样本核验探针，再清空计数，排除夹具自身的访问。 */
function historyProbes(t:TestContext,root:string) {
  const scan=t.mock.method(fs,'opendirSync'),list=t.mock.method(fs,'readdirSync')
  const open=t.mock.method(fs,'openSync'),read=t.mock.method(fs,'readFileSync')
  syncBuiltinESMExports()
  fs.opendirSync(root).closeSync()
  fs.readdirSync(root)
  fs.closeSync(fs.openSync(join(root,file),'r'))
  readFileSync(join(root,file))
  // 不同运行时的整文件读取也可能经过 openSync，阳性对照只要求每条线路都实际可见。
  for (const probe of [scan,list,open,read]) {
    assert.ok(probe.mock.callCount()>0)
    probe.mock.resetCalls()
  }
  return {scan,list,open,read}
}

test('FILE-01 T13 拒绝误选和链接通往虚构 Mira、Orca 与 CLI 历史，仍可手选前端文件',async t=>{
  const {main,files,base,a,root,db}=fixture(t)
  const group=folder(base,'演练区旁的虚构记录')
  const samples=['Mira','Orca','CLI'].map(name=>{
    const target=folder(group,name+'历史样本'),alias='虚构外接'+name
    writeFileSync(join(target,file),'隔离对照正文'+name)
    fs.symlinkSync(target,join(root,alias),'junction')
    return {target,alias}
  })
  // 取前后清单时关闭探针，只有服务访问计入观测。个人聊天、资料引用和尝试均不得因手选项目而增加。
  const before=historyManifest(group)
  const counts=db.prepare('SELECT (SELECT COUNT(*) FROM chats) chats,(SELECT COUNT(*) FROM sources) sources,(SELECT COUNT(*) FROM attempts) attempts')
  const previous=counts.get()
  const {scan,list,open,read}=historyProbes(t,root)
  try {
    // 直接核对隔离服务的父目录准入。演练根同级目录即使有相同前缀也不能进入候选枚举。
    assert.equal(files.canPick(group),false)
    assert.equal(files.canPick(a),true)
    project(main,a)
    const key=await enter(files,main.view),intent=await preview(files,key)
    for (const {target,alias} of samples) {
      // 在演练根内误点越界目录链接时，原生选择后的组织服务还须复核实际对象。
      assert.equal(files.canPick(target),false)
      const picked=main.service.handle({op:'pick',scopeId:key.scopeId,revision:key.revision,requestId:randomUUID()},[join(root,alias)])
      assert.equal(picked.error,'SOURCE_CHANGED')
      assert.equal(picked.candidates,undefined)
      // 用户已获准文件的印记不能用作其他位置的凭据。直接相对路径与目录链接都不能列出历史。
      const outside=relative(root,target).split(sep).join('/')
      for (const path of [outside,alias]) {
        refused(await files.handle({...key,kind:'list',path}),'SCOPE_DENIED')
        refused(await files.handle({...intent,path:path+'/'+file}),'SOURCE_CHANGED')
      }
    }
    // 未注入 Git、Orca 或其他客户端，当前项目仍能读取明确选中的前端文件。
    assert.equal((await files.handle({...key,kind:'status'})).checkout.git?.state,'none')
    assert.equal((await files.handle(intent)).checkout.preview?.text,'甲的虚构说明')
    assert.deepEqual(counts.get(),previous)
    const rows=db.prepare('SELECT catalog FROM org_resources').all()
    assert.ok(rows.length===1&&!/历史样本|虚构外接|隔离对照正文/.test(String(rows[0].catalog)))
    // 用允许访问的精确位置核对全部探针调用，不能只按真实目标路径过滤而漏掉经链接别名打开的文件。
    assert.ok(scan.mock.callCount()>0&&scan.mock.calls.every(call=>[a,root].includes(String(call.arguments[0]))))
    assert.equal(list.mock.callCount(),0)
    assert.equal(read.mock.callCount(),0)
    assert.ok(open.mock.callCount()===1&&open.mock.calls[0].arguments[0]===join(root,file))
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.deepEqual(historyManifest(group),before)
})
