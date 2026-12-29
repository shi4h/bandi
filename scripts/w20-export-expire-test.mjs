import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {test} from 'node:test'
import {observeExport} from './w20-export-expire-frame.mjs'
import {exportExpiryProof,exportExpiryFailureProof,exportExpiryShots,exportExpiryStages} from './w20-export-expire-proof.mjs'
import {conclude,exportExpire,seedOnly} from './w20-export-expire.mjs'

const mode='export-expire',profile=join('虚构原窗','profile')

/** 仅在内存构造数字和界面布尔量，不向宿主发题、不碰目标文件，也不以测试计时替换驱动的单调时钟。 */
function sample(changes={}){
  const rows=exportExpiryStages.map((用途,i)=>({用途,请求字节:10+i,响应字节:20+i,耗时毫秒:i,实报Token:i?30+i:null,费用:null}))
  return {ledger:()=>rows,extra:0,facts:{自然等待毫秒:302540,墙钟毫秒:302541,原窗经过毫秒:303120,
    过期后确认可用:false,过期后取消可用:false,重新选择提示:true,...changes}}
}

test('同一原窗旧决定均不可用，原号拒绝后只归档前十一笔，保留未知用量和费用',()=>{
  const input=sample(),report=conclude(input,assert.fail),rows=[]
  assert.equal(exportExpiryProof(mode,report,row=>rows.push(row)),true)
  assert.deepEqual(rows,input.ledger())
  assert.equal(rows.map(r=>r.用途==='ask'?'Q':'V').join(''),'VVVVQVVVVQQ')
  // 到期截图替代原成功写入步骤。不可混入覆盖成功、变更阻断或同库回查的图。
  assert.equal(report.结果.截图.length,10)
  assert.deepEqual(report.结果.截图.slice(-2),['T10-覆盖到期前-1280.png','T10-覆盖到期后-1280.png'])
  assert.equal(exportExpiryShots[mode].split(' ').length,10)
  assert.throws(()=>exportExpiryFailureProof(mode,report),/EXPORT_EXPIRE_PROOF/)
})

test('确认滞留、仅取消可用、缺少重选提示分别留一次失败旁证，不能计入成功',()=>{
  for(const [change,code] of [[{过期后确认可用:true,过期后取消可用:true,重新选择提示:false},'STALE_ENABLED'],
    [{过期后取消可用:true},'STALE_CANCEL'],[{重新选择提示:false},'STALE_NOTICE']]){
    const saved=[]
    assert.throws(()=>conclude(sample(change),text=>saved.push(text)),{message:'EXPORT_EXPIRE_'+code})
    assert.equal(saved.length,1)
    const report=JSON.parse(saved[0])
    assert.equal(exportExpiryFailureProof(mode,report),true)
    assert.throws(()=>exportExpiryProof(mode,report,assert.fail),/EXPORT_EXPIRE_PROOF/)
  }
})

test('不足五分钟、时钟跳变、非原号拒绝、重复写入或多一次投递均不能获得回执',()=>{
  const report=conclude(sample(),assert.fail)
  for(const changes of [{自然等待毫秒:301999},{自然等待毫秒:330001},{墙钟毫秒:305000},{原窗经过毫秒:302010},
    {过期后确认可用:0},{原号取消核验:0},{拒绝原因:'OFFLINE'},{预览后导出新增:1},{点击覆盖:1},
    {原目标未变:false},{写入:1},{额外窗口:1},{截图:[]},{路径:'虚构目录'},{题面:'虚构正文'}]){
    const data={...report,结果:{...report.结果,...changes}}
    assert.throws(()=>exportExpiryProof(mode,data,assert.fail),/EXPORT_EXPIRE_PROOF/)
  }
  // 第十一笔也必须校验完成后才可计量。失败旁证不能丢弃不完整记录或将金额未知改成零。
  for(const patch of [r=>r.pop(),r=>r.push(r[0]),r=>r[10].费用=0,r=>r[10].实报Token=0,
    r=>r[10].用途='verify',r=>r[10].原文='虚构',r=>r[10].响应字节=4194305]){
    const data=structuredClone(report)
    patch(data.结果.实传)
    assert.throws(()=>exportExpiryProof(mode,data,assert.fail),/EXPORT_EXPIRE_PROOF/)
    data.结果.过期后确认可用=true
    assert.throws(()=>exportExpiryFailureProof(mode,data),/EXPORT_EXPIRE_PROOF/)
  }
  assert.throws(()=>exportExpiryProof('doc-expire',report,assert.fail),/EXPORT_EXPIRE_PROOF/)
  assert.throws(()=>exportExpiryProof(mode,{...report,来源:'环回'},assert.fail),/EXPORT_EXPIRE_PROOF/)
})

test('快捷文档仅切到首次取消新建之后，禁止在专项观察器就绪前启动覆盖',async()=>{
  const ui={},seen=[]
  const desk={pick:(_,phase)=>seen.push(phase),seed:value=>seen.push(value),ledger:n=>seen.push(n)}
  await seedOnly(ui,desk,null,async({pick,desk:d,full})=>{
    assert.equal(pick,d.pick)
    assert.equal(full,false)
    for(const action of ['question','review','redo','create'])await pick(ui,action)
    d.seed('旧虚构稿')
    assert.fail('不能进入原覆盖段')
  })
  assert.deepEqual(seen,['question','review','redo','create','旧虚构稿',4])
  // 相同文字的普通异常不能伪装成只属于当前调用的提前交接信号。
  await assert.rejects(seedOnly(ui,desk,null,async()=>{throw Error('提前退出')}),/提前退出/)
  await assert.rejects(seedOnly(ui,desk,null,async({desk})=>desk.seed('旧虚构稿')),/EXPORT_EXPIRE_SEED/)
  await assert.rejects(seedOnly(ui,desk,null,async({pick})=>pick(ui,'overwrite')),/EXPORT_EXPIRE_PICK_ORDER/)
  await assert.rejects(seedOnly(ui,desk,null,async({desk})=>desk.alter()),/EXPORT_EXPIRE_EARLY_WRITE/)
})

/** 只模拟原主框架的单次请求和第三版预览。表达式仅取出 JSON，绝不求值或跨进程调用。 */
function host(){
  const command={op:'task.exportPrepare',requestId:randomUUID(),scopeId:randomUUID(),chatId:randomUUID(),viewId:randomUUID(),
    revision:7,confirmationId:randomUUID(),deliveryId:randomUUID(),version:3,digest:'a'.repeat(64)}
  const {requestId,viewId,confirmationId,deliveryId,digest,version}=command
  const body='本次虚构文档'
  const preview={exportId:randomUUID(),path:join('虚构原窗','文档导出','文档-v3.md'),exists:true,
    size:Buffer.byteLength('旧虚构稿'),version,digest,bytes:Buffer.byteLength(body)}
  const reply={requestId,viewId,preview,status:{work:{confirmationId,review:{accepted:true},document:{deliveryId,digest,version,body}}}}
  let handler
  const requests=[]
  const app={isPackaged:true,getPath:()=>profile}
  const frame={ipc:{handleOnce(name,fn){assert.equal(name,'intent');handler=fn},removeHandler(){handler=undefined}},
    async executeJavaScript(text){
      const head='window.bandi.request('
      assert.ok(text.startsWith(head)&&text.endsWith(')'))
      requests.push(JSON.parse(text.slice(head.length,-1)))
      return reply
    }}
  // 只有此主帧是当前发送方。页面更换时即使业务号相同也不能复用。
  const win={webContents:{mainFrame:frame,isDestroyed:()=>false},isDestroyed:()=>false}
  const event={sender:win.webContents,senderFrame:frame}
  const listener=observeExport({app,BrowserWindow:{getAllWindows:()=>[win]}},profile)
  return {requests,command,reply,listener,win,receive:(msg=command,source=event)=>handler(source,msg)}
}

test('单条准备逐字段转交，本窗原号仅可领取一次，提前取消被本机阻断且不再试',async()=>{
  for(const withExpiry of [false,true]){
    const {requests,command,reply,listener,receive}=host()
    if(withExpiry)reply.preview.expiresAt=Date.now()+300000
    assert.equal(await receive(),reply)
    const {op,requestId,...original}=command
    assert.deepEqual(listener.read(),{...original,exportId:reply.preview.exportId})
    assert.throws(()=>listener.read(),/EXPORT_EXPIRE_MISSING/)
    await assert.rejects(listener.cancel(),/EXPORT_EXPIRE_TIME/)
    await assert.rejects(listener.cancel(),/EXPORT_EXPIRE_SPENT/)
    assert.deepEqual(requests,[command])
    listener.dispose()
  }
})

test('错帧、额外目标、写请求均不转交，换窗、换版、换目标或缺失原应答不得核验',async()=>{
  for(const patch of [{op:'task.exportConfirm'},{version:2},{revision:-1},{paths:[]},{confirmationId:'伪造'}]){
    const h=host()
    await assert.rejects(h.receive({...h.command,...patch}),/EXPORT_EXPIRE_PREPARE/)
    assert.deepEqual(h.requests,[])
  }
  const wrong=host()
  await assert.rejects(wrong.receive(wrong.command,{}),/EXPORT_EXPIRE_OWNER/)
  assert.deepEqual(wrong.requests,[])
  // 起初合法的请求也可能在系统选框期间失去归属。核对不一致时不得消费本机许可。
  for(const patch of [r=>r.requestId=randomUUID(),r=>r.preview.path='其他文件',r=>r.preview.exists=false,
    r=>r.preview.expiresAt=1,r=>r.preview.extra=1,r=>r.status.work.review.accepted=false,
    r=>r.status.work.document.version=2,r=>r.status.work.document.body='变动']){
    const h=host()
    patch(h.reply)
    await assert.rejects(h.receive(),/EXPORT_EXPIRE_(TARGET|RESPONSE|EXPIRY)/)
    assert.throws(()=>h.listener.read(),/EXPORT_EXPIRE_MISSING/)
  }
  const h=host()
  await h.receive()
  h.win.webContents.mainFrame={}
  assert.throws(()=>h.listener.read(),/EXPORT_EXPIRE_FRAME/)
})

test('拒绝旧模式与未安装预演入口，不调用启动器',async()=>{
  for(const item of [{mode:'doc-expire',stage:'installed'},{mode,stage:'stage'}])
    await assert.rejects(exportExpire({...item,launch:assert.fail}),/EXPORT_EXPIRE_MODE/)
})
