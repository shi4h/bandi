/** 只读本轮主窗的新工作区。入参为应用、已核实的新库及当前可见草案，返回只在本轮内比较的印记。
 * 该函数由桌面主进程独立执行，不能捕获驱动变量。禁止建表、修改内容或将原编号、原文输出到报告。 */
export function readDraft({app},{profile,database,view}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('DOC_EXPIRE_PROFILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('DOC_EXPIRE_DB')
    // 当前只有一次个人答复、一个本地待确认版本。连失败尝试、取消的导出或新增授权也不能混入本轮。
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    const empty=['local_tasks','task_runs','task_receipts','task_increases','documents','document_acceptances',
      'document_exports','queue_attempts','queue_calls','auth_actions']
    if(['attempts','chat_history','task_drafts'].some(table=>count(table)!==1)||empty.some(table=>count(table)!==0))
      throw Error('DOC_EXPIRE_ACTION')
    // 只认同一人、同一任职和聊天的完整定稿。引用顺序、核对版本和题目归属不能被同名答复替代。
    const row=db.prepare("SELECT d.*,h.text,h.sources,h.permission,h.skillRevision,h.question FROM task_drafts d "+
      "JOIN visible_history h USING(scope,chat,attemptId) JOIN attempts a ON a.id=h.attemptId AND a.scope=h.scope AND a.chat=h.chat "+
      "JOIN scopes s ON s.id=h.scope AND s.kind='personal' JOIN chats c ON c.scope=h.scope AND c.id=h.chat AND c.title='主会话' "+
      "WHERE h.engine='Codex' AND h.bot='research' AND h.skill='organize' AND a.state='completed' AND a.calls=1 "+
      "AND h.seq>0 AND h.requiredSeq IS NULL AND d.revision=1").get()
    if(!row?.payload||!row.text.trim()||row.text!==view.answer||row.question!==view.question||!/^[a-f0-9]{64}$/.test(row.digest))
      throw Error('DOC_EXPIRE_ORIGIN')
    // 以页面可见字段核实持久化草案。草案印记的业务校验仍由产品重新打开时执行，脚本不能另造有效核对号。
    const {isDeepStrictEqual:same}=process.getBuiltinModule('node:util')
    const fields={attemptId:row.attemptId,revision:1,goal:view.goal,criteria:view.criteria,owner:'research',engine:'Codex',indices:[0,1,2]}
    if(!same(JSON.parse(row.payload),fields))throw Error('DOC_EXPIRE_FIELDS')
    const sources=JSON.parse(row.sources)
    // 三份来源的短版本须与界面逐项吻合。印记覆盖完整来源和正文，以防同前缀替换绕过后续回看。
    if(!Array.isArray(sources)||sources.length!==3||new Set(sources.map(s=>s.id)).size!==3||
      sources.some((s,i)=>!s.id||s.name+' · '+s.location!==view.refs[i]||!/^[a-f0-9]{64}$/.test(s.version)||
        s.version.slice(0,10)!==view.versions[i]))throw Error('DOC_EXPIRE_SOURCES')
    return process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(row)).digest('hex')
  }finally{db.close()}
}
