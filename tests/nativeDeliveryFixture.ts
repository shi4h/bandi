import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import type {TestContext} from 'node:test'
import {initializeNativeDelivery,NativeDelivery,type DeliveryRun} from '../desktop/nativeDelivery'
import {reviewDelivery} from '../desktop/nativeDeliveryReview'
import {NativeDeliveryWriter} from '../desktop/nativeDeliveryWrite'
import {enableNativeQueue,initializeNativeQueue} from '../desktop/nativeQueue'
import {initializeNativeRuns,RunLog} from '../desktop/nativeRunLog'
import {saveBindings} from '../desktop/orgFolders'
import {appoint,grantResources,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan,recordChange} from '../desktop/planWork'
import {directory,scanDirectory} from '../desktop/projectIndex'
import {NativeApproval} from '../desktop/providers/nativeApproval'
import type {AgentRun} from '../desktop/providers/projectAgent'
import {finish} from '../desktop/queueFacts'
import {addBudget,setCapacity} from '../desktop/queueMeter'
import {atomic,items} from '../desktop/queueRecords'
import {allocate,applyStart} from '../desktop/queueSchedule'
import {checkSource} from '../desktop/queueSource'
import {Records} from '../desktop/records'
import type {PlanForm,PlanReview,PlanStep} from '../shared/planRules'
import type {DeliveryTarget,NativeDeliveryCommand} from '../shared/nativeDelivery'
import {releaseGitSample} from './reviewRepo'

const git=process.env.BANDI_TEST_GIT
export const gitRequired={skip:git?false:'本例须使用隔离验证提供的 Git。'}
export const initial='export const twice = n => n + 1;\n'
const question='将 twice.mjs 中的导出函数改为乘二。twice(-3)=-6，twice(0)=0，twice(5)=10。'

/** 仅为本轮建立全新独立仓库。禁用全局配置、模板、钩子和网络，提交只用于本例虚构原件的基线。 */
function project(t:TestContext) {
  assert.ok(git&&isAbsolute(git))
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-native-delivery-'))
  const id=directory(base).identity,root=join(base,'虚构算术'),empty=join(base,'空模板'),file=join(root,'twice.mjs')
  const previous=process.env.PATH
  mkdirSync(root)
  mkdirSync(empty)
  process.env.PATH=dirname(git)
  // 由调用方先关闭本次独立库。目录归属不明时宁可保留现场也不处理其他文件。
  const cleanup=()=>{
    if(previous===undefined)delete process.env.PATH
    else process.env.PATH=previous
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,id)
    releaseGitSample(base)
  }
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:base,USERPROFILE:base,
    XDG_CONFIG_HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(base,'空配置'),GIT_ATTR_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CEILING_DIRECTORIES:base,LC_ALL:'C'}
  /** 只向本例根传递列明的 Git 参数，不在测试工作树运行任何项目命令。 */
  function setup(...args:string[]) {
    execFileSync(git!,['-c','user.name=sample','-c','user.email=demo@example.invalid',
      '-c','core.hooksPath='+empty,'-c','core.autocrlf=false',...args],{env,cwd:root,windowsHide:true,
      timeout:10000,stdio:['ignore','pipe','pipe']})
  }
  try {
    setup('init','-b','main','--template='+empty)
    writeFileSync(file,initial,{flag:'wx'})
    setup('add','--','twice.mjs')
    setup('commit','-m','隔离样本原件')
  } catch(error) {cleanup();throw error}
  return {base,file,root:directory(root),cleanup}
}

/** 只初始化本次测试独占的新库。重开核实历史时复用同一个路径，不读取既有本机或用户组织记录。 */
export function openDelivery(base:string) {
  return new Records(base,{nativeWork:true,chatIsolation:true,initialize(db,personal) {
    initializeOrg(db,personal)
    initializeNativeDelivery(db)
    initializeNativeQueue(db)
    initializeNativeRuns(db)
  }}).db
}

/** 以正式的组织、方案、队列及用量表建立虚构任务。离线端故意不提供任何程序或投递能力。 */
export function fixture(t:TestContext,mode:'develop'|'review'|'text'='review',budget=12) {
  const {base,file,root,cleanup}=project(t),db=openDelivery(base)
  const queue=enableNativeQueue(db,{bind:()=>'',preview:()=>{throw Error('禁止外发')},
    run:async()=>{throw Error('禁止启动客户端')},notify:()=>{}})
  t.after(async()=>{await queue.close();if(db.isOpen)db.close();cleanup()})
  const delivery=new NativeDelivery(db,()=>{}),scopeId=randomUUID(),taskId=randomUUID(),resource=randomUUID()
  const index=scanDirectory(root)
  const steps=atomic(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(scopeId,'虚构算术组')
    const scope=scopeOf(db,scopeId)
    if(mode!=='text')saveBindings(db,scopeId,[{id:resource,alias:'虚构项目',index}])
    setCapacity(db,1,0)
    addBudget(db,scopeId,taskId,budget,0)
    // 同一授权目录只发给明确参与的两名任职，文字步骤不分配目录。审核任职使用不同引擎和实际编号。
    return (mode==='develop'?['A']:['A','B']).map((key,position):PlanStep=>{
      const skill=mode==='text'?'资料整理':position?'代码复核':'代码开发'
      const engine=position?'Antigravity':'Codex'
      const postId=appoint(db,scope,{botName:position?'小叶':'小知',skills:[skill],engine},!position)
      if(mode!=='text')grantResources(db,scopeId,postId,[resource])
      return {key,title:skill+key,input:mode==='text'?'整理虚构提纲'+key:question,postId,skill,override:'',
        resourceIds:mode==='text'?[]:[resource],dependsOn:position?['A']:[],requiresDelivery:false,
        independent:position===1&&mode==='review'}
    })
  })
  const form:PlanForm={goal:mode==='text'?'整理虚构提纲':'修订虚构计算模块',acceptance:'须逐项列出依据',basis:'',feedback:'',
    proposer:{role:'user',postId:'',leadRevision:0},deliveryId:steps[0].postId,deliverySkill:steps[0].skill,steps}
  let version=0,plan:PlanReview|undefined
  /** 使用原项目的新分工与上一版比较。新档案按本例原目录重新取得，不从其他项目或已有数据库引入。 */
  function publish(change?:string) {
    const draftId=randomUUID(),baseVersion=version
    if(change) {
      const fresh=scanDirectory(root)
      atomic(db,()=>{
        recordChange(db,scopeId,{taskId,draftId,baseVersion,requestId:randomUUID(),entry:'detail',body:change,affected:['A']})
        db.prepare('UPDATE org_resources SET catalog=? WHERE scope=? AND id=?').run(JSON.stringify(fresh),scopeId,resource)
      })
      form.steps[0].input=change
    }
    const review=reviewPlan(planContext(db,scopeId),form,plan?.snapshot)
    atomic(db,()=>publishPlan(db,scopeId,{taskId,baseVersion,draftId,requestId:randomUUID(),review}))
    plan=review
    version++
  }
  publish()
  /** 每次取当前版，避免旧页面凭上一版号签收。原材料从服务读取，不允许测试把结论作为命令传入。 */
  function target():DeliveryTarget {return {scopeId,taskId,version}}
  function read() {
    const result=delivery.handle({...target(),op:'read',requestId:randomUUID()})
    assert.ok(result.view,result.error)
    return result.view
  }
  function proof() {
    const {stamp,editions}=read()
    return {...target(),stamp,edition:editions.at(-1)!.id,requestId:randomUUID()}
  }
  function decide(command:NativeDeliveryCommand) {
    const result=delivery.handle(command)
    assert.ok(result.view,result.error)
    return result.view
  }
  /** 原生队列的预留、启动、结束和执行日志共用本轮真实编号。模拟发送和回答只存在于测试注入点。 */
  function attempt(position:number,ask?:AgentRun['ask']) {
    const item=items(db,scopeId).find(row=>row.source.postId===steps[position].postId&&row.state==='queued')!
    assert.ok(item)
    checkSource(db,item.source,true)
    const kind=position?'review' as const:'develop' as const
    const intent={kind,source:item.source,root,question:item.body}
    const prompt=mode==='text'?item.body:delivery.preview(intent)
    const ticket=atomic(db,()=>allocate(db,item))
    const started=()=>atomic(db,()=>applyStart(db,ticket,'started','native'))
    const permission=position||mode==='text'?'read':'ask',signal=new AbortController().signal
    const log=new RunLog(db,{item,ticket,signal,started,valid:()=>true,received:()=>{},progress:()=>{},
      preview:{input:prompt,permission,model:'离线样例',recipient:item.source.executor}})
    // 使用保留的无效客户端路径，误走真实程序也只能失败；不获取账户和本机客户端配置。
    const run:AgentRun={permission,signal,prompt,model:'离线样例',cwd:root.path,mcp:false,
      client:{engine:item.source.engine,version:'离线',file:'',env:{},current:()=>true},valid:()=>true,sessionReady:()=>{},
      submitted:()=>log.mark('submittedAt'),started:()=>{started();log.mark('startedAt')},
      ended:()=>{log.data.endedAt=new Date().toISOString()},text:value=>log.text(value),step:step=>log.step(step),
      diff:()=>{},tokens:value=>{log.data.tokens=value},ask:ask??(async()=> '允许一次')}
    const input:DeliveryRun={...intent,run,attemptId:ticket.id}
    /** 原队列只有结束事实才能释放占用；未知结果即使记录有正文也不能捏造结束。 */
    function end(result:'done'|'failed'|'unknown'|'notStarted'='done') {
      log.finish(result)
      // 未曾投递不能虚构启动与终态。仅原队列核实未启动后，测试才允许走正式的重试动作。
      if(result==='notStarted')atomic(db,()=>applyStart(db,ticket,result,'native'))
      else atomic(db,()=>finish(db,ticket,result,'native'))
    }
    return {input,run,end}
  }
  /** 注入单次协议回应。只有原 NativeApproval 确实返回许可才写本例文件，再发送同一操作的完成事件。 */
  async function develop(next:string,ask?:AgentRun['ask']) {
    const {input,end}=attempt(0,ask)
    const writer=new NativeDeliveryWriter(db,input)
    try {
      await writer.execute(async run=>{
        assert.equal(run.patchOnly,true)
        run.submitted?.()
        run.started?.()
        const before=readFileSync(file,'utf8')
        const changes=[{path:'twice.mjs',kind:{type:'update',move_path:null},diff:'@@ -1 +1 @@\n-'+before+'+'+next}]
        const item={id:'变更',changes}
        const approval=new NativeApproval(run)
        approval.observe(item,false)
        const fields={itemId:item.id,turnId:'本轮'}
        const response=await approval.decide('item/fileChange/requestApproval',fields,'本轮')
        if(response.decision==='accept') {
          writeFileSync(file,next)
          approval.observe({...item,status:'completed'},true)
          approval.verify()
        }
        run.text('本例开发说明，未自行启动测试。')
        run.tokens(73)
        run.ended?.('completed')
      })
      end()
    } catch(error) {end(error instanceof Error&&error.message==='OUTCOME_UNKNOWN'?'unknown':'failed');throw error}
  }
  /** 仅模拟空目录问答的回执。材料从实际 Git 取得，投题前和回报后按原协议重新核对文件。 */
  async function review(answer='[PASS]\n检查了本次运算和边界输入。') {
    const {input,end}=attempt(1)
    await reviewDelivery(db,input,async packet=>{
      assert.equal(await packet.beforeSend?.(),true)
      assert.match(packet.packet.question,/twice\.mjs/)
      assert.ok(!packet.packet.question.includes('本例开发说明'))
      packet.submitted?.()
      packet.started?.()
      packet.ended?.('end_turn')
      return {text:answer,citations:[]}
    }).then(()=>end(),error=>{end('failed');throw error})
  }
  return {base,db,delivery,file,root,steps,queue,publish,read,proof,decide,target,attempt,develop,review}
}
