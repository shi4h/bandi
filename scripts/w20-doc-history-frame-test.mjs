import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {guardCount,observeStatus,refuseExport} from './w20-doc-history-frame.mjs'
import {documentDialogs} from './w20-dialogs.mjs'

const profile='虚构原窗'
const view={scopeId:randomUUID(),chatId:randomUUID(),viewId:randomUUID(),revision:7}
const action={op:'task.exportPrepare',requestId:randomUUID(),...view,confirmationId:randomUUID(),
  deliveryId:randomUUID(),version:3,digest:'a'.repeat(64)}
const status={op:'task.status',requestId:randomUUID(),...view,attemptId:randomUUID()}

/** 在内存中复现实装启动器的四锁和原生选址计数。全部表达式只解析为 JSON，不连接真实 IPC、数据库或任何窗口。 */
function sample(options={}){
  let listener,saves=0,attempts=0,blocks=0,releases=0,active=false
  const requests=[]
  const app={isPackaged:true,getPath:()=>profile}
  const dialog={showSaveDialog(){attempts++;if(!active)saves++},showSaveDialogSync(){},showOpenDialog(){},showOpenDialogSync(){}}
  /** 模拟普通桌面只允许临时拒绝、不允许替换选框的约束。即使调用被拦截，原选择次数也应递增。 */
  function block(){
    if(active)throw Error('拒绝重入')
    blocks++
    active=true
    return ()=>{
      if(!active)throw Error('拒绝重复释放')
      releases++
      active=false
      return options.release
    }
  }
  const flags={enumerable:!!options.visible,configurable:!!options.mutable,writable:!!options.mutable}
  if(!options.missing)Object.defineProperty(dialog.showSaveDialog,'w20ChoiceCount',{...flags,value:options.count??(()=>attempts)})
  if(!options.noBlock)Object.defineProperty(dialog.showSaveDialog,'w20BlockChoice',{...flags,value:options.block??block})
  // 正式工作区在首窗出现前已经同时锁定四种入口。任一可写都必须让本次反例在发题前停止。
  for(const [key,value] of Object.entries(dialog)){
    if(key!==options.unlocked)Object.defineProperty(dialog,key,{value,writable:false,configurable:false})
  }
  const frame={
    ipc:{
      handleOnce(key,value){assert.equal(key,'intent');assert.equal(listener,undefined);listener=value},
      removeHandler(key){assert.equal(key,'intent');listener=undefined}
    },
    /** 只允许模拟的本窗已知桥。转送超出白名单的字段、路径或第二次读取均由调用方核对。 */
    async executeJavaScript(text){
      const prefix='window.bandi.request('
      assert.ok(text.startsWith(prefix)&&text.endsWith(')'))
      const cmd=JSON.parse(text.slice(prefix.length,-1))
      requests.push(cmd)
      return host.reply(cmd)
    }
  }
  const win={webContents:{mainFrame:frame,isDestroyed:()=>false},isDestroyed:()=>false}
  const event={sender:win.webContents,senderFrame:frame}
  const BrowserWindow={getAllWindows:()=>[win]}
  const host={app,dialog,BrowserWindow,win,requests,event,saves:()=>saves,active:()=>!!listener,record:()=>[attempts,blocks,releases,active],
    reply:({requestId})=>({requestId,error:'REVISION_CONFLICT'}),
    receive(command,override=event){
      const handle=listener
      listener=undefined
      return handle(override,command)
    }}
  return host
}

const enabled={skip:typeof process.getBuiltinModule!=='function'}

test('单次真实只读桥保持查看号和应答，异常退出只撤同一帧监听',enabled,async()=>{
  const host=sample(),reply={requestId:status.requestId,viewId:view.viewId,status:{revision:1}}
  host.reply=()=>reply
  const probe=observeStatus(host,profile)
  assert.throws(()=>probe.read(),/DOC_HISTORY_MISSING/)
  assert.equal(await host.receive(status),reply)
  assert.deepEqual(host.requests,[status])
  assert.deepEqual(probe.read(),{...view,attemptId:status.attemptId})
  assert.throws(()=>probe.read(),/DOC_HISTORY_MISSING/)
  probe.dispose()
  const unused=observeStatus(host,profile)
  assert.equal(host.active(),true)
  unused.dispose()
  assert.equal(host.active(),false)
})

test('不转发写操作、路径、跨框架或伪造的查看，不接受错号、缺状态和失联',enabled,async()=>{
  for(const [cmd,override] of [[{...status,op:'task.confirm'}],[{...status,paths:[]}],[{...status,revision:-1}],
    [{...status,viewId:'非查看号'}],[status,{}]]){
    const host=sample(),probe=observeStatus(host,profile)
    await assert.rejects(host.receive(cmd,override),/DOC_HISTORY_(OWNER|OPERATION)/)
    assert.deepEqual(host.requests,[])
    probe.dispose()
  }
  for(const edit of [{requestId:randomUUID()},{viewId:randomUUID()},{status:null},{error:'OFFLINE'}]){
    const host=sample(),probe=observeStatus(host,profile)
    host.reply=()=>({requestId:status.requestId,viewId:view.viewId,status:{revision:1},...edit})
    await assert.rejects(host.receive(status),/DOC_HISTORY_RESPONSE/)
    assert.throws(()=>probe.read(),/DOC_HISTORY_MISSING/)
    probe.dispose()
  }
})

test('本批原四锁不可写不可删除，拒绝解除后原始选址独立计数三次，冷启从零计数',enabled,async()=>{
  const host=sample(),previous=Object.getOwnPropertyDescriptor(host.dialog,'showSaveDialog')
  assert.equal(guardCount(host,profile),0)
  assert.deepEqual(await refuseExport(host,{profile,action}),{conflict:true,released:true,picker:false})
  assert.deepEqual(host.requests,[action])
  assert.deepEqual(Object.getOwnPropertyDescriptor(host.dialog,'showSaveDialog'),previous)
  assert.deepEqual(host.record(),[0,1,1,false])
  for(let i=0;i<3;i++)host.dialog.showSaveDialog()
  assert.equal(host.saves(),3)
  assert.equal(guardCount(host,profile),3)
  assert.equal(guardCount(sample(),profile),0)
  await assert.rejects(refuseExport(host,{profile,action}),/DOC_HISTORY_COUNT/)
  assert.deepEqual(host.requests,[action])
})

test('任何弹框尝试一律拒绝且判该批失败，即使服务错误地声称版本冲突',enabled,async()=>{
  const host=sample(),original=host.dialog.showSaveDialog
  host.reply=({requestId})=>{
    host.dialog.showSaveDialog()
    return {requestId,error:'REVISION_CONFLICT'}
  }
  await assert.rejects(refuseExport(host,{profile,action}),/DOC_HISTORY_PICKER/)
  assert.equal(host.dialog.showSaveDialog,original)
  assert.equal(host.saves(),0)
  assert.deepEqual(host.record(),[1,1,1,false])
  assert.deepEqual(host.requests,[action])
})

test('原框架被替换、调用抛错或回执错配时也仅清理当次临时拒绝',enabled,async()=>{
  for(const response of [null,{error:'OFFLINE'},{requestId:randomUUID(),error:'REVISION_CONFLICT'},
    {error:'EXPORT_FAILED'},{error:'REVISION_CONFLICT',preview:{}},{status:{}},'换窗','异常']){
    const host=sample(),previous=Object.getOwnPropertyDescriptor(host.dialog,'showSaveDialog')
    host.reply=({requestId})=>{
      if(response==='异常')throw Error('只读中断')
      if(response==='换窗')host.win.webContents.mainFrame={}
      return {requestId,...response}
    }
    await assert.rejects(refuseExport(host,{profile,action}),/DOC_HISTORY_(REFUSAL|FRAME|RESTORE)|只读中断/)
    assert.equal(host.saves(),0)
    assert.deepEqual(host.record(),[0,1,1,false])
    assert.deepEqual(host.requests,[action])
    assert.deepEqual(Object.getOwnPropertyDescriptor(host.dialog,'showSaveDialog'),previous)
  }
})

test('任何一处选框未锁、计数缺失或可改、没有受控保护或已经保护都应在调用前拒绝',enabled,async()=>{
  const keys=['showSaveDialog','showSaveDialogSync','showOpenDialog','showOpenDialogSync']
  for(const options of [...keys.map(unlocked=>({unlocked})),{visible:true},{mutable:true},{missing:true},{noBlock:true}]){
    const host=sample(options)
    assert.equal(guardCount(host,profile),-1)
    await assert.rejects(refuseExport(host,{profile,action}),/DOC_HISTORY_SENTINEL/)
    assert.deepEqual(host.requests,[])
  }
  const host=sample(),leave=host.dialog.showSaveDialog.w20BlockChoice()
  await assert.rejects(refuseExport(host,{profile,action}),/DOC_HISTORY_SENTINEL/)
  assert.deepEqual(host.record(),[0,1,0,true])
  leave()
  assert.deepEqual(host.requests,[])
})

test('计数非法、额外释放或无法解除均不能归为正常服务拒绝',enabled,async()=>{
  for(const count of [null,undefined,-1,0.5,'0',false]){
    const host=sample({count:()=>count})
    assert.equal(guardCount(host,profile),-1)
    await assert.rejects(refuseExport(host,{profile,action}),/DOC_HISTORY_COUNT/)
    assert.deepEqual(host.requests,[])
  }
  for(const options of [{release:false},{block:()=>()=>{throw Error('无法解除')}}]){
    const host=sample(options)
    await assert.rejects(refuseExport(host,{profile,action}),/DOC_HISTORY_RESTORE/)
    assert.deepEqual(host.requests,[action])
  }
})

test('拒绝另一个工作区及携带正文、额外参数、路径或确认的动作',enabled,async()=>{
  const host=sample()
  await assert.rejects(refuseExport(host,{profile:'别处',action}),/DOC_HISTORY_FRAME/)
  for(const edit of [{op:'task.exportConfirm'},{paths:['虚构目标']},{path:'虚构目标'},{body:'虚构正文'},
    {exportId:randomUUID()},{version:0},{digest:'无效'},{revision:1.2},{viewId:'旧号'}])
    await assert.rejects(refuseExport(host,{profile,action:{...action,...edit}}),/DOC_HISTORY_COMMAND/)
  assert.deepEqual(host.requests,[])
  assert.equal(host.saves(),0)
})

/** 用原工作区封装替代手写的保护开关；底层仅内存记数，永远不调用系统选框。只清本次自建的五个空目录。 */
function lockedDesk(t){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-org-'))
  const home=join(root,'profile'),project=join(root,'商城研发'),owned=[root]
  t.after(()=>{for(const folder of owned.reverse())rmdirSync(folder)})
  for(const folder of [home,project,join(root,'虚构资料'),join(root,'文档导出')]){
    mkdirSync(folder)
    owned.push(folder)
  }
  // R7 使用 desk。专用 paper 不具备本次观察能力，不能拿它的固定选址结果顶替普通工作区。
  const host=sample()
  let calls=0
  const base={showOpenDialog:assert.fail,showSaveDialog:async()=>{calls++;return {canceled:true}}}
  const methods=documentDialogs(base,{root,profile:home,sample:project,acceptance:'desk'})
  host.dialog=Object.freeze({...methods,showOpenDialogSync:assert.fail,showSaveDialogSync:assert.fail})
  host.app.getPath=()=>home
  const request={title:'选择 Markdown 导出位置，稍后核对再写入',defaultPath:'文档-v3.md',
    properties:['dontAddToRecent'],filters:[{name:'Markdown',extensions:['md']}]}
  return {host,home,open:()=>methods.showSaveDialog(host.win,request),calls:()=>calls}
}

test('普通工作区原封装与反例同接四锁，误触只计数不选址，正常路径和冷启独立',enabled,async t=>{
  const first=lockedDesk(t),cold=lockedDesk(t)
  for(const desk of [first,cold]){
    assert.equal(guardCount(desk.host,desk.home),0)
    const result=await refuseExport(desk.host,{profile:desk.home,action})
    assert.deepEqual(result,{conflict:true,released:true,picker:false})
    assert.equal(desk.calls(),0)
  }
  // 只有正常交付时的三次选址能到达最下层内存替身，未决和历史版请求都不能留下额外调用。
  for(let i=0;i<3;i++)await first.open()
  assert.equal(first.calls(),3)
  assert.equal(guardCount(first.host,first.home),3)
  assert.equal(guardCount(cold.host,cold.home),0)
  cold.host.reply=async({requestId})=>{
    assert.deepEqual(await cold.open(),{canceled:true})
    return {requestId,error:'REVISION_CONFLICT'}
  }
  await assert.rejects(refuseExport(cold.host,{profile:cold.home,action:{...action,version:1}}),/DOC_HISTORY_PICKER/)
  assert.equal(guardCount(cold.host,cold.home),1)
  assert.equal(cold.calls(),0)
})
