import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {test} from 'node:test'
import {build} from 'esbuild'
import {deskSplit} from './w20-desk-split.mjs'
import {deskSplitSample} from './w20-desk-split-fixture.mjs'
import {deskSplitProof,deskSplitShots} from './w20-desk-split-proof.mjs'
import {projects,message,splitLedger,emptyBatch,originalBatch,cancelledBatch,replaySplit} from './w20-desk-split-ledger.mjs'
import {testArea} from './win-test-area.mjs'

/** 只在内存打包仓内本人组织服务。不开 Electron、控制器或凭据通道，队列端口若被调用立即拒绝。 */
async function offline(){
  assert.ok(process.getBuiltinModule?.('node:sqlite')?.DatabaseSync)
  const contents=`
    export {Records} from './desktop/records'
    export {initializeReview} from './desktop/reviewRecords'
    export {OrganizationService} from './desktop/organization'
    export {OrganizationQuestionStore} from './desktop/organizationQuestionStore'
    export {enableQueueReading} from './desktop/queueReading'
    export {isolateProject} from './desktop/queueState'
  `
  const result=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',
    logLevel:'silent',target:'node24',format:'cjs',external:['electron','node-pty']})
  const mod={exports:{}}
  new Function('module','require',result.outputFiles[0].text)(mod,createRequire(import.meta.url))
  return mod.exports
}

/** 与实装分开的临时自建库。重开只读回原草案和回执，关闭责任在测试中完成，原始回包永不交给截图或日志。 */
function local(tools,profile,created){
  const records=new tools.Records(profile,{delivery:true,chatIsolation:true,initialize:tools.initializeReview})
  const {db}=records,app={isPackaged:true,getPath:()=>profile}
  const database=join(profile,'bandi-p3-review.sqlite')
  new tools.OrganizationQuestionStore(records,created)
  tools.isolateProject(db,'delivery')
  let attempted=0
  const port=tools.enableQueueReading({db,created,notify(){},connect(){attempted++;throw Error('不可调用')}})
  const service=new tools.OrganizationService(db,false,true)
  /** 仅限本临时库，按真实命令校验保存与回查；请求号只在服务首次受理新意图时生成。 */
  function submit(payload){
    const response=service.handle({requestId:randomUUID(),...payload})
    assert.ok(!response.error&&!response.plan?.problem)
    return response
  }
  return {service,submit,plan:command=>submit({op:'plan',command}).plan,
    inspect:()=>structuredClone(splitLedger({app},{profile,database})),
    close(){port.close();db.close();assert.equal(attempted,0)}}
}

/** 只用组织服务新建三项目和原批草案。预览、打开及关闭均不应写入额外批次、派发或产生任何调用。 */
function prepare({submit,plan,inspect}){
  emptyBatch(inspect(),false)
  for(const item of projects){
    const {id:scopeId,revision}=submit({op:'open'}).view.scope
    submit({op:'project',scopeId,revision,name:item.scope,botName:item.owner,selection:[],engine:'Codex',skills:['项目跟进']})
  }
  submit({op:'open'})
  const before=inspect(),selected=emptyBatch(before,true)
  const {parts,previous}=plan({kind:'split',message})
  assert.ok(!previous)
  assert.deepEqual(parts.map(row=>row.scopeId),selected)
  assert.deepEqual(inspect(),before)
  const items=parts.map(({index,scopeId})=>({index,scopeId}))
  plan({kind:'batch',message,items})
  const created=inspect(),first=originalBatch(before,created,selected)
  // 不借用其他分句的标识。每次取消仅有本人选中的第二份，且仍须核实实际签发的修订和会话。
  for(const i of [0,2,1]){
    const scopeId=selected[i],draftId=first.reply.draftIds[i]
    const {model}=plan({kind:'open',entry:'hub',scopeId,draftId})
    assert.equal(model.form.steps[0].input,projects[i].text)
    const {revision,sessionId,baseVersion}=model
    if(i!==1)plan({kind:'close',sessionId})
    else plan({kind:'edit',scopeId,draftId,sessionId,revision,baseVersion,edit:{kind:'cancel',reason:'虚构订单改期'}})
  }
  const final=inspect()
  assert.equal(cancelledBatch(created,final),2)
  return {first,before,selected,created,final}
}

test('组合二原服务仅一次生成，第二项取消，同号原回执与冲突分开，同文再预览及重开只查原三份',async t=>{
  assert.notEqual(process.env.BANDI_CODEX_MEASURE,'1')
  const tools=await offline(),{root}=testArea(t,'win-report')
  const desk=local(tools,root,true)
  let final
  try{
    const sample=prepare(desk)
    final=sample.final
    // 只在该函数自己的词法作用域提供本地服务，不修改全局，不伪造重复受理回包。
    const replay=new Function('window','return ('+replaySplit.toString()+')')({organization:a=>desk.service.handle(a)})
    const proof=await replay(sample.first)
    assert.deepEqual(proof,{同号协议重放:1,同号原三份:true,同号异意拒绝:'REQUEST_CONFLICT'})
    assert.deepEqual(desk.inspect(),final)
    const repeated=desk.plan({kind:'split',message}).previous
    assert.deepEqual(repeated.map(item=>item.status),['open','cancelled','open'])
    assert.deepEqual(repeated.map(item=>item.draftId),sample.first.reply.draftIds)
    assert.deepEqual(desk.inspect(),final)
    // 篡改回执、范围、取消状态或夹带另一项目原文，均不能藉相同的草案总数蒙混过关。
    for(const mutate of [x=>x.receipts[0].digest='0'.repeat(64),x=>x.drafts[0].batch='错批',x=>x.drafts.reverse(),
      x=>x.drafts[1].form=x.drafts[2].form,x=>x.drafts[0].form=x.drafts[0].form.replace('"feedback":""','"feedback":"B 订单修复翻页"')]){
      const copy=structuredClone(sample.created)
      mutate(copy)
      assert.throws(()=>originalBatch(sample.before,copy,sample.selected))
    }
    for(const mutate of [x=>x.receipts.pop(),x=>x.drafts[0].revision++,x=>x.drafts[1].status='open',
      x=>x.batches.push(x.batches[0]),x=>x.drafts[2].draftId=randomUUID()]){
      const copy=structuredClone(final)
      mutate(copy)
      assert.throws(()=>cancelledBatch(sample.created,copy))
    }
  }finally{desk.close()}
  const reopened=local(tools,root,false)
  try{
    reopened.submit({op:'open'})
    const {drafts,batch}=reopened.plan({kind:'list'}).list
    assert.equal(drafts.length,2)
    assert.deepEqual(batch.map(row=>row.status),['open','cancelled','open'])
    assert.deepEqual(reopened.inspect(),final)
  }finally{reopened.close()}
})

test('仅 R8 实装入口允许开窗，错误阶段或错角色在任何启动前失败',async()=>{
  let starts=0
  const launch=()=>{starts++}
  await assert.rejects(deskSplit({mode:'desk-split',launch,stage:'stage'}),/DESK_SPLIT_ENTRY/)
  await assert.rejects(deskSplit({mode:'desk',launch,stage:'installed'}),/DESK_SPLIT_ENTRY/)
  assert.equal(starts,0)
})

test('四张图和每一项事实严格绑定原场景，不接受协议重放冒充点击、改号、增发和未知字段',()=>{
  const mode='desk-split',截图=deskSplitShots[mode].split(' ').map(name=>name+'.png')
  const report={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{...deskSplitSample(),原生角色:'desk',
    有Git:true,双仓绑定:0,原库重开:true,验证:0,尝试:0,预留:0,已用:0,外发:0,截图}}
  assert.equal(截图.length,4)
  assert.equal(deskSplitProof(mode,report),true)
  assert.throws(()=>deskSplitProof('desk-inbox',report))
  // 任一项缺失或多一次调用都必须拒绝，不用模糊包含关系接收结果。
  for(const key of Object.keys(report.结果)){
    const facts=structuredClone(report.结果)
    delete facts[key]
    assert.throws(()=>deskSplitProof(mode,{...report,结果:facts}))
  }
  for(const delta of [{同号重放新增:1},{另建点击:1},{外发:1},{原窗及重开待确认:[2,3]},{截图:截图.toReversed()},{新增字段:0}])
    assert.throws(()=>deskSplitProof(mode,{...report,结果:{...report.结果,...delta}}))
})
