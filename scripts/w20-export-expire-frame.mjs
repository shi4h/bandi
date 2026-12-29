/** 仅观察本次普通工作区一条真实的导出准备请求。在原主框架原样交回服务答复，只能在等足期限后核对一次取消。
 * 此方法在被测主进程内执行，不向页面另开端口，不读取既有配置或外部目录。 */
export function observeExport({app,BrowserWindow},profile){
  const {isDeepStrictEqual:same}=process.getBuiltinModule('node:util')
  const {randomUUID}=process.getBuiltinModule('node:crypto')
  const {join,dirname}=process.getBuiltinModule('node:path')
  const [win,...others]=BrowserWindow.getAllWindows(),contents=win?.webContents,frame=contents?.mainFrame
  const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
  const file=join(dirname(profile),'文档导出','文档-v3.md')
  let state='armed',bound,started,originalId

  /** 任一换窗、换库、页面重载或主框架替换都不能继续复用已见的目标。 */
  function current(){
    const all=BrowserWindow.getAllWindows()
    if(others.length||all.length!==1||all[0]!==win||!frame||win.isDestroyed()||contents.isDestroyed()||
      contents.mainFrame!==frame||!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)
      throw Error('EXPORT_EXPIRE_FRAME')
  }

  /** 单次观察只放行原准备意图。原生保存框、路径和正文全部来自原服务，不允许替换、追加参数或二次触发。 */
  async function capture(event,command,...extra){
    current()
    if(state!=='armed'||extra.length||event.sender!==contents||event.senderFrame!==frame)
      throw Error('EXPORT_EXPIRE_OWNER')
    state='reading'
    const {requestId,viewId,scopeId,chatId,revision,confirmationId,deliveryId,version,digest}=command??{}
    const target={viewId,scopeId,chatId,revision,confirmationId,deliveryId,version,digest}
    if(![requestId,viewId,scopeId,chatId,confirmationId,deliveryId].every(uuid)||!Number.isSafeInteger(revision)||
      revision<0||version!==3||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||
      !same(command,{op:'task.exportPrepare',requestId,...target}))throw Error('EXPORT_EXPIRE_PREPARE')
    // handleOnce 已自行卸下。以原请求号送原入口一次，绝不额外请求另一份预览。
    const reply=await frame.executeJavaScript('window.bandi.request('+JSON.stringify(command)+')')
    current()
    const p=reply?.preview,work=reply?.status?.work,doc=work?.document
    if(state!=='reading'||reply?.error||reply?.requestId!==requestId||reply?.viewId!==viewId||
      work?.review?.accepted!==true||work.confirmationId!==confirmationId||doc?.deliveryId!==deliveryId||
      doc?.digest!==digest||doc.version!==3||!uuid(p?.exportId)||!Number.isSafeInteger(p.bytes)||p.bytes<1||p.bytes>4194304||
      typeof doc.body!=='string'||p.bytes!==Buffer.byteLength(doc.body))
      throw Error('EXPORT_EXPIRE_RESPONSE')
    // 第七候选只持服务内单调时钟，修复候选还向页面提供到期时点。两者均须完整等待五分钟。
    const preview={exportId:p.exportId,path:file,exists:true,size:Buffer.byteLength('旧虚构稿'),version,digest,bytes:p.bytes}
    if(Object.hasOwn(p,'expiresAt')){
      const now=Date.now()
      if(!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=now||p.expiresAt>now+300000)throw Error('EXPORT_EXPIRE_EXPIRY')
      preview.expiresAt=p.expiresAt
    }
    if(!same(preview,p))throw Error('EXPORT_EXPIRE_TARGET')
    originalId=requestId
    started=performance.now()
    bound={...target,exportId:p.exportId}
    state='captured'
    return reply
  }

  current()
  frame.ipc.handleOnce('intent',capture)
  return {
    /** 等待前只给本批核验器一次内存对照机会。不得把原 ID、摘要或工作区信息放入审阅结果。 */
    read(){
      current()
      if(state!=='captured')throw Error('EXPORT_EXPIRE_MISSING')
      state='waiting'
      return {...bound}
    },
    /** 先在原主进程独立核实期限，再生成新请求号只撤销已见原号。禁止写入、点击过期按钮或发第二个决定。 */
    async cancel(){
      current()
      if(state!=='waiting')throw Error('EXPORT_EXPIRE_SPENT')
      state='spent'
      const elapsed=Math.floor(performance.now()-started)
      if(elapsed<302000||elapsed>330000)throw Error('EXPORT_EXPIRE_TIME')
      const requestId=randomUUID()
      if(requestId===originalId)throw Error('EXPORT_EXPIRE_REQUEST')
      const action={op:'task.exportCancel',requestId,...bound}
      const reply=await frame.executeJavaScript('window.bandi.request('+JSON.stringify(action)+')')
      current()
      if(!same(reply,{requestId,error:'REVISION_CONFLICT'}))throw Error('EXPORT_EXPIRE_REFUSAL')
      return elapsed
    },
    /** 只释放本次未触发的单帧监听。原响应到达后不碰其他处理器，不保存本轮票据。 */
    dispose(){
      if(state==='armed'&&!contents.isDestroyed()&&contents.mainFrame===frame)frame.ipc.removeHandler('intent')
      state='disposed'
      bound=originalId=undefined
    }
  }
}

/** 在新库只读事务内核对同一已验收版、首次新建取消记录及原目标。仅返回内存印记，不导出地址、标识或正文。 */
export function exportSnapshot({app},{profile,database,binding}){
  const {join,dirname}=process.getBuiltinModule('node:path')
  const hash=text=>process.getBuiltinModule('node:crypto').createHash('sha256').update(text).digest('hex')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('EXPORT_EXPIRE_PROFILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
       db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('EXPORT_EXPIRE_DB')
    const counts={attempts:1,chat_history:1,local_tasks:1,task_runs:2,task_increases:1,documents:3,document_sources:9,
      feedback_returns:1,feedback_items:2,feedback_decisions:2,document_acceptances:1,document_exports:1,queue_attempts:0}
    // 所有生成在选址前已结算，等待、超时与同号核查都不能触发新任务或写入预留。
    if(Object.entries(counts).some(([table,n])=>db.prepare('SELECT count(*) n FROM '+table).get().n!==n))
      throw Error('EXPORT_EXPIRE_COUNT')
    const row=db.prepare('SELECT e.*,d.body,d.digest FROM document_exports e JOIN document_acceptances a USING(reviewId) '+
      'JOIN documents d ON d.taskId=a.taskId AND d.deliveryId=a.deliveryId AND d.version=a.version AND d.digest=a.digest '+
      'JOIN local_tasks t ON t.id=d.taskId JOIN task_receipts r ON r.task=t.id '+
      'WHERE r.requestId=? AND t.scope=? AND t.chat=? AND d.deliveryId=? AND d.version=3 AND d.digest=?')
      .get(binding.confirmationId,binding.scopeId,binding.chatId,binding.deliveryId,binding.digest)
    // 仅第一笔空目标选择主动取消，第二份原号不能已有决定或复用第一号。取消本身不能产生文件摘要。
    const path=join(dirname(profile),'文档导出','文档-v3.md')
    if(!row||row.exportId===binding.exportId||row.name!=='文档-v3.md'||row.targetRef!==hash(path.toLowerCase())||
      row.action!=='task.exportCancel'||row.state!=='cancelled'||row.beforeDigest!==null||row.beforeSize!==0||
      row.afterDigest!==null||row.afterSize!==null||row.finished===null||row.digest!==hash(row.body))
      throw Error('EXPORT_EXPIRE_LEDGER')
    return hash(JSON.stringify(row))
  }finally{db.close()}
}
