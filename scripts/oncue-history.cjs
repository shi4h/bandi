// node scripts/oncue-history.cjs。隔离的只读预览，关闭窗口后清理本次 Electron 缓存。
if(process.type==='renderer'){
  const {contextBridge,ipcRenderer}=require('electron')
  contextBridge.exposeInMainWorld('oncueHistory',{read:before=>ipcRenderer.invoke('oncue:history',before)})
}else if(process.type==='browser'){
  openWindow()
}else{
  launch()
}

/** 在新临时目录打包仓内脱敏函数，启动独立窗口。预览进程只接收应用路径和临时目录。 */
function launch(){
  const fs=require('node:fs')
  const path=require('node:path')
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'oncue-history-'))
  try{
    require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../desktop/redaction.ts')],platform:'node',
      bundle:true,outfile:path.join(root,'display.cjs')})
    const run=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+root,__filename],{stdio:'inherit'})
    process.exitCode=run.status??1
  }finally{
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3})
  }
}

/** 校验当前个人身份及关联目录。before（可选正整数）是上页最早序号，返回只读脱敏回合和下一页游标。 */
function historyRows(before){
  if(before!==undefined&&(!Number.isSafeInteger(before)||before<1))throw Error('CURSOR')
  const fs=require('node:fs')
  const path=require('node:path')
  const {app}=require('electron')
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
  const {redactGit}=require(path.join(app.getPath('userData'),'display.cjs'))
  const folder=path.join(require('node:os').homedir(),'Library','Application Support','Bandi-Workbench-Fiction-v1')
  // 沿用真实工作台的标记和链接检查。预览拒绝创建目录、补标记、迁移库或恢复队列。
  if(process.platform!=='darwin'||fs.realpathSync.native(folder)!==folder)throw Error('PROFILE')
  for(const name of ['fiction.scope','bandi-p2.sqlite','local-projects-v1.sqlite']){
    for(const suffix of ['','-wal','-shm','-journal']){
      const file=path.join(folder,name+suffix)
      const info=fs.lstatSync(file,{throwIfNoEntry:false})
      if(!info&&suffix)continue
      if(!info?.isFile()||info.nlink!==1)throw Error('PROFILE')
    }
  }
  if(fs.readFileSync(path.join(folder,'fiction.scope'),'utf8')!=='bandi-workbench-fiction-1')throw Error('PROFILE')
  const main=new DatabaseSync(path.join(folder,'bandi-p2.sqlite'),{readOnly:true})
  let local
  try{
    main.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    if(main.prepare('PRAGMA application_id').get().application_id!==0x42445032||main.prepare('PRAGMA user_version').get().user_version!==5)throw Error('VERSION')
    const account=main.prepare(`SELECT s.id AS scope,b.id AS bot FROM scopes s JOIN posts p ON p.scope=s.id
      JOIN bots b ON b.id=p.bot JOIN skills k ON k.id=b.skill WHERE s.kind='personal' AND b.id='research'
      AND p.active=1 AND b.enabled=1`).get()
    if(!account)throw Error('SCOPE')
    const chats=main.prepare('SELECT id,title FROM chats WHERE scope=? AND bot=?').all(account.scope,account.bot)
    local=new DatabaseSync(path.join(folder,'local-projects-v1.sqlite'),{readOnly:true})
    local.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    const active=new Set(local.prepare('SELECT chat FROM folders WHERE scope=? AND path IS NOT NULL').all(account.scope).map(row=>row.chat))
    const visible=new Map(chats.filter(row=>row.title==='主会话'||active.has(row.id)).map(row=>[row.id,row.title.replace(/^本地项目 · /,'')]))
    if(!visible.size)return {rows:[]}
    const placeholders=Array(visible.size).fill('?').join(',')
    const page=local.prepare(`SELECT seq,id,project,body FROM jobs WHERE scope=? AND project IN (${placeholders})
      AND seq<? ORDER BY seq DESC LIMIT 16`).all(account.scope,...visible.keys(),before??Number.MAX_SAFE_INTEGER)
    // 早期工作台只有回合表，缺失任务标题时由原型使用第一轮提问。
    const hasTasks=local.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_tasks'").get()
    const title=hasTasks&&local.prepare('SELECT title FROM agent_tasks WHERE scope=? AND project=? AND id=?')
    /** 将 value（未知类型的展示字段）转为脱敏字符串，避免旧提问、步骤和标题带出常见凭据。 */
    function clean(value){
      if(typeof value!=='string')return ''
      return redactGit(value).replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,'[已隐藏]')
        .replace(/(?:Bearer\s+|sk-|gh[pousr]_)[\w.-]{12,}/gi,'[已隐藏]')
        .replace(/((?:password|passwd|api[_-]?key|secret|token|密码)["']?\s*[:=：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,'$1[已隐藏]')
    }
    const rows=page.slice(0,15).map(row=>{
      const job=JSON.parse(row.body)
      if(job.id!==row.id||job.project!==row.project)throw Error('MISMATCH')
      // 新记录先按宿主偏移切分，再逐条遮盖。索引损坏时只展示整段，不从模型输出推断成员。
      const sections=job.replies
      let replies
      if(Array.isArray(sections)&&sections.length){
        const valid=sections.every((part,i)=>part&&Number.isInteger(part.start)&&Number.isInteger(part.end)&&
          part.start>=(sections[i-1]?.end??0)&&part.end>=part.start&&part.end<=job.output.length)
        replies=valid?sections.map(part=>({author:clean(part.role),model:[clean(part.engine),clean(part.model)].filter(Boolean).join(' · '),
          time:part.created,output:clean(job.output.slice(part.start,part.end))})):[]
      }
      const task=job.taskId&&title?.get(account.scope,row.project,job.taskId)
      return {group:JSON.stringify([row.project,job.taskId,job.taskId?null:row.id]),seq:row.seq,scope:clean(visible.get(row.project)),
        title:clean(task?.title),project:row.project,independent:!job.taskId,replies,
        time:job.created,author:clean(job.role),engine:clean(job.engine),model:clean(job.model),source:job.source,
        question:clean(job.question),output:clean(job.output),error:clean(job.error),state:job.state,
        steps:(job.steps??[]).map(step=>({title:clean(step.title),detail:clean(step.detail),
          kind:step.id?.startsWith('verification:')?'验证记录':step.source==='answer'?'业务答复':
            step.source==='approval'?'操作审批':step.source==='tool'?'工具调用':'操作记录'}))}
    })
    return {rows,older:page.length>15?rows.at(-1).seq:undefined}
  }finally{
    local?.close()
    main.close()
  }
}

/** 将固定页面绑定到只读查询。禁止页面导航、新窗口和外部资源请求，关闭即结束本进程。 */
function openWindow(){
  const {app,BrowserWindow,ipcMain}=require('electron')
  const file=require('node:path').join(__dirname,'../docs/OnCue-工作台交互原型.html')
  const url=require('node:url').pathToFileURL(file)
  url.searchParams.set('records','local')
  app.whenReady().then(()=>{
    const win=new BrowserWindow({title:'OnCue · 工作台原型',width:1400,height:900,minWidth:720,minHeight:550,
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:__filename,partition:'oncue-readonly'}})
    const page=win.webContents
    page.setWindowOpenHandler(()=>({action:'deny'}))
    page.on('will-navigate',event=>event.preventDefault())
    page.session.setPermissionRequestHandler((_page,_request,callback)=>callback(false))
    page.session.webRequest.onBeforeRequest((info,callback)=>{
      const request=new URL(info.url)
      callback({cancel:info.resourceType!=='mainFrame'||request.protocol!=='file:'||request.pathname!==url.pathname})
    })
    ipcMain.handle('oncue:history',(event,before)=>{
      if(event.sender!==page||event.senderFrame!==page.mainFrame)return null
      const current=new URL(page.getURL())
      if(current.protocol!=='file:'||current.pathname!==url.pathname)return null
      try{return historyRows(before)}catch{return null}
    })
    win.loadURL(url.href)
  })
  app.on('window-all-closed',()=>app.quit())
}
