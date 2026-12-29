/** 由验收驱动在主进程持有单次只读回包。只认本批安装程序、资料目录和主框架，不修改全局 IPC、预加载桥或服务。 */
export function holdView({BrowserWindow,app},{profile,target}){
  const {isDeepStrictEqual:same}=process.getBuiltinModule('node:util')
  const {randomUUID}=process.getBuiltinModule('node:crypto')
  const [owner,...others]=BrowserWindow.getAllWindows()
  const contents=owner?.webContents,frame=contents?.mainFrame,channel='review-delivery'
  const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
  const stamp=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
  // 转交表达式只允许原桥的三个字段和已知 UUID。额外参数、其他分工或非安装程序一律停在此处。
  if(!frame||others.length||!app.isPackaged||app.getPath('userData')!==profile||
    !uuid(target.scopeId)||!uuid(target.taskId)||target.version!==1||
    !same(Object.keys(target).sort(),['scopeId','taskId','version']))throw Error('STALE_VIEW_ID')
  let phase='armed',forwarded=0,released=0,old,prior,disposed=false,changed=false
  let captured,release,done
  const waiting=new Promise(resolve=>{captured=resolve})
  const gate=new Promise(resolve=>{release=resolve})
  const finished=new Promise(resolve=>{done=resolve})
  const changedFrame=()=>{changed=true}
  /** 每次转交和放行前均重验同一主窗；重载、关窗或替换框架后，即便任务编号相同也不得转投。 */
  function original(){
    const windows=BrowserWindow.getAllWindows()
    if(changed||disposed||windows.length!==1||windows[0]!==owner||owner.isDestroyed()||
      contents.isDestroyed()||contents.mainFrame!==frame||app.getPath('userData')!==profile)
      throw Error('STALE_VIEW_WINDOW')
  }
  /** 通过原主框架重走唯一公开只读桥。局部监听已自动卸下，服务收到一次原号读取，写意图和其他通道绝不转发。 */
  async function read(command){
    original()
    if(!uuid(command?.requestId)||!same(command,{op:'read',target,requestId:command.requestId}))
      throw Error('STALE_VIEW_READ')
    // 本地返回对象由原包产生，原样交还。不把原件、核对号或申请人投影带出应用。
    let reply
    try{reply=await frame.executeJavaScript('window.reviewDelivery('+JSON.stringify(command)+')')}
    catch{throw Error('STALE_VIEW_BRIDGE')}
    original()
    const desk=reply?.desk
    if(reply?.requestId!==command.requestId||reply.error||!same(desk?.target,target)||desk.project!==true||
      desk.kind!=='export'||!stamp(desk.stamp))throw Error('STALE_VIEW_REPLY')
    return reply
  }
  /** 一版必须已批准且只有列顺序测试；旧表头截图、无回执投影及本机补测均不允许进入暂存。 */
  function first(desk){
    const [row]=desk.versions,run=row?.test
    if(desk.versions.length!==1||row.version!==1||!row.id||!stamp(row.stamp)||row.stage!=='ready'||
      !same(desk.available,['return'])||row.session||row.submittedAt||row.decidedAt||!run?.attemptId||
      run.source!=='approved'||run.checks.length!==1||run.checks[0].passed!==true||
      run.checks[0].observed!=='字段顺序正确')throw Error('STALE_VIEW_FIRST')
  }
  /** 用不同的新只读号核对二版。首版在历史中的同一取证、同一命令回执必须保留，二版只能申请运行测试。 */
  async function second(){
    const {desk}=await read({op:'read',requestId:randomUUID(),target})
    const [history,next]=desk.versions,[ready]=old.desk.versions
    if(desk.versions.length!==2||desk.stamp===old.desk.stamp||history.version!==1||history.stage!=='returned'||
      !history.decidedAt||history.id!==ready.id||history.stamp!==ready.stamp||!same(history.test,ready.test))
      throw Error('STALE_VIEW_HISTORY')
    // 同一分工下的成果版与取证必须独立，不能让旧命令作为第二版已核实的依据。
    if(next.version!==2||!next.id||next.id===ready.id||!stamp(next.stamp)||next.stamp===ready.stamp||
      next.stage!=='testing'||next.test||next.session||next.submittedAt||next.decidedAt||!same(desk.available,['test'])||
      !same(next.issues.map(row=>[row.item,!!row.resolvedAt]),[['01',true],['02',false]]))
      throw Error('STALE_VIEW_SECOND')
    return desk
  }
  /** 仅拦截该帧下一次主动重新核对。服务正常应答后才开始等待，避免消耗服务超时或伪造离线状态。 */
  async function intercept(event,command,...extra){
    if(phase!=='armed')throw Error('STALE_VIEW_ONCE')
    phase='reading'
    try{
      if(event.sender!==contents||event.senderFrame!==frame||extra.length)throw Error('STALE_VIEW_SENDER')
      const reply=await read(command)
      forwarded++
      first(reply.desk)
      // 只保留原始对象，任何中止或意外重载都不能改发给另一个页面。
      old=reply
      phase='held'
      captured(true)
      if(!await gate||phase!=='releasing')throw Error('STALE_VIEW_ABORTED')
      original()
      released++
      phase='returned'
      // 等当前 IPC 处理器已返回，再允许驱动核对后续帧；只宣称原回包释放，不推断渲染器内部的消费行为。
      setImmediate(()=>done(true))
      return reply
    }catch{
      phase='failed'
      captured(false)
      done(false)
      throw Error('STALE_VIEW_INTERCEPT')
    }
  }
  frame.ipc.handleOnce(channel,intercept)
  contents.on('did-start-navigation',changedFrame)
  return {
    /** 等待本次读取，超时只中止，不点第二次、不重发。 */
    async captured(){
      let timer
      try{
        const expired=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),12000)})
        if(!await Promise.race([waiting,expired])||phase!=='held')throw Error('STALE_VIEW_CAPTURE')
        original()
      }finally{clearTimeout(timer)}
    },
    /** 必须在同一原任务的第二版已生效后释放，一次消费后禁止重试。 */
    async release(){
      if(phase!=='held'||forwarded!==1)throw Error('STALE_VIEW_PHASE')
      phase='checking'
      prior=await second()
      phase='releasing'
      release(true)
      if(!await finished||phase!=='returned')throw Error('STALE_VIEW_RETURN')
    },
    /** 仅回传脱敏计数。放行后的独立读取须与放行前投影完全相符，不能只查当前版本号。 */
    async evidence(){
      if(phase!=='returned'||released!==1||!same(prior,await second()))throw Error('STALE_VIEW_CHANGED')
      return {forwarded,released,bound:true}
    },
    /** 只在尚未收到读请求时撤掉本帧的单次监听。异常中止原等待，禁止补造任何应答。 */
    dispose(){
      if(disposed)return
      disposed=true
      if(!contents.isDestroyed()){
        contents.off('did-start-navigation',changedFrame)
        // 同页导航也可能使本批失效，此时旧框架仍在，应撤掉未消费的监听；新框架的处理器绝不碰。
        if(phase==='armed'&&contents.mainFrame===frame)frame.ipc.removeHandler(channel)
      }
      captured(false)
      release(false)
      old=prior=undefined
    }
  }
}
