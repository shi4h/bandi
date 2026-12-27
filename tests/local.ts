import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {randomUUID} from 'node:crypto'
import {Channel,trusted} from '../desktop/channel'
import {matches} from '../shared/view'
import {DatabaseSync} from 'node:sqlite'
import {Records} from '../desktop/records'

/** 每次独立分配临时根，所有样本均为虚构数据。 */
export function fresh() {
  return fs.mkdtempSync(join(tmpdir(),'bandi-test-'))
}

test('BASE-01 两次打开只产生一份身份，未知尝试不重发，外部历史零枚举',t=>{
  const root=fresh()
  const history=join(root,'虚构外部历史')
  fs.mkdirSync(history)
  fs.writeFileSync(join(history,'样本'),'外部记录')
  // 先用阳性样本验证枚举与打开的观测点，随后不计入被测两次启动。
  const probes=[t.mock.method(fs,'readdirSync'),t.mock.method(fs,'openSync'),t.mock.method(fs,'opendirSync')]
  syncBuiltinESMExports()
  fs.readdirSync(history)
  fs.closeSync(fs.openSync(join(history,'样本'),'r'))
  fs.opendirSync(history).closeSync()
  // 观测限于应用层同步文件入口，SQLite 原生文件句柄由独立库路径限定。
  for(const probe of probes) {
    assert.equal(probe.mock.callCount(),1)
    probe.mock.resetCalls()
  }
  const first=new Records(root)
  const start=first.snapshot()
  // 不合法的归属不能产生记录，合法未知样本保留原调用次数。
  const insert=first.db.prepare("INSERT INTO attempts VALUES('test',?,?,'unknown',1)")
  assert.throws(()=>insert.run('乙',start.chatId),/FOREIGN KEY/)
  insert.run(start.scopeId,start.chatId)
  first.db.close()
  const second=new Records(root)
  assert.deepEqual({...second.snapshot(),tools:start.tools},{...start,pending:1})
  // 重启不重新播种个人空间、身份、能力或任职，也不能将未知尝试写为失败。
  for(const table of ['scopes','bots','posts','skills','attempts'])
    assert.equal(second.db.prepare('SELECT count(*) n FROM '+table).get()?.n,1)
  assert.deepEqual({...second.db.prepare('SELECT state,calls FROM attempts').get()},{state:'unknown',calls:1})
  assert.equal(second.snapshot({...start,chatId:start.chats[1].chatId}).pending,0)
  // 空范围、伪造聊天与撤职后重开均拒绝，不复制或泄露原聊天。
  for(const address of [{...start,scopeId:''},{...start,scopeId:'乙'},{...start,chatId:'乙'}])
    assert.throws(()=>second.snapshot(address),/SCOPE_DENIED/)
  second.db.exec('UPDATE posts SET active=0')
  second.db.close()
  const revoked=new Records(root)
  assert.throws(()=>revoked.snapshot(),/SCOPE_DENIED/)
  revoked.db.close()
  for(const probe of probes) assert.equal(probe.mock.callCount(),0)
})

for (const version of [1,2,3,4,5,6]) test('BASE-01 拒绝 P1 版本 '+version+'，原文件字节不变',()=>{
  const root=fresh(), path=join(root,'bandi-p1.sqlite')
  const sample=new DatabaseSync(path)
  // 只在独立临时目录模拟已带个人草稿的旧版标记，禁止对真实文件执行升级或重建。
  sample.exec(`PRAGMA application_id=0x42445031; PRAGMA user_version=${version};
    CREATE TABLE chats(body TEXT); INSERT INTO chats VALUES('虚构旧草稿')`)
  sample.close()
  const original=fs.readFileSync(path)
  assert.throws(()=>new Records(root),/DATABASE_CONFLICT/)
  assert.deepEqual(fs.readFileSync(path),original)
  assert.deepEqual(fs.readdirSync(root),['bandi-p1.sqlite'])
})

test('BASE-01 同名陌生文件拒绝初始化且原字节不变',()=>{
  const root=fresh(), path=join(root,'bandi-p1.sqlite')
  fs.writeFileSync(path,'虚构未知版本')
  assert.throws(()=>new Records(root))
  assert.equal(fs.readFileSync(path,'utf8'),'虚构未知版本')
})


test('BASE-02 窗口、主框架、页面与白名单必须全部匹配',()=>{
  const owner={},url='file:///test/index.html',frame={url}
  const event={sender:owner,senderFrame:frame}
  assert.ok(trusted(owner,event,frame,url))
  // 同源其他窗口、子框架、导航和销毁分别拒绝。
  assert.ok(!trusted({},event,frame,url))
  assert.ok(!trusted(owner,event,{url},url))
  assert.ok(!trusted(owner,event,frame,url+'?extra'))
  assert.ok(!trusted(owner,{...event,senderFrame:null},null,url))
  const store=new Records(fresh()), service=new Channel(store)
  for(const cmd of [{op:'read'},{op:'terminal'},{op:'shutdown'},{op:'workspace.open',requestId:randomUUID(),path:'test'}])
    assert.equal(service.handle(cmd).error,'INVALID_REQUEST')
  store.db.close()
})

test('BASE-02 重连补齐，重复订阅和过时解绑不改变尝试，迟到响应丢弃',()=>{
  const store=new Records(fresh()), service=new Channel(store)
  const state=service.handle({op:'workspace.open',requestId:randomUUID()}).snapshot!
  const first={op:'view.subscribe',requestId:randomUUID(),viewId:randomUUID(),scopeId:state.scopeId,chatId:state.chatId,revision:0}
  const old=service.handle(first)
  assert.equal(service.handle(first).snapshot?.chatId,old.snapshot?.chatId)
  // 非所属范围或将来的修订号不能获得快照。
  assert.equal(service.handle({...first,scopeId:randomUUID()}).error,'SCOPE_DENIED')
  assert.equal(service.handle({...first,revision:1}).error,'REVISION_CONFLICT')
  const next={...first,requestId:randomUUID(),viewId:randomUUID(),chatId:state.chats[1].chatId}
  assert.ok(matches(next,service.handle(next)))
  assert.ok(!matches(next,old))
  // 断线期间仅模拟本地修订与未知尝试。旧视图解绑不删除记录。
  store.db.prepare("INSERT INTO attempts VALUES('test',?,?,'unknown',1)").run(first.scopeId,first.chatId)
  store.db.exec('UPDATE chats SET revision=1')
  service.handle({...first,op:'view.detach'})
  const reconnect=new Channel(store)
  const back={...first,viewId:randomUUID()}
  assert.ok(!matches(back,old))
  assert.equal(reconnect.handle(back).snapshot?.revision,1)
  assert.equal(reconnect.handle(back).snapshot?.pending,1)
  assert.equal(store.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,1)
  store.db.close()
})


/** 构造主窗口订阅，所有下游意图必须匹配该范围、聊天和视图。 */
function context(root=fresh()) {
  const store=new Records(root), service=new Channel(store)
  const state=store.snapshot()
  const view={scopeId:state.scopeId,chatId:state.chatId,viewId:randomUUID(),revision:state.revision}
  service.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  return {root,store,service,view,state}
}

test('SRC-01 取消、同名替换、跨聊天、重复提交及失效移除',()=>{
  const {root,store,service,view,state}=context()
  const file=join(root,'同名.md')
  fs.writeFileSync(file,'首段\n\n核对段')
  const pick={...view,op:'source.pick',requestId:randomUUID()}
  assert.deepEqual(service.handle(pick,[]).previews,[])
  const [item]=service.handle({...pick,requestId:randomUUID()},[file]).previews!
  // 不接受来自页面的绝对路径和伪造位置。
  assert.equal(service.handle({...pick,paths:[file]}).error,'INVALID_REQUEST')
  const cmd={...view,op:'source.replace',items:[{id:item.id,location:'第 2 段'}],requestId:randomUUID()}
  assert.equal(service.handle({...cmd,items:[{id:item.id,location:'第 8 段'}]}).error,'SOURCE_CHANGED')
  assert.equal(service.handle(cmd).accepted,1)
  assert.equal(service.handle(cmd).accepted,1)
  assert.equal(service.handle({...cmd,items:[]}).error,'REQUEST_CONFLICT')
  // 替换后正文不可见，拒绝越权回查，只有移除可提交。
  fs.writeFileSync(file,'新内容')
  const check={...view,op:'source.preview',revision:1,id:item.id,requestId:randomUUID()}
  const result=service.handle(check)
  assert.match(result.previews![0].error!,/已变化/)
  assert.ok(!JSON.stringify(result).includes('新内容'))
  assert.equal(service.handle({...check,chatId:state.chats[1].chatId,revision:0}).error,'SCOPE_DENIED')
  assert.deepEqual(service.handle({...cmd,requestId:randomUUID(),revision:1,items:[]}).snapshot?.references,[])
  assert.equal(store.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  store.db.close()
})

test('CHAT-01 重启恢复、覆盖不改默认、空白与版本冲突均不产生尝试',()=>{
  const {root,store,view,service,state}=context()
  const check={...view,op:'chat.check',permission:1,skillRevision:1,requestId:randomUUID()}
  assert.equal(service.handle(check).reason,'请先输入问题')
  const save={...view,op:'draft.save',requestId:randomUUID(),body:'问题甲',engine:'Antigravity'}
  assert.equal(service.handle(save).accepted,1)
  // 旧请求返回原修订，改内容和抢占旧修订都失败。
  assert.equal(service.handle(save).accepted,1)
  assert.equal(service.handle({...save,body:'其他'}).error,'REQUEST_CONFLICT')
  assert.equal(service.handle({...save,requestId:randomUUID()}).error,'REVISION_CONFLICT')
  assert.equal(service.handle({...save,scopeId:randomUUID()}).error,'SCOPE_DENIED')
  store.db.close()
  const back=context(root)
  assert.deepEqual({...back.state.draft},{body:'问题甲',engine:'Antigravity'})
  assert.equal(back.state.defaultEngine,'Codex')
  // 权限与能力必须仍对应本次预览；不为未准入覆盖寻找可用替代。
  const lookup={...back.view,op:'view.subscribe',requestId:randomUUID(),lookup:save.requestId}
  assert.equal(back.service.handle(lookup).accepted,1)
  const foreign={...lookup,chatId:state.chats[1].chatId,revision:0,viewId:randomUUID()}
  assert.equal(back.service.handle(foreign).accepted,undefined)
  // 恢复原订阅不会重提交，也不会复用另一聊天的视图。
  back.service.handle(lookup)
  const again={...check,...back.view}
  assert.match(back.service.handle(again).reason!,/Antigravity 未通过/)
  assert.equal(back.service.handle({...again,permission:2}).error,'REVISION_CONFLICT')
  assert.equal(back.service.handle({...again,skillRevision:2}).error,'REVISION_CONFLICT')
  assert.equal(back.service.handle({...again,op:'chat.send'}).error,'INVALID_REQUEST')
  const other=back.store.snapshot({...view,chatId:state.chats[1].chatId})
  assert.equal(other.draft.body,'')
  assert.equal(other.draft.engine,'')
  assert.equal(back.store.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  back.store.db.close()
})

test('SRC-01 预览取消撤销临时标识，自动保存不再重读附件',t=>{
  const {store,service,view,root}=context()
  const path=join(root,'临时授权.txt')
  fs.writeFileSync(path,'指定内容')
  const pick={...view,op:'source.pick',requestId:randomUUID()}
  const [{id}]=service.handle(pick,[path]).previews!
  service.handle({...view,op:'source.cancel',requestId:randomUUID()})
  // 旧标识即使在相同视图内也不能继续读取或保存。
  assert.equal(service.handle({...view,op:'source.preview',id,requestId:randomUUID()}).error,'SCOPE_DENIED')
  const [fresh]=service.handle({...pick,requestId:randomUUID()},[path]).previews!
  const save={...view,op:'source.replace',requestId:randomUUID(),items:[{id:fresh.id,location:'整个文件'}]}
  assert.equal(service.handle(save).accepted,1)
  const read=t.mock.method(fs,'readSync')
  syncBuiltinESMExports()
  // 文字修改不触发磁盘读取；明确核对会检查所选文件。
  const change={...view,op:'draft.save',requestId:randomUUID(),revision:1,body:'仅修改文字',engine:''}
  assert.equal(service.handle(change).accepted,2)
  assert.equal(read.mock.callCount(),0)
  const verify={...view,op:'chat.check',requestId:randomUUID(),revision:2,permission:1,skillRevision:1}
  assert.match(service.handle(verify).reason!,/未通过/)
  assert.equal(read.mock.callCount(),1)
  store.db.close()
})

test('CHAT-02 核对不能夹带授权，重复与跨视图请求均不受理执行',()=>{
  const {store,service,view,state}=context()
  const body='两份记录对上线日期的说法一致吗？'
  const saved=service.handle({...view,op:'draft.save',body,engine:'',requestId:randomUUID()})
  const check={...view,op:'chat.check',requestId:randomUUID(),revision:saved.accepted,permission:1,skillRevision:1}
  // 只有服务可以选择目标和引用。伪造通过结果、路径、身份、正文均应在读取前拒绝。
  for(const extra of [{allowed:true},{evidence:{}},{paths:[]},{accountRef:'私人'},{body:'额外记忆'}])
    assert.equal(service.handle({...check,...extra}).error,'INVALID_REQUEST')
  const first=service.handle(check)
  assert.equal(first.review?.engine,'Codex')
  assert.equal(first.review?.checks.filter(c=>!c.passed).length,4)
  // 同号核对和切换视图都不留下尝试，也没有新的业务受理记录。
  assert.deepEqual(service.handle(check).review,first.review)
  service.handle({...view,op:'view.subscribe',requestId:randomUUID(),chatId:state.chats[1].chatId,viewId:randomUUID()})
  assert.equal(service.handle(check).error,'SCOPE_DENIED')
  assert.equal(store.locate(view).draft.body,body)
  assert.equal(store.db.prepare('SELECT count(*) n FROM receipts').get()?.n,1)
  assert.equal(store.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  store.db.close()
})
