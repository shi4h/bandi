import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {CheckoutService} from '../desktop/checkoutService'
import {FolderChoice} from '../desktop/orgFolders'
import {initializeOrg} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {directory,sameDirectory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import {initializeReview} from '../desktop/reviewRecords'
import {InboxService} from '../desktop/inboxService'
import {isolateProject} from '../desktop/queueState'

/** 本例仅创建一份空库及其旁边的虚构目录。测试结束只回收本次创建且物理身份未变的根。 */
function fixture(t:TestContext,review=false) {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-w20-roots-'))
  const original=directory(root)
  const home=join(root,'商城研发'),child=join(home,'前端'),profile=join(root,'独立空库')
  for(const dir of [home,child,profile])mkdirSync(dir)
  writeFileSync(join(child,'字段说明.md'),'虚构示例',{flag:'wx'})
  // 不构造目录外已有的服务或库，不沿目录联接枚举。组织服务只认此例新建项目。
  const records=new Records(profile,review?{delivery:true,initialize:initializeReview}:{initialize:initializeOrg})
  const {db}=records
  t.after(()=>{
    db.close()
    assert.ok(dirname(root)===parent&&sameDirectory(original))
    rmSync(root,{recursive:true})
  })
  if(review)isolateProject(db,'delivery')
  const org=new OrganizationService(db,false,review,review?new InboxService(records):undefined)
  const files=new CheckoutService({db,home,current:(scope,revision)=>org.verifyCheckout(scope,revision)})
  const scope=org.handle({op:'open',requestId:randomUUID()}).view!.scope
  return {root,home,child,org,files,scope}
}

test('T01 实装库刷新索引后只允许新修订读取工作，旧修订与离开后的工作读取都必须失败',t=>{
  const {scope,home,child,org}=fixture(t,true)
  const request={scopeId:scope.id,revision:scope.revision}
  const [pick]=org.handle({...request,op:'pick',requestId:randomUUID()},[home]).candidates!
  const unknown=join(child,'待识别')
  mkdirSync(unknown)
  // 通过正式选取及预览建立未识别模块，避免在数据库里伪造目录或修订号。
  assert.equal(org.handle({...request,op:'preview',ids:[pick.id],requestId:randomUUID()}).preview?.length,1)
  const before=org.handle({...request,op:'project',name:'虚构服务',botName:'小林',requestId:randomUUID(),
    selection:[{id:pick.id,alias:'前端'}],engine:'Codex',skills:['项目跟进']}).view!
  const target={scopeId:before.scope.id,revision:before.scope.revision}
  assert.deepEqual(before.resources[0].modules[1].stack,['未知'])
  // 主进程先推送队列通知再转发刷新回执。旧修订此时已经失效，错误不能覆盖本次成功提交。
  writeFileSync(join(unknown,'tsconfig.json'),'{}',{flag:'wx'})
  const after=org.handle({...target,op:'refresh',requestId:randomUUID()}).view!
  assert.equal(org.handle({...target,op:'work',requestId:randomUUID()}).error,'REVISION_CONFLICT')
  assert.deepEqual(after.resources[0].modules[1].sources,['待识别/tsconfig.json'])
  assert.deepEqual(after.resources[0].modules[0],before.resources[0].modules[0])
  // 仅同一范围的新修订可读。真正离开后重复读取既不能回到旧项目，也不能获取旧卡片。
  const work={op:'work',scopeId:after.scope.id,revision:after.scope.revision}
  assert.deepEqual(org.handle({...work,requestId:randomUUID()}).work,[])
  assert.equal(org.handle({op:'open',requestId:randomUUID()}).view?.scope.id,scope.id)
  assert.equal(org.handle({...work,requestId:randomUUID()}).error,'SCOPE_DENIED')
})

/** 换掉父目录，再把原先真实子目录放回同一路径。刻意保留子目录身份，排除仅凭子件变更而通过的假阳性。 */
function replaceParent({home,child,root}:ReturnType<typeof fixture>) {
  const old=join(root,'原父目录'),before=directory(child),owner=directory(home)
  assert.ok(dirname(home)===root&&dirname(child)===home)
  renameSync(home,old)
  mkdirSync(home)
  renameSync(join(old,'前端'),child)
  assert.ok(sameDirectory(before)&&!sameDirectory(owner))
}

test('T01 候选签发后更换原父目录，旧编号不能预览，主动重选后才可确认',t=>{
  const current=fixture(t),{home,scope}=current,choice=new FolderChoice()
  const [old]=choice.pick(scope,[home],[])
  replaceParent(current)
  assert.throws(()=>choice.preview(scope,[old.id]),/SOURCE_CHANGED/)
  assert.throws(()=>choice.preview(scope,[old.id]),/SCOPE_DENIED/)
  // 主动重新选择由父目录选择器另行确认，不能自动复用旧候选，也不向窗口发放父目录的物理身份。
  const [fresh]=choice.pick(scope,[home],[])
  assert.notEqual(old.id,fresh.id)
  assert.ok(!('identity' in fresh))
  choice.preview(scope,[fresh.id])
  assert.equal(choice.verify(scope,[{id:fresh.id,alias:'前端'}],[]).length,1)
})

test('T01 已核过预览再重建父目录，原确认令牌及同批候选失效，无目录项目仍能创建',t=>{
  const current=fixture(t),{scope,home}=current,choice=new FolderChoice()
  const [old]=choice.pick(scope,[home],[])
  choice.preview(scope,[old.id])
  replaceParent(current)
  const selection=[{id:old.id,alias:'前端'}]
  // 先核对已预览的确认，再验证原标识已撤销。取消和无目录项目不能依赖任何文件许可。
  assert.throws(()=>choice.verify(scope,selection,[]),/SOURCE_CHANGED/)
  assert.throws(()=>choice.verify(scope,selection,[]),/SCOPE_DENIED/)
  assert.deepEqual(choice.preview(scope,[]),[])
  assert.deepEqual(choice.verify(scope,[],[]),[])
})

test('T01 允许根同名重建后，原父目录、文件查看和终端入口全部拒绝',async t=>{
  const current=fixture(t),{home,child,scope,org,files,root}=current
  const base={scopeId:scope.id,revision:scope.revision}
  const adjacent=join(root,'商城研发对照')
  mkdirSync(adjacent)
  symlinkSync(adjacent,join(home,'外接'),'junction')
  // 相邻同名前缀与越界联接都不是获准子目录，原根和真实子项仍应可选。
  assert.equal(files.canPick(adjacent),false)
  assert.equal(files.canPick(join(home,'外接')),false)
  assert.ok(files.canPick(home)&&files.canPick(child))
  const [picked]=org.handle({...base,op:'pick',requestId:randomUUID()},[home]).candidates!
  const preview=org.handle({...base,op:'preview',requestId:randomUUID(),ids:[picked.id]})
  assert.equal(preview.preview?.length,1)
  // 按本人主动确认的目录创建真实本地项目，先取得可用的文件入口及终端许可，不启动任何终端进程。
  const created=org.handle({...base,op:'project',requestId:randomUUID(),name:'虚构导出',botName:'小林',
    engine:'Codex',skills:['项目跟进'],selection:[{id:picked.id,alias:'前端'}]}).view!
  const page={scopeId:created.scope.id,revision:created.scope.revision,viewId:randomUUID()}
  const key={...page,resourceId:created.resources[0].id}
  assert.deepEqual((await files.handle({...page,kind:'begin'})).resources,[key.resourceId])
  assert.ok(files.grant(key).binding)
  const [entry]=(await files.handle({...key,kind:'list',path:''})).checkout.layer!.entries
  // 替身中叶子目录仍是原件，只有固定允许根才可识别边界变化。不应返回正文、绑定或旧终端回放。
  replaceParent(current)
  assert.ok(!files.canPick(home)&&!files.canPick(child))
  const answer=await files.handle({...key,kind:'preview',path:entry.path,stamp:entry.stamp})
  assert.equal(answer.checkout.error,'SOURCE_CHANGED')
  assert.equal(answer.checkout.invalidRoot,true)
  assert.equal(answer.checkout.preview,undefined)
  assert.equal(files.grant(key).binding,undefined)
  assert.deepEqual((await files.handle({...page,kind:'begin',viewId:randomUUID()})).resources,[])
})
