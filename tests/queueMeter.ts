import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {isMainThread,parentPort,Worker,workerData} from 'node:worker_threads'
import {addBudget,meterBlock,meterView,queueMeterSchema,reserveCall,setCapacity,settleCall,
  type MeterTarget} from '../desktop/queueMeter'

const login:MeterTarget={scope:'商城',taskId:'登录',sessionId:'开发',paths:[]}
const review={...login,sessionId:'复核'}
const question={scope:'个人',taskId:null,sessionId:'咨询',paths:[]}
const empty={capacity:0,occupied:0,limit:0,used:0,held:0,revision:0}

/** 与调用服务采用相同的短写事务。任一业务拒绝或断言失败都不能留下部分预留。 */
function write(db:DatabaseSync,action:()=>void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    action()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 普通用例仅创建独立内存库，不打开既有个人库、测试库或外部会话。 */
function memory(t:TestContext) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(queueMeterSchema)
  return db
}

/** 竞争和重开使用同一份全新临时库。只清理本次明确创建的单个文件和空目录。 */
function disk(t:TestContext) {
  const parent=realpathSync(tmpdir())
  const root=mkdtempSync(join(parent,'bandi-meter-'))
  const file=join(root,'测试.sqlite')
  const connections:DatabaseSync[]=[]
  /** 每次重开直接读取原有事实，不能在连接初始化时重置未知或中断调用。 */
  function open() {
    const db=new DatabaseSync(file)
    connections.push(db)
    return db
  }
  t.after(()=>{
    for (const db of connections) if (db.isOpen) db.close()
    assert.equal(dirname(root),parent)
    assert.equal(realpathSync(root),root)
    unlinkSync(file)
    rmdirSync(root)
  })
  const db=open()
  db.exec(queueMeterSchema)
  return {db,file,open}
}

type Competitor={file:string,gate:SharedArrayBuffer,session:string}
type Outcome='已预留'|'额度用尽'

/** 两线程先从各自连接观察同一个剩余次数，再一起申请；锁等待失败不能充当预算拒绝。 */
function compete({file,gate,session}:Competitor) {
  const db=new DatabaseSync(file,{timeout:5000})
  const target={...login,sessionId:session}
  const ready=new Int32Array(gate)
  try {
    assert.equal(meterBlock(db,target),'')
    // 先到者只能等待第二个连接完成读校验，防止顺序执行被误报为最后一次并发竞争。
    if (Atomics.add(ready,0,1)===0) assert.notEqual(Atomics.wait(ready,0,1,10000),'timed-out')
    else Atomics.notify(ready,0)
    try {
      write(db,()=>assert.equal(reserveCall(db,target,session),true))
      parentPort!.postMessage('已预留')
    } catch (error) {
      // 失败必须是写事务复核发现额度耗尽，不能是同会话、目录、并发名额限制或数据库异常。
      assert.match(String(error),/REVISION_CONFLICT/)
      assert.equal(meterBlock(db,target),'budget')
      parentPort!.postMessage('额度用尽')
    }
  } finally {db.close()}
}

/** 在测试包的独立工作线程运行同一份计量实现，等待真实连接关闭后才重开检查或清理。 */
function worker(input:Competitor):Promise<Outcome> {
  return new Promise((resolve,reject)=>{
    const thread=new Worker(__filename,{workerData:input})
    let answer:Outcome|undefined
    thread.once('message',value=>{answer=value})
    thread.once('error',reject)
    // 没有结果的异常退出不能推断为预留未发生。
    thread.once('exit',code=>{
      if (code===0&&answer) resolve(answer)
      else reject(Error('并发计量线程异常退出'))
    })
  })
}

if (!isMainThread) compete(workerData)
else {
  test('并发和任务额度默认关闭，必须分别明确设置；拒绝过期、无事务、空标识和不安全数值',t=>{
    const db=memory(t)
    assert.deepEqual(meterView(db,'商城','登录'),empty)
    assert.throws(()=>meterView(db,'',null),/INVALID_REQUEST/)
    assert.throws(()=>meterView(db,'','登录'),/INVALID_REQUEST/)
    assert.equal(meterBlock(db,question),'capacity')
    // 各类写入都必须由业务事务包裹，否则后续登记失败时会留下无法核验的额度变更。
    for (const action of [()=>setCapacity(db,2,0),()=>addBudget(db,'商城','登录',1,0),
      ()=>reserveCall(db,login,'首次'),()=>settleCall(db,'首次','ended')]) assert.throws(action,/INVALID_REQUEST/)
    // 不允许溢出取整，亦不可通过空任务号伪装普通问题绕开额度。
    for (const n of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]) {
      assert.throws(()=>write(db,()=>setCapacity(db,n,0)),/INVALID_REQUEST/)
      assert.throws(()=>write(db,()=>addBudget(db,'商城','登录',n,0)),/INVALID_REQUEST/)
    }
    assert.throws(()=>meterBlock(db,{...question,taskId:''}),/INVALID_REQUEST/)
    assert.throws(()=>meterBlock(db,{...question,paths:['相对目录']}),/INVALID_REQUEST/)
    // 第二次设置仍携带初始名额，模拟旧窗口覆盖其他窗口已经确认的新上限。
    write(db,()=>setCapacity(db,2,0))
    assert.throws(()=>write(db,()=>setCapacity(db,3,0)),/REVISION_CONFLICT/)
    assert.equal(meterBlock(db,login),'budget')
    // 只配置并发名额时可处理普通问题，任务仍必须有单独额度。
    assert.equal(meterBlock(db,question),'')
    // 上限本身合法，但再加一次会丢失整数精度。过期修订必须与数值越界分别报告。
    write(db,()=>addBudget(db,'商城','登录',Number.MAX_SAFE_INTEGER,0))
    assert.throws(()=>write(db,()=>addBudget(db,'商城','登录',1,1)),/INVALID_REQUEST/)
    assert.throws(()=>write(db,()=>addBudget(db,'商城','登录',1,0)),/REVISION_CONFLICT/)
  })

  test('同会话与父子目录跨项目互斥，兄弟目录独立；缩限保留原占用，普通问题不占任务额度',t=>{
    const db=memory(t)
    const current={...login,paths:['D:/虚构/前端/页面','D:/虚构/服务','D:/虚构/资源%_']}
    const parallel={...question,paths:['D:/虚构/前端备份','D:/虚构/前端/页面二']}
    write(db,()=>{
      setCapacity(db,2,0)
      addBudget(db,'商城','登录',3,0)
      reserveCall(db,current,'首次')
    })
    // 比较目录只操作虚构字符串。分隔符、大小写、末尾斜线和目录顺序不能绕过冲突。
    assert.equal(meterBlock(db,{...question,sessionId:login.sessionId}),'session')
    for (const path of ['d:\\虚构\\服务\\','D:/虚构/前端','D:/虚构/服务/接口']) {
      const blocked={...question,paths:[path]}
      assert.equal(meterBlock(db,blocked),'directory')
      assert.throws(()=>write(db,()=>reserveCall(db,blocked,'冲突')),/REVISION_CONFLICT/)
    }
    assert.equal(meterBlock(db,parallel),'')
    // 目录只在数据库内精确比对，SQL 通配字符在本地路径中仍是普通字符。
    assert.equal(meterBlock(db,{...parallel,paths:['D:/虚构/资源新/页面']}),'')
    assert.equal(meterBlock(db,{...parallel,paths:['D:/虚构/资源%_/页面']}),'directory')
    // 预留后缩限至一个名额，现有两项都必须取得终态或明确未启动的证据才能释放。
    write(db,()=>{
      reserveCall(db,parallel,'问答')
      settleCall(db,'问答','started')
      setCapacity(db,1,2)
    })
    assert.deepEqual(meterView(db,'个人',null),{...empty,capacity:1,occupied:2})
    assert.equal(meterBlock(db,review),'capacity')
    // 缩限后第一项结束只使占用降到上限，必须再释放另一项才有空位。
    write(db,()=>settleCall(db,'问答','ended'))
    assert.equal(meterBlock(db,review),'capacity')
    write(db,()=>settleCall(db,'首次','notStarted'))
    assert.equal(meterBlock(db,review),'')
  })

  test('未启动释放，启动与终态按尝试去重，矛盾事实不覆盖；同名任务按范围隔离',t=>{
    const db=memory(t)
    const target={...login,paths:['D:/虚构/前端','D:/虚构/服务']}
    write(db,()=>{
      setCapacity(db,4,0)
      addBudget(db,'商城','登录',2,0)
      assert.ok(reserveCall(db,target,'尝试'))
      assert.equal(reserveCall(db,{...target,paths:['d:/虚构/服务','D:/虚构/前端/']},'尝试'),false)
    })
    // 即使仍是同一调用，也不能将预留的路径改成另一个范围，或者重复预留到其他会话。
    for (const patch of [{scope:'乙'},{taskId:null},{sessionId:'测试'},{paths:[]}]) {
      assert.throws(()=>write(db,()=>reserveCall(db,{...target,...patch},'尝试')),/REQUEST_CONFLICT/)
    }
    // 原尝试确定未启动后可归还额度，但再次执行必须换号。两种事实各自重放都不能重复计量。
    write(db,()=>{
      settleCall(db,'尝试','notStarted')
      settleCall(db,'尝试','notStarted')
      reserveCall(db,login,'新尝试')
      settleCall(db,'新尝试','started')
      settleCall(db,'新尝试','started')
    })
    // 矛盾回执既不能复活已释放的预留，也不能将已经启动的调用退回为未启动。
    assert.throws(()=>write(db,()=>reserveCall(db,target,'尝试')),/REVISION_CONFLICT/)
    assert.throws(()=>write(db,()=>settleCall(db,'尝试','ended')),/REVISION_CONFLICT/)
    assert.throws(()=>write(db,()=>settleCall(db,'新尝试','notStarted')),/REVISION_CONFLICT/)
    assert.throws(()=>write(db,()=>settleCall(db,'未知编号','started')),/REVISION_CONFLICT/)
    // 无论终态在启动前还是后送达，消耗各一次；另一个范围的同名任务无权借用额度。
    assert.deepEqual(meterView(db,'乙','登录'),{...empty,capacity:4,occupied:1})
    assert.equal(meterBlock(db,{...review,scope:'乙'}),'budget')
    write(db,()=>{
      settleCall(db,'新尝试','ended')
      settleCall(db,'新尝试','ended')
      // 复核的终态先到，迟到的启动事实不得新增消耗或重新占位。
      reserveCall(db,review,'复核')
      settleCall(db,'复核','ended')
      settleCall(db,'复核','started')
    })
    assert.deepEqual(meterView(db,'商城','登录'),{...empty,capacity:4,limit:2,used:2,revision:1})
    assert.equal(meterBlock(db,review),'budget')
  })

  test('双连接同时争最后一次，重开未知仍占用，单独追加后只再允许一次，重复结算不重计',async t=>{
    const {db,file,open}=disk(t)
    write(db,()=>{
      setCapacity(db,3,0)
      addBudget(db,'商城','登录',1,0)
    })
    db.close()
    // 并发名额足够、会话不同且无目录，唯一竞争项是同一任务的最后一次额度。
    const gate=new SharedArrayBuffer(4)
    const sessions=['开发','复核']
    const result=await Promise.all(sessions.map(session=>worker({file,gate,session})))
    assert.deepEqual([...result].sort(),['已预留','额度用尽'])
    const winner=sessions[result.indexOf('已预留')]
    const first=open()
    // 未收到启动证据时保留预留，不因重开而自动释放或计作已启动。
    const held={capacity:3,occupied:1,limit:1,used:0,held:1,revision:1}
    assert.deepEqual(meterView(first,'商城','登录'),held)
    write(first,()=>settleCall(first,winner,'started'))
    first.close()
    const second=open()
    // 已启动但终态未知仍占全局名额。追加只提高任务上限，不再发起新尝试。
    assert.deepEqual(meterView(second,'商城','登录'),{...held,used:1,held:0})
    write(second,()=>addBudget(second,'商城','登录',1,1))
    assert.throws(()=>write(second,()=>addBudget(second,'商城','登录',1,1)),/REVISION_CONFLICT/)
    assert.deepEqual(meterView(second,'商城','登录'),{...held,used:1,held:0,limit:2,revision:2})
    const extra={...login,sessionId:'补充核对'}
    // 其他服务写入失败回滚时，追加额度仍在，同一预留不能遗留半条记录。
    assert.throws(()=>write(second,()=>{
      reserveCall(second,extra,'追加')
      throw Error('模拟外层回滚')
    }),/模拟外层回滚/)
    assert.equal(meterBlock(second,extra),'')
    // 用同一编号重新预留以排除回滚残留，再换会话验证阻塞来自用尽的额度。
    write(second,()=>assert.ok(reserveCall(second,extra,'追加')))
    assert.equal(meterBlock(second,{...login,sessionId:'再次申请'}),'budget')
    write(second,()=>{
      settleCall(second,'追加','ended')
      settleCall(second,winner,'ended')
      settleCall(second,winner,'ended')
    })
    // 最后重开核对持久化结果，重复终态不能退还已消耗的两次调用。
    second.close()
    assert.deepEqual(meterView(open(),'商城','登录'),{...empty,capacity:3,limit:2,used:2,revision:2})
  })
}
