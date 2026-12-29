/** 读取本次受控进程的选址计数，核实失败返回 -1，在任何外发前阻断。主进程独立执行，不读取路径或选框内容。
 * w3ilhe3y 把可改写选框当成前置条件，和普通工作区的四锁冲突。此处只认原锁及主进程只读计数、临时收紧方法。 */
export function guardCount({app,BrowserWindow,dialog},profile){
  const [win,...others]=BrowserWindow.getAllWindows()
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    others.length||typeof win?.webContents?.mainFrame?.ipc?.handleOnce!=='function')return -1
  const locked=(object,key,hidden=false)=>{
    const field=Object.getOwnPropertyDescriptor(object,key)
    return typeof field?.value==='function'&&!field.writable&&!field.configurable&&(!hidden||!field.enumerable)
  }
  // 计数与临时拒绝均只在已锁的保存入口上。不能以可替换的函数、访问器或普通页面投影代替。
  if(!['showSaveDialog','showSaveDialogSync','showOpenDialog','showOpenDialogSync'].every(key=>locked(dialog,key)))return -1
  const place=dialog.showSaveDialog
  if(!locked(place,'w20ChoiceCount',true)||!locked(place,'w20BlockChoice',true))return -1
  const count=place.w20ChoiceCount()
  return Number.isSafeInteger(count)&&count>=0?count:-1
}

/** 只观察本轮主窗主动查看任务时的单条只读请求。沿原桥送交一次并原样交还，返回的观察器仅留当前视图归属。
 * 由桌面主进程独立执行，profile 是已验明的新工作区。页面不能借此指定通道、附带路径或覆盖服务应答。 */
export function observeStatus({app,BrowserWindow},profile){
  const {isDeepStrictEqual:same}=process.getBuiltinModule('node:util')
  const [win,...others]=BrowserWindow.getAllWindows()
  const contents=win?.webContents,frame=contents?.mainFrame
  const uuid=value=>typeof value==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(value)
  let state='armed',binding
  /** 原视图不能跨程序或换窗；一旦已交还，仅允许读取一次本次视图的地址，不复制任何问答或模型信息。 */
  function original(){
    const all=BrowserWindow.getAllWindows()
    if(!frame||others.length||all.length!==1||all[0]!==win||win.isDestroyed()||contents.isDestroyed()||
      contents.mainFrame!==frame||!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)
      throw Error('DOC_HISTORY_FRAME')
  }
  /** 单次监听到达时已被原框架移除，原号调用真正的处理器。任何意外消息都中止该批，不转送未知操作。 */
  async function take(event,command,...extra){
    original()
    if(state!=='armed'||extra.length||event.sender!==contents||event.senderFrame!==frame)throw Error('DOC_HISTORY_OWNER')
    state='reading'
    const {requestId,viewId,scopeId,chatId,revision,attemptId}=command??{}
    const target={viewId,scopeId,chatId,revision,attemptId}
    if(![requestId,viewId,scopeId,chatId,attemptId].every(uuid)||!Number.isSafeInteger(revision)||revision<0||
      !same(command,{op:'task.status',requestId,...target}))throw Error('DOC_HISTORY_OPERATION')
    // 仅重走本帧已公开的只读 task.status，不能进入任务确认、补额、导出或重新验证。
    const reply=await frame.executeJavaScript('window.bandi.request('+JSON.stringify(command)+')')
    original()
    if(state!=='reading'||!reply?.status||reply.error||reply.viewId!==viewId||reply.requestId!==requestId)
      throw Error('DOC_HISTORY_RESPONSE')
    binding=target
    state='received'
    return reply
  }
  original()
  frame.ipc.handleOnce('intent',take)
  return {
    /** 仅在首次原回执后交出所见绑定，调用方不得用外部配置或数据库替补。 */
    read(){
      original()
      if(state!=='received')throw Error('DOC_HISTORY_MISSING')
      state='read'
      return binding
    },
    /** 未触发时撤去本帧的一次性监听。旧帧已销毁时不在替换后的窗口操作。 */
    dispose(){
      if(state==='armed'&&!contents.isDestroyed()&&contents.mainFrame===frame)frame.ipc.removeHandler('intent')
      state='disposed'
      binding=undefined
    }
  }
}

/** 在本批已装进程只发送一次无路径、无正文的导出前置核对。仅在该次反例临时拒绝系统保存框，任何触发都失败。
 * 只用原入口允许的临时收紧能力，选框保持原锁。失败也解除本次附加拒绝，正常交付不得借用这次观察。 */
export async function refuseExport({app,BrowserWindow,dialog},{profile,action}){
  const {isDeepStrictEqual:same}=process.getBuiltinModule('node:util')
  const [win,...others]=BrowserWindow.getAllWindows()
  const contents=win?.webContents,frame=contents?.mainFrame
  const {requestId,scopeId,chatId,viewId,revision,confirmationId,deliveryId,version,digest}=action??{}
  const uuid=value=>typeof value==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(value)
  if(![requestId,scopeId,chatId,viewId,confirmationId,deliveryId].every(uuid)||!Number.isSafeInteger(revision)||
    revision<0||![1,2,3].includes(version)||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||
    !same(action,{op:'task.exportPrepare',requestId,scopeId,chatId,viewId,revision,confirmationId,deliveryId,version,digest}))
    throw Error('DOC_HISTORY_COMMAND')
  /** 拒绝期间仅允许原主框架存在。即使意图相同也不得转交另一应用或另一个工作区。 */
  function original(){
    const all=BrowserWindow.getAllWindows()
    if(!frame||others.length||all.length!==1||all[0]!==win||win.isDestroyed()||contents.isDestroyed()||
      contents.mainFrame!==frame||!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)
      throw Error('DOC_HISTORY_FRAME')
  }
  original()
  /** 独立执行时再核原四锁。拒绝可重写、可删除或意外向枚举操作暴露的保护方法。 */
  function fixed(object,key,hidden=false){
    const field=Object.getOwnPropertyDescriptor(object,key)
    if(typeof field?.value!=='function'||field.writable||field.configurable||hidden&&field.enumerable)
      throw Error('DOC_HISTORY_SENTINEL')
    return field.value
  }
  const methods=['showSaveDialog','showSaveDialogSync','showOpenDialog','showOpenDialogSync']
  const locks=()=>methods.map(key=>fixed(dialog,key))
  const prior=locks(),place=prior[0]
  const count=fixed(place,'w20ChoiceCount',true),block=fixed(place,'w20BlockChoice',true)
  // 两个未决反例发生于首次正常选址前；两个旧版反例只在冷启动的新进程回查，均无既有保存次数。
  const before=count.call(place)
  if(before!==0)throw Error('DOC_HISTORY_COUNT')
  let reply,release
  try{release=block.call(place)}catch{throw Error('DOC_HISTORY_SENTINEL')}
  if(typeof release!=='function')throw Error('DOC_HISTORY_SENTINEL')
  try{
    if(count.call(place)!==before)throw Error('DOC_HISTORY_PICKER')
    reply=await frame.executeJavaScript('window.bandi.request('+JSON.stringify(action)+')')
    original()
  }finally{
    // 异常、错号或失联也只释放一次，不接管恢复失败后的正常交付，不通过一次试弹来探测解除结果。
    let result
    try{result=release()}catch{throw Error('DOC_HISTORY_RESTORE')}
    if(result!==undefined&&result!==true||!same(locks(),prior)||fixed(place,'w20ChoiceCount',true)!==count||
      fixed(place,'w20BlockChoice',true)!==block)throw Error('DOC_HISTORY_RESTORE')
    // 即使主程序把错误吞掉、被阻断时没有真正出现原生保存框，也要依据尝试计数判整批失败。
    if(count.call(place)!==before)throw Error('DOC_HISTORY_PICKER')
  }
  // 不接受超时、错号、缺权限、无结果或带有预览的“拒绝”。服务只能返回当前请求的明确版本冲突。
  if(!same(reply,{requestId,error:'REVISION_CONFLICT'}))throw Error('DOC_HISTORY_REFUSAL')
  return {conflict:true,released:true,picker:false}
}
