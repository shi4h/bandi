import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {build} from 'esbuild'
import {fixture} from './org-fixture.mjs'
import {button} from './home-check.mjs'

/** 仅在自动实窗包内包裹原处理器。照常执行业务并记录请求类别和字段名，只有演练点名的首个应答会暂缓返回。 */
function traced(handle){
  const trace=globalThis.briefProbe={events:[],delay:false,release:null}
  return async (event,action)=>{
    const reply=await handle(event,action)
    const {op,command,targetId}=action
    const scope=command?.scopeId??command?.proof?.scopeId??targetId
    const card=reply.brief?.card
    // 不记录回执正文、审批标识或定位凭据。旧引用只在主进程内存内用于撤权重验。
    const log={op,kind:command?.kind,scope}
    if(card){
      log.keys=Object.keys(card).sort()
      log.item=Object.keys(card.item??{}).sort()
      if(JSON.stringify(card).includes('样本标记-'))throw Error('简报包含任职标记')
      trace.proof={scopeId:card.scopeId,stamp:card.stamp,viewId:card.viewId}
    }
    trace.events.push(log)
    if(trace.delay&&trace.delay.scope===scope&&trace.delay.kind===(op==='visit'?op:command?.kind)){
      trace.delay=false
      trace.held=command?.proof??action.proof??trace.proof
      await new Promise(resolve=>{trace.release=resolve})
      trace.release=null
    }
    return reply
  }
}

// 修改对象只在 esbuild 的内存中，生产构建、手动预览和仓库源码均使用原 IPC。
const observe={
  name:'brief-observer',
  /** 精确匹配已有组织处理器。找不到原入口即停止测试，避免无观测时误报零请求。 */
  setup(build){
    build.onLoad({filter:/[\\/]desktop[\\/]main\.ts$/},({path})=>{
      const source=readFileSync(path,'utf8')
      const target="ipcMain.handle('organization',organization)"
      assert.equal(source.split(target).length,2)
      return {loader:'ts',contents:source.replace(target,"ipcMain.handle('organization',("+traced.toString()+")(organization))")}
    })
  }
}

/** 每个操作限定本轮新建、未链接、标识与版本匹配的演练库。仅造样、停用空项目现任及对照换任需要写权限。 */
export async function evidence({app,folder,profile},mode='read'){
  return app.evaluate(({app},{profile,folder,mode})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('演练包目录不符')
    const {join}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    const file=join(profile,'bandi-p2.sqlite'),stat=lstatSync(file)
    if(!stat.isFile()||stat.nlink!==1||![profile,folder].every(dir=>lstatSync(dir).isDirectory()))
      throw Error('仅允许本次独立演练目录')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const db=new (load('node:sqlite').DatabaseSync)(file,{readOnly:!['seed','vacant','replace'].includes(mode)})
    try{
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445032||
        db.prepare('PRAGMA user_version').get().user_version!==5)throw Error('不是本轮版本 5 空白包')
      if(mode==='seed')return load('./briefSample.cjs').seedBrief(db)
      if(mode==='replace'){
        // 原提议仍在，继任未参与该草案。当前项目独立授权的另一决定仍须可见。
        const {scopeOf,appoint}=load('./orgRecords.cjs')
        const {changeLead}=load('./lead.cjs')
        db.exec('BEGIN IMMEDIATE')
        const id=db.prepare("SELECT id FROM org_scopes WHERE kind='project' AND name='丙独立项目'").get().id
        const scope=scopeOf(db,id)
        const postId=appoint(db,scope,{botName:'小岚',skills:['项目跟进'],engine:'Codex'})
        changeLead(db,id,{postId,leadRevision:scope.leadRevision})
        db.prepare('UPDATE org_scopes SET revision=revision+1 WHERE id=?').run(id)
        db.exec('COMMIT')
        return
      }
      if(mode==='vacant'){
        // 独立连接仅停用本例空项目的任职。无信号时必须在窗口恢复焦点、确认或定位前查出过期。
        const {scopeOf,revokePost}=load('./orgRecords.cjs')
        db.exec('BEGIN IMMEDIATE')
        const id=db.prepare("SELECT id FROM org_scopes WHERE kind='project' AND name='乙空项目'").get().id
        const scope=scopeOf(db,id)
        if(!scope.leadId||db.prepare('SELECT 1 FROM org_work WHERE scope=?').get(id))throw Error('空项目不符')
        revokePost(db,scope,scope.leadId)
        db.prepare('UPDATE org_scopes SET revision=revision+1 WHERE id=?').run(id)
        db.exec('COMMIT')
        return
      }
      // 保持只读短快照，对比原队列和分工事实。摘要仅用于本机比对，最终档案不含标识或正文。
      db.exec('BEGIN')
      const rows=table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()
      const tables=['queue_items','queue_attempts','queue_calls','queue_events','lead_tasks','lead_task_steps',
        'org_work','org_work_edges','plan_versions','plan_events','org_rules','attempts','task_runs']
      const immutable=JSON.stringify(tables.map(rows))
      const marks=rows('task_marks')
      return {immutable,队列尝试:rows('queue_attempts').length,原任务版本:rows('lead_tasks').length,
        个人回合:rows('attempts').length,原步骤申请:rows('org_work').filter(w=>!!w.approvalId).length,
        影响记录:marks.filter(m=>m.field==='impact').length,期限记录:marks.filter(m=>m.field==='due').length}
    }finally{db.close()}
  },{profile,folder,mode})
}

/** 生成全新实窗并等待工作空间初始化。注入虚构资料后重载页面，既有模拟回合不会被当成服务重启。 */
export async function startBrief(width,preview){
  const context=await fixture({queue:true,plugins:preview?[]:[observe]})
  const {folder,app,profile}=context
  try{
    // 两个入口位于不同源码目录，默认会保留 tests 与 desktop 子目录。显式平铺便于从独立包核验加载。
    await build({entryPoints:['tests/briefSample.ts','desktop/orgRecords.ts','desktop/lead.ts'],outdir:folder,entryNames:'[name]',
      outExtension:{'.js':'.cjs'},bundle:true,platform:'node',target:'node24'})
    const page=await app.firstWindow(),errors=[]
    page.setDefaultTimeout(8000)
    page.on('pageerror',error=>errors.push(error.name))
    if(!preview)app.on('window',()=>errors.push('意外另开窗口'))
    // 即使用户体验时误点目录选择，独立演练包也只能取消，不能引入真实文件。
    await app.evaluate(({app,dialog,BrowserWindow},{folder,profile,width})=>{
      if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('窗口身份不符')
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{folder,profile,width})
    await button(page,'去总览选择项目和字段').waitFor()
    const ids=await evidence(context,'seed')
    await page.reload()
    await button(page,'去总览选择项目和字段').waitFor()
    await button(page,'养老服务平台').waitFor()
    return {...context,page,errors,ids,width}
  }catch(error){
    // 播种后启动断言失败也可能留下待办。直接关闭会卡在退出核对，沿用本轮包归属检查并释放等待中的观察点。
    await finishBrief(context)
    throw error
  }
}

/** 只关闭本轮已核对的实窗。演练中未接入外部客户端，自动检查出错也不能用其他窗口完成本例。 */
export async function finishBrief({app,profile,folder}){
  if(!app.windows().length)return
  await app.evaluate(({app,dialog},{folder,profile})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('退出目录不符')
    // 只确认已核对归属的演练包退出，不代替用户同意其他业务动作。
    dialog.showMessageBoxSync=(_owner,options)=>options.title==='关闭工作空间'?1:0
    globalThis.briefProbe?.release?.()
  },{profile,folder})
  await app.close()
}
