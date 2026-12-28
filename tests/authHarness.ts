import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import type {TestContext} from 'node:test'
import {AuthService} from '../desktop/authService'
import {initializeAuth,recoverAuth} from '../desktop/authRecords'
import {OrganizationService} from '../desktop/organization'
import {directory} from '../desktop/projectIndex'
import {atomic} from '../desktop/queueRecords'
import {recoverQueue} from '../desktop/queueSchedule'
import {Records} from '../desktop/records'
import type {ActionKind,AuthAnswer,AuthDesk} from '../shared/auth'
import {seedAuth} from './authFixture'

export const prior='姓名,电话,房间\n用户备注,保持,原样\n',after='姓名,房间,电话\n用户备注,保持,原样\n'

/** 只接受服务核对成功的原页，不让测试将错误提示当作一次合法批准。 */
export function desk(answer:AuthAnswer) {
  assert.equal(answer.error,undefined)
  assert.ok(answer.desk)
  return answer.desk
}

/** 从窗内最近一次核对提取本次申请，调用方可复用原消息模拟双击，但不得直接指定执行内容。 */
export function decide(view:AuthDesk,allow=true,reason='') {
  return {op:'decide' as const,requestId:randomUUID(),target:view.target,stamp:view.stamp,
    approvalId:view.entries.at(-1)!.approvalId,allow,reason}
}

/** 每条测试使用专用库和两个独立窗口。传入确认分工函数时只准备工作，不模拟引擎启动或预先建立申请。
 * 返回的 records 与 db 都指向当前连接，便于重开后用真实库身份核查退出影响，不另开连接。 */
export function harness(t:TestContext,scenario:'template'|'login'|((db:Records['db'],home:string)=>ReturnType<typeof seedAuth>)='template') {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-approval-'))
  const original=directory(root).identity,home=join(root,'样本'),profile=join(root,'专用库')
  const file=join(home,'前端','导出模板.csv')
  for (const path of [profile,home,...['前端','服务','小程序'].map(name=>join(home,name))]) mkdirSync(path)
  writeFileSync(file,prior,{flag:'wx'})
  writeFileSync(join(home,'服务','字段约定.csv'),'姓名,房间,电话\n',{flag:'wx'})
  // 库的应用标识和建表过程与实窗一致，不连接工作目录或系统已有数据。
  const open=()=>new Records(profile,{initialize:initializeAuth,approval:true})
  let records=open(),db=records.db
  const key=typeof scenario==='function'?scenario(db,home):seedAuth(db,home,scenario)
  const starts:(()=>Promise<void>)[]=[],signals:{scope:string,count:number}[]=[]
  let offset=0
  /** 使用两个独立组织实例绑定同一个项目。副窗通过组织入口进入，不借主窗的查看凭据。 */
  function connect() {
    const windows=[new OrganizationService(db,false,true),new OrganizationService(db,true,true)]
    const primary=windows[0].handle({op:'visit',targetId:key.scopeId,requestId:randomUUID()})
    assert.equal(primary.view?.scope.id,key.scopeId)
    const first=windows[1].handle({op:'open',requestId:randomUUID()})
    const second=windows[1].handle({op:'select',scopeId:first.view?.scope.id,revision:first.view?.scope.revision,
      targetId:key.scopeId,requestId:randomUUID()})
    assert.equal(second.view?.scope.id,key.scopeId)
    // 仅推迟调度时机，执行器仍运行实际本地写入和固定子进程，便于在批准与领取之间插入一次变化。
    const service=new AuthService({db,home,owner:(id,side,leave)=>windows[side?1:0].actionOwner(id,leave),
      clock:()=>Date.now()+offset,schedule:run=>{starts.push(run)},notify:(scope,count)=>signals.push({scope,count})})
    return {service,windows}
  }
  // 断言可能在绑定副窗时就失败，先注册对本例新目录的清理，再调用实际入口。
  let pair:ReturnType<typeof connect>
  t.after(()=>{
    pair?.service.close()
    db.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===original)
    rmSync(root,{recursive:true,maxRetries:3})
  })
  pair=connect()
  // 新版提议必须先收到本轮核实回执。旧审批演练仍在创建时模拟一份申请，重启不补发。
  if (typeof scenario!=='function') pair.service.seed(key)
  /** 每次读取和决定均走实际入口，重开前的服务对象不能接收下一批请求。 */
  const send=(raw:unknown,secondary=false)=>pair.service.handle(raw,secondary)
  const read=(secondary=false)=>desk(send({op:'read',target:key,requestId:randomUUID()},secondary))
  const propose=(kind:ActionKind,view=read())=>desk(send({op:'propose',kind,target:key,stamp:view.stamp,requestId:randomUUID()}))
  /** 用户同意只产生已授权记录，必须有且只有一个待领取回调才能继续核对真正的执行结果。 */
  async function execute(view=read()) {
    const approved=desk(send(decide(view)))
    assert.equal(approved.entries.at(-1)?.state,'approved')
    assert.equal(starts.length,1)
    await starts.shift()!()
    return read()
  }
  /** 按本机服务顺序重开同一测试库，同时更新退出核对所用的库实例。失联核对在调度恢复之前，不调用任何本机动作。 */
  function reopen() {
    pair.service.close()
    db.close()
    records=open()
    db=records.db
    atomic(db,()=>recoverAuth(db))
    recoverQueue(db)
    pair=connect()
  }
  return {key,home,profile,file,starts,signals,read,send,propose,execute,reopen,contents:()=>readFileSync(file,'utf8'),
    // 退出清单必须读取本轮服务实际持有的库，重开后不得保留旧库实例。
    get records(){return records},
    move:(delta:number)=>{offset+=delta},get db(){return db},get service(){return pair.service},get windows(){return pair.windows}}
}
