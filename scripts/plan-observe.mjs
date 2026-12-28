/** 仅核对本次 Electron 隔离窗口。默认只读，唯一写入是商城首版登录步骤的虚构待批编号。 */
export async function observePlan({app,profile,folder},mode='read'){
  if(!['read','approval'].includes(mode)) throw Error('不支持此观察模式')
  return app.evaluate(({app},{profile,folder,mode})=>{
    const {dirname,basename,join}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    const root=dirname(profile)
    // 必须是本次试验包、空白用户目录生成的同一测试库，防止误接普通应用或复用另一轮的旧库。
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder||folder!==join(root,'app')||
       profile!==join(root,'profile')||!/^bandi-org-[A-Za-z0-9]+$/.test(basename(root)))
      throw Error('隔离窗口不匹配')
    const file=join(profile,'bandi-p2.sqlite')
    // 不允许沿链接访问，也不允许在测试服务尚未建库时由观察者创建同名文件。
    if(!lstatSync(root).isDirectory()||!lstatSync(profile).isDirectory()||!lstatSync(file).isFile())
      throw Error('测试目录或数据库无效')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const {DatabaseSync}=load('node:sqlite')
    const {readPlanHistory}=load('./planWork.cjs')
    const {listWork}=load('./orgWork.cjs')
    /** 只允许本轮全新版本 5 组织测试库，旧库和个人库不得作为此处的证据来源。 */
    function check(db){
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445032||
          db.prepare('PRAGMA user_version').get().user_version!==5) throw Error('当前不是分工测试库')
    }
    /** 虚构申请不产生许可。只按范围、首版、首个逻辑步骤和实际工作编号核对，重放不重复登记。 */
    function approval(db){
      const rows=db.prepare(`SELECT v.* FROM plan_versions v JOIN org_scopes s ON s.id=v.scope
        WHERE s.kind='project' AND s.name='A 商城' ORDER BY v.rowid`).all()
      if(rows.length!==1||rows[0].version!==1) throw Error('找不到唯一商城首版')
      const {review,scope,mapping,workGroup}=rows[0]
      const first=JSON.parse(review).snapshot.form.steps[0]
      // 不给其他任务或登录以外的步骤增加样本，更不能覆盖已有决定或为暂停工作复活许可。
      if(!first.title.includes('登录')) throw Error('首项不是登录开发')
      const id=new Map(JSON.parse(mapping)).get(first.key)
      const result=db.prepare(`UPDATE org_work SET approvalId='模拟登录待批' WHERE scope=? AND plan=? AND id=?
        AND title=? AND state='waiting' AND active=1 AND approvalId IS NULL`).run(scope,workGroup,id,first.title)
      if(result.changes!==1) throw Error('登录申请样本未登记')
    }
    /** 步骤只记录当时执行者和实际选择，默认配置以后发生变化也不改写原版结论。 */
    function versionRow(item,scope,task){
      const {version,confirmedAt,review:{snapshot}}=item
      const {proposer,delivery,form,posts}=snapshot
      const steps=form.steps.map(step=>{
        const post=posts.find(person=>person.id===step.postId)
        return {executor:post.name,engine:step.override||post.engine,override:!!step.override}
      })
      return {scope,task,version,proposer,delivery,steps,confirmedAt}
    }
    /** 报告中的任务序号按首次确认排序，仅供本轮跨窗口对照，不导出任务、线程、操作或请求标识。 */
    function snapshot(db){
      const scopes=db.prepare('SELECT id,name FROM org_scopes ORDER BY rowid').all()
      const drafts=db.prepare(`SELECT s.name AS scope,d.status,d.part,d.entry,d.baseVersion,d.recorded
        FROM plan_drafts d JOIN org_scopes s ON d.scope=s.id ORDER BY d.rowid`).all()
      const tasks=db.prepare('SELECT scope,taskId FROM plan_versions WHERE version=1 ORDER BY rowid').all()
      const versions=[],steps=[],events=[]
      // 当前工作按服务真实状态投影，另行核实是否曾有待批申请，缺失不能算已失效。
      const pending=db.prepare('SELECT approvalId IS NOT NULL AS present,state FROM org_work WHERE scope=? AND id=? AND active=1')
      const latest=db.prepare('SELECT mapping FROM plan_versions WHERE scope=? AND taskId=? ORDER BY version DESC LIMIT 1')
      for(const {id,name:scope} of scopes){
        const work=new Map(listWork(db,id).map(row=>[row.id,row]))
        for(const [index,item] of tasks.entries()){
          if(item.scope!==id) continue
          // 复用服务的事件翻译。原文、草稿、操作和审批内容不进入证据对象。
          const task=index+1,history=readPlanHistory(db,id,item.taskId)
          versions.push(...history.versions.map(row=>versionRow(row,scope,task)))
          events.push(...history.events.map(({version,label,at})=>({scope,task,version,label,at})))
          const {mapping}=latest.get(id,item.taskId)
          for(const [,step] of JSON.parse(mapping)){
            const {title,status,approvalExpired}=work.get(step)
            const {state,present}=pending.get(id,step)
            steps.push({scope,task,title,state,status,approval:!!present,approvalExpired})
          }
        }
      }
      // 问答、任务及虚构执行端都没有启动时才可报告零次尝试；另列应用记账的问答调用数。
      const {attempts,calls}=db.prepare(`SELECT count(*)+(SELECT count(*) FROM task_runs)+
        (SELECT count(*) FROM plan_sample_attempts) AS attempts,coalesce(sum(calls),0) AS calls FROM attempts`).get()
      return {scopes:scopes.map(row=>row.name),drafts:drafts.map(row=>({...row,recorded:!!row.recorded})),
        versions,steps,events,attempts,calls}
    }
    const db=new DatabaseSync(file,{readOnly:mode==='read'})
    try{
      check(db)
      db.exec('BEGIN')
      if(mode==='approval') approval(db)
      const result=snapshot(db)
      // 报告只应含脱敏的虚构名称和步骤。若意外出现文件路径或 UUID，停止保存且不提交样本。
      if(/[a-z]:[\\/]|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i.test(JSON.stringify(result)))
        throw Error('证据包含内部标识或路径')
      db.exec('COMMIT')
      return result
    }finally{db.close()}
  },{profile,folder,mode})
}
