import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs,{mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {LocalProjects} from '../desktop/localProjects'
import {nativeCheckout} from '../desktop/nativeCheckout'
import {directory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import type {CheckoutOrigin} from '../shared/checkout'
import './nativeOrganization'

const windows={skip:process.platform!=='win32'}
const name='字段说明.txt'

/** 在全新个人库中分别登记两个同名目录，系统搜索路径只指向本例。终端只核对授予结果，不启动进程。 */
function fixture(t:TestContext,tool=false) {
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-native-file-'))
  const original=directory(base),profile=join(base,'个人库'),root=join(base,'甲','前端'),other=join(base,'乙','前端')
  for(const path of [profile,root,other])mkdirSync(path,{recursive:true})
  const records=new Records(profile),path=process.env.PATH
  t.after(()=>{
    records.db.close()
    if(path===undefined)delete process.env.PATH
    else process.env.PATH=path
    // 只清理本例临时目录；不跟随已变动的根，也不借其他用户环境中的 Git 完成测试。
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,original.identity)
    rmSync(base,{recursive:true,force:true})
  })
  const git=join(base,'Git','cmd','git.exe')
  process.env.PATH=tool?dirname(git):''
  if(tool) {
    mkdirSync(dirname(git),{recursive:true})
    writeFileSync(git,'不可执行的本例占位')
  }
  // 服务可先于原生项目入口构造，未挂载目录之前不能从普通聊天取得任何文件资格。
  const files=nativeCheckout(records)
  const {scopeId,botId,chatId:main}=records.locate()
  const projects=records.projects=new LocalProjects(records.db,profile)
  writeFileSync(join(root,name),'仅本次甲')
  writeFileSync(join(other,name),'未选择的乙')
  const a=projects.add(scopeId,botId,root),b=projects.add(scopeId,botId,other)
  const select=(chatId:string)=>records.rememberView({scopeId,chatId})
  return {base,records,files,projects,root,other,main,scopeId,botId,a,b,select,git}
}

/** 通过正常的最近订阅和进入协议签发一份查看，核实主进程只得到该聊天一项资源。 */
async function enter(f:ReturnType<typeof fixture>,chatId=f.a) {
  f.select(chatId)
  const {revision}=f.records.locate({scopeId:f.scopeId,chatId})
  const origin:CheckoutOrigin={viewId:randomUUID(),scopeId:chatId,revision:revision+1}
  const result=await f.files.handle({...origin,kind:'begin'})
  assert.deepEqual(result,{checkout:{viewId:origin.viewId},resources:[chatId]})
  return {...origin,resourceId:chatId}
}

/** 按本轮签发的相对文件和印记构造预览，不用另一个项目的同名原件替代。 */
async function preview(f:ReturnType<typeof fixture>,key:Awaited<ReturnType<typeof enter>>) {
  const answer=await f.files.handle({...key,kind:'list',path:''})
  assert.equal(answer.checkout.error,undefined)
  assert.equal(answer.binding,undefined)
  const entry=answer.checkout.layer!.entries.find(row=>row.path===name)!
  return {...key,kind:'preview' as const,path:entry.path,stamp:entry.stamp}
}

test('个人文件只允许当前打开的项目聊天，普通对话、另一项目和组织资源均无权借用',windows,async t=>{
  const f=fixture(t)
  const begin={kind:'begin',viewId:randomUUID(),scopeId:f.a,revision:1}
  assert.equal((await f.files.handle(begin)).checkout.error,'SCOPE_DENIED')
  f.select(f.main)
  assert.equal((await f.files.handle({...begin,scopeId:f.main})).checkout.error,'SCOPE_DENIED')
  assert.equal(f.files.canPick(f.root),false)
  // 只签发核实过的根给宿主，文件工具不为另一项目代验或回退到组织目录。
  const key=await enter(f)
  assert.equal(f.files.grant(key).binding?.identity,directory(f.root).identity)
  assert.equal(f.files.grant({...key,resourceId:f.b}).checkout.error,'SCOPE_DENIED')
  assert.equal((await f.files.handle({...key,resourceId:f.b,kind:'list',path:''})).checkout.error,'SCOPE_DENIED')
  const request=await preview(f,key)
  assert.equal((await f.files.handle(request)).checkout.preview?.text,'仅本次甲')
  assert.equal((await f.files.handle({...key,kind:'status'})).checkout.git?.state,'none')
  assert.equal((await f.files.handle({...key,kind:'list',path:'../乙'})).checkout.error,'SCOPE_DENIED')
})

test('切换聊天阻断迟到正文和旧终端，切回后仍须重新进入并取得新印记',windows,async t=>{
  const f=fixture(t),key=await enter(f),request=await preview(f,key)
  const pending=f.files.handle(request)
  f.select(f.b)
  const stale=await pending
  assert.equal(stale.checkout.error,'SCOPE_DENIED')
  assert.equal(stale.checkout.preview,undefined)
  // 旧页的文件、终端列表与交互均失效，获取新页也不能重用旧预览签名。
  f.select(f.a)
  assert.equal(f.files.grant({...key,resourceId:undefined}).checkout.error,'SCOPE_DENIED')
  assert.equal(f.files.grant(key).binding,undefined)
  const fresh=await enter(f)
  await preview(f,fresh)
  assert.equal((await f.files.handle({...request,...fresh})).checkout.error,'SOURCE_CHANGED')
  await f.files.handle({kind:'leave',scopeId:key.scopeId,viewId:key.viewId,revision:key.revision})
  assert.equal(f.files.grant(fresh).binding?.resourceId,f.a)
})

test('解除并重加同一物理目录只保留聊天，不能从同号旧修订恢复文件或终端',windows,async t=>{
  const f=fixture(t),key=await enter(f),request=await preview(f,key)
  f.projects.remove({scopeId:f.scopeId,chatId:f.a})
  // 模拟解绑时窗口未得到通知，重新添加期间也没有任何一次旧页查询。
  assert.equal(f.projects.add(f.scopeId,f.botId,f.root),f.a)
  assert.equal(f.files.grant(key).checkout.error,'REVISION_CONFLICT')
  assert.equal((await f.files.handle(request)).checkout.error,'SCOPE_DENIED')
  const {viewId,scopeId,revision}=key
  assert.equal((await f.files.handle({kind:'begin',scopeId,viewId,revision})).checkout.error,'REVISION_CONFLICT')
  const fresh=await enter(f)
  assert.equal(fresh.revision,revision+1)
  assert.equal(f.files.grant(fresh).binding?.identity,directory(f.root).identity)
  assert.equal((await f.files.handle({...request,...fresh})).checkout.error,'SOURCE_CHANGED')
})

test('任职改变、当前人员停用及原生关联缺失均不得发出查看绑定',windows,async t=>{
  const f=fixture(t),key=await enter(f)
  f.records.db.prepare('UPDATE posts SET permission=permission+1 WHERE scope=? AND bot=?').run(f.scopeId,f.botId)
  assert.equal(f.files.grant(key).checkout.error,'SCOPE_DENIED')
  const fresh=await enter(f)
  f.records.db.prepare('UPDATE posts SET active=0 WHERE scope=? AND bot=?').run(f.scopeId,f.botId)
  assert.equal(f.files.grant(fresh).checkout.error,'SCOPE_DENIED')
  f.records.db.prepare('UPDATE posts SET active=1 WHERE scope=? AND bot=?').run(f.scopeId,f.botId)
  const selected=await enter(f)
  f.projects.remove({scopeId:f.scopeId,chatId:f.a})
  assert.equal(f.files.grant(selected).checkout.error,'SCOPE_DENIED')
})

test('祖先重定向时不访问替身内的文件，物理根恢复后旧页依然无权继续',windows,async t=>{
  const f=fixture(t),key=await enter(f),request=await preview(f,key)
  const parent=dirname(f.root),moved=join(f.base,'原位置')
  renameSync(parent,moved)
  symlinkSync(dirname(f.other),parent,'junction')
  const spy=t.mock.method(fs,'lstatSync')
  const result=await f.files.handle(request)
  // 检出父级为联接后不能进入未知目标，即使目标也有同名目录和文件。
  assert.equal(result.checkout.error,'SOURCE_CHANGED')
  assert.equal(result.checkout.invalidRoot,true)
  assert.equal(result.checkout.preview,undefined)
  assert.ok(!spy.mock.calls.some(({arguments:[arg]})=>arg===f.root||arg===f.other))
  unlinkSync(parent)
  renameSync(moved,parent)
  assert.equal(f.files.grant(key).checkout.error,'SOURCE_CHANGED')
  assert.ok(f.files.grant(await enter(f)).binding)
})

test('个人 Git 不查其他项目的工作树登记，替换工具后保留文件功能',windows,async t=>{
  const f=fixture(t,true),key=await enter(f)
  const admin=join(f.other,'.git','worktrees','sample')
  writeFileSync(join(f.root,'.git'),'gitdir: '+admin+'\n')
  const spy=t.mock.method(fs,'lstatSync')
  const refused=await f.files.handle({...key,kind:'status'})
  assert.equal(refused.checkout.error,'SCOPE_DENIED')
  assert.equal(refused.checkout.git,undefined)
  assert.ok(!spy.mock.calls.some(({arguments:[arg]})=>String(arg).startsWith(f.other)))
  // 只用普通占位文件核对身份变化；没有任何真实 Git、登录、引擎或手动终端调用。
  writeFileSync(f.git,'工具身份发生改变')
  assert.equal((await f.files.handle({...key,kind:'status'})).checkout.error,'SOURCE_CHANGED')
  assert.equal((await f.files.handle(await preview(f,key))).checkout.preview?.text,'仅本次甲')
})
