import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {setImmediate as tick} from 'node:timers/promises'
import {initializeNativeDelivery} from '../desktop/nativeDeliveryRecords'
import {enableNativeQueue,initializeNativeQueue} from '../desktop/nativeQueue'
import {initializeNativeRuns} from '../desktop/nativeRunLog'
import {saveBindings} from '../desktop/orgFolders'
import {appoint,grantResources,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan} from '../desktop/planWork'
import {directory,scanDirectory} from '../desktop/projectIndex'
import {atomic} from '../desktop/queueRecords'
import {recoverQueue} from '../desktop/queueSchedule'
import {Records} from '../desktop/records'
import type {PlanStep} from '../shared/planRules'
import type {QueueCommand,QueueRow} from '../shared/queue'

type Options={keys?:string[],child?:boolean,root?:string,rules?:string[],engine?:'Codex'|'Antigravity'}

/** 每个用例独立创建正式结构的空库。重开只针对本例临时目录，不读写个人库或既有组织库。 */
export function open(root:string){
  return new Records(root,{nativeWork:true,chatIsolation:true,initialize(db,personal){
    initializeOrg(db,personal)
    initializeNativeDelivery(db)
    initializeNativeQueue(db)
    initializeNativeRuns(db)
  }})
}

/** 自虚构项目建立确认版及其工作号。资源只来自本例创建的目录，计划与入队沿用产品入口。 */
export function publish(db:DatabaseSync,options:Options={}){
  const scope=randomUUID(),taskId=randomUUID(),resource=randomUUID()
  const index=options.root?scanDirectory(directory(options.root)):undefined
  const steps=atomic(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(scope,'虚构项目'+scope.slice(0,5))
    const project=scopeOf(db,scope)
    if(index)saveBindings(db,scope,[{id:resource,alias:'虚构资料',index}])
    return (options.keys??['A']).map((key,i):PlanStep=>{
      const postId=appoint(db,project,{botName:'成员'+key,skills:['项目跟进'],engine:options.engine??'Codex'},i===0)
      if(index)grantResources(db,scope,postId,[resource])
      // 使用同一组织规则表，第一条选用，后续选为忽略。原始确认时间和正文不得从测试执行器反填。
      const rules=(options.rules??[]).map((body,j)=>{
        const id=randomUUID()
        db.prepare('INSERT INTO org_rules(id,scope,postId,body) VALUES(?,?,?,?)').run(id,scope,postId,body)
        return {id,choice:j?'skip' as const:'apply' as const}
      })
      return {key,title:'步骤'+key,input:'整理虚构材料'+key,postId,skill:'项目跟进',override:'',
        resourceIds:index?[resource]:[],dependsOn:options.child&&i===1?['A']:[],requiresDelivery:false,independent:false,
        ...(rules.length?{rules}:{})}
    })
  })
  // 预览与提交不共用磁盘写锁；任职和工作映射均由服务按版本重新核对。
  const form={goal:'清点虚构材料',acceptance:'逐条说明',basis:'',feedback:'',proposer:{role:'user' as const,postId:'',leadRevision:0},
    deliveryId:steps[0].postId,deliverySkill:'项目跟进' as const,steps}
  const review=reviewPlan(planContext(db,scope),form)
  atomic(db,()=>publishPlan(db,scope,{taskId,draftId:randomUUID(),baseVersion:0,requestId:randomUUID(),review}))
  return {scope,taskId,form,review}
}

export function controls(db:DatabaseSync){
  const service=new OrganizationService(db,false,true)
  /** 只走主会话现有队列协议。错误由服务决定，测试不得把任意异常当成预期拒绝。 */
  function send(command:QueueCommand,requestId:string=randomUUID()){
    const answer=service.handle({op:'queue',requestId,command})
    assert.equal(answer.requestId,requestId)
    assert.equal(answer.error,undefined,command.kind+' · '+answer.error)
    assert.ok(answer.queue)
    return answer.queue
  }
  /** 按任务和条目确定核对对象。重读面板不发起执行，便于比较启动前与回执后的计量。 */
  function group(taskId:string){
    const result=send({kind:'list'}).view.groups.find(row=>row.taskId===taskId)
    assert.ok(result)
    return result
  }
  /** 预览和确认分开返回，用于在两次请求间改配置、撤权或让核对过期。 */
  function prepare(row:QueueRow,capacity=1,allowance=2){
    const target=ref(row)
    const {execution}=send({kind:'nativePreview',...target})
    assert.ok(execution)
    return {kind:'nativeConfirm' as const,...target,ticket:execution.ticket,
      ...(execution.initialCapacity?{capacity}:{}),...(execution.initialBudget?{allowance}:{})}
  }
  return {service,send,group,prepare}
}

/** 窗口只能交回当前条目和核对印记，不能指定尝试、线程、发送正文或执行者。 */
export function ref({itemId,token}:QueueRow){return {itemId,token}}

/** 按真实重开顺序先撤下旧票、再登记宿主。新宿主的任何预览、模型访问或执行都会使断言失败。 */
export async function reopen(root:string,check:(db:DatabaseSync)=>void){
  const db=open(root).db
  let access=0
  recoverQueue(db)
  const queue=enableNativeQueue(db,{notify:()=>{},bind:()=>{access++;return ''},
    preview:()=>{access++;throw Error('不应访问客户端')},run:async()=>{access++;return 'unknown'}})
  try{
    await tick()
    assert.equal(access,0)
    check(db)
    assert.equal(access,0)
  }finally{await queue.close();db.close()}
}
