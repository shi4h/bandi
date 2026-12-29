import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {calls,prior,snapshot} from './auth-proof.mjs'
import {attach,locate,panel,read,shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button,reference,rows,sameLocation} from './home-check.mjs'
import {verifyTarget} from './project-window.mjs'
import {cancel} from './recovery-exit.mjs'
import {verifyVisit} from './w20-brief-live.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {pendingShots} from './w20-pending-exit-proof.mjs'
import {checkPrompt,endedWhilePending,pendingLedger,pendingObserver} from './w20-pending-exit-state.mjs'
import {expected,identity} from './w20-project-originals.mjs'
import {guard} from './w20-return-check.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {verifiedFolder} from './win-accept-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const images=pendingShots['w20-pending-exit'].split(' ').map(name=>name+'.png')

/** 首启先核验双仓，再固定登记、库、目录、样本与输出本体。重开不能把同名空库或另一次工作区当成恢复。 */
export function preserve(ui,output){
  const {paths,root,sample,database,profile,build,folder}=ui
  const base=realpathSync.native(tmpdir())
  const folders=[base,join(base,'.w20-created'),output,root,profile,sample,join(sample,'前端'),join(sample,'服务')]
  const ids=()=>[...folders.map(path=>identity(path)),identity(join(base,'workspace-w20.json'),true),identity(database,true)]
  const originals=ids(),template=identity(paths.template,true),agreement=identity(paths.agreement,true)
  // 重开没有项目投递通道。路径只从首窗已确认的原件取得，不能根据页面文字拼接候选。
  return current=>{
    assert.ok(current.root===root&&current.profile===profile&&current.database===database&&current.sample===sample)
    assert.ok(current.build===build&&current.folder===folder&&verifiedFolder(current.app,root)===folder)
    assert.ok(equal(ids(),originals)&&!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
    expected(paths.template,prior,template)
    expected(paths.agreement,'姓名,房间,电话\n',agreement)
    assert.deepEqual(calls(current),{写入:0,命令启动:0,命令正常退出:0})
  }
}

/** 首次只在普通工作区核对虚构双仓。提议到达并不表示审批已完成，任何额外题目、补样或复核均不允许。 */
async function offer(work,control){
  const {ui,ui:{page,project},check}=work
  const observer=pendingObserver(control,ui.build)
  // 先留好原管道的关闭状态。只有明确退出后才可观察到等待决定被打断，任何较早掉线本批均失败。
  work.waiting=true
  work.terminal=project.run(observer,ui.build).then(()=>false,error=>work.exiting===true&&endedWhilePending(error))
    .finally(()=>{work.waiting=false})
  check()
  await chooseProject(page)
  await button(page,'核对虚构项目').click()
  const dialog=page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  const text=await dialog.innerText()
  assert.ok(!text.includes('本机另验原列序')&&text.includes('本工作区保留本轮记录'))
  for(const word of ['小林 · Codex · 本机已选第三方中转','原表头　姓名、电话、房间','约定顺序　姓名、房间、电话',
    '不发送目录、备注和历史','原生只读，写入和测试另行决定','HTTP 明文'])assert.ok(text.includes(word))
  check()
  await button(dialog,'仅发送本题').click()
  const id=await Promise.race([project.offered,work.terminal.then(()=>{throw Error('NO_OFFER')})])
  work.origin=observer.offered(id)
  await dialog.waitFor({state:'hidden'})
  const {key,ref}=await locate(ui)
  work.key=key
  work.ref=ref
}

/** 逐次读取原服务真实计数、原申请与账本。原件摘要只留在内存，重开没有原管道，不能借用首窗的投递资格。 */
export async function inspect(work,cold=false){
  const {ui,ui:{app,profile,database},origin,key,check}=work
  check()
  if(!cold){
    const summary=await snapshot(ui,prior,0,0,true)
    assert.ok(equal(summary.动作.map(row=>[row.类型,row.状态]),[['写入','待授权']]))
    assert.deepEqual([summary.允许,summary.拒绝,summary.已领取,summary.回执],[0,0,0,0])
  }
  const mark=await app.evaluate(pendingLedger,{profile,database,key,attempt:origin.attempt,approvalId:work.original.approvalId,cold})
  if(work.mark)assert.ok(mark===work.mark)
  else work.mark=mark
  check()
}

/** 只截原审批框，遮住未提交的本地输入、目录、原件摘要和任务短号。已失效时仅允许返回按钮。 */
async function capture({ui,output,check},index){
  const name=images[index],path=join(output,name)
  const style='dialog[open]::backdrop{background:#e7e7e8!important} '+
    'textarea,input[type=text],span[title],.actionHeader,.actionLocation,.actionEvidence h4 small,.actionVersions summary'+
    '{visibility:hidden!important}'
  check()
  await shot(ui,output,name.slice(0,-9),ui.page,async options=>{
    assert.ok(options.path===path)
    const {path:unused,...params}=options
    const data=await ui.page.screenshot({...params,style})
    check()
    writeFileSync(path,data,{flag:'wx'})
    checkImage(path,1280)
  })
  assert.ok(equal(ui.files,[name]))
}

/** 从已核实的侧栏原项目进入，核实任务、分工版和步骤。替换选择后旧印记必须撤下，申请本身仍可按原号回看。 */
async function select(work){
  const {ui:{page},key}=work
  const project=button(page.locator('nav.side'),'导出服务')
  assert.ok(await project.getAttribute('data-scope-id')===key.scopeId)
  await project.click()
  const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await lead.getByRole('heading',{name:'小林 · 导出服务',exact:true}).waitFor()
  const step=page.locator('main [data-task-id="'+key.taskId+'"] .taskSteps [data-work-id="'+key.stepId+'"]')
  await button(step,'查看操作').waitFor()
  assert.ok(await step.getAttribute('data-inbox-scope')===key.scopeId&&await step.getAttribute('data-inbox-revision')==='1')
  return {lead,step}
}

/** 首次关闭只离开面板。切回项目后新写一份虚构未保存稿，核实取消退出仍可看到原稿和原申请。 */
async function pending(work){
  const {ui,ui:{page},key}=work
  const p=panel(page)
  await p.open()
  await verifyTarget(ui,p,false)
  work.original=await read(page,key)
  await inspect(work)
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  assert.ok(equal(work.original,await read(page,key)))
  await inspect(work)
  // 手动重选原项目只改变页印记。稿件在真实提议收到后生成，未送模型、未保存、也不触发任职问答。
  const {lead,step}=await select(work)
  const field=lead.getByLabel('消息草稿',{exact:true})
  assert.equal(await field.inputValue(),'')
  const marker=randomBytes(12).toString('hex'),draft='虚构未保存项目稿 '+marker
  await field.fill(draft)
  await lead.getByText('尚未保存',{exact:true}).waitFor()
  const before=await read(page,key)
  verifyVisit(work.original,before)
  const prompt=await cancel(ui)
  checkPrompt(prompt,marker)
  assert.ok(await field.inputValue()===draft&&equal(before,await read(page,key)))
  await button(step,'查看操作').click()
  await p.state('write','pending')
  await verifyTarget(ui,p,false)
  await inspect(work)
  await capture(work,0)
  // 退出前最后核实仍无任何决定。按当前印记复读，没有尝试提交审批或将拒绝按钮当退出入口。
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  assert.ok(await field.inputValue()===draft&&equal(before,await read(page,key)))
  await inspect(work)
  work.previous=before
  return prompt
}

/** 本轮第二次主窗关闭只对同一份影响清单选择“仍然退出”。清单变化时必须取消，不把默认系统关闭当作明确退出。 */
async function leave(work,prompt){
  const {ui:{app,profile,child},watch}=work
  work.check()
  assert.equal(watch.check(),0)
  work.exiting=true
  const closed=app.waitForEvent('close',{timeout:16000})
  closed.catch(()=>{})
  const approved=await app.evaluate(async({app,dialog,BrowserWindow},{profile,prompt})=>{
    const windows=BrowserWindow.getAllWindows(),owner=windows[0]
    if(app.getPath('userData')!==profile||windows.length!==1||owner.isDestroyed())throw Error('WRONG_WINDOW')
    // 单次选择只匹配原工作区关闭提示，其他对话框一律取消。成功由控制器另核原进程退出码和未决工作。
    return new Promise(resolve=>{
      const timer=setTimeout(()=>resolve(false),11000)
      let seen=false
      dialog.showMessageBoxSync=(win,options)=>{
        const ok=!seen&&win===owner&&options.title==='关闭工作空间'&&
          options.message===prompt.message&&options.detail===prompt.detail&&options.defaultId===0&&options.cancelId===0&&
          JSON.stringify(options.buttons)===JSON.stringify(['取消','仍然退出'])
        seen=true
        clearTimeout(timer)
        resolve(ok)
        return Number(ok)
      }
      owner.close()
    })
  },{profile,prompt})
  assert.ok(approved)
  await closed
  confirmTrialExit(child)
  // 不主动销毁管道制造失联。原申请确实待决直到本次明确关闭，随后由本机服务结束，不能交回任何已结算回执。
  assert.ok(await work.terminal)
}

/** 首窗只允许一份真实提议、一次取消与一次明确退出。在本批原进程完全结束前不签发下一份窗口许可。 */
async function first(work,control,runtime){
  const raw=await work.launch({mode:'desk',runtime,deskProject:true})
  const watch=watchMainWindow(raw)
  try{
    const ui=await attach(raw,1280),check=await guard(ui,work.output,watch)
    ui.page.setDefaultTimeout(12000)
    work.preserve=preserve(ui,work.output)
    work.paths=ui.paths
    // 任何中途断开、额外窗口或问答计量都取消本组资格。首窗关闭后不再调用已失效的窗口守卫。
    Object.assign(work,{ui,watch,check:()=>{
      check()
      work.preserve(ui)
      assert.ok(work.waiting&&!raw.errors.length)
    }})
    await offer(work,control)
    const prompt=await pending(work)
    await leave(work,prompt)
  }finally{
    watch.end()
    raw.project?.close()
    if(raw.child.exitCode===null)await finishFiles(raw)
  }
}

/** 原工作区第二次启动没有运行时和提议端。查旧总览入口只读失效，实际未决项仅能指向原队列，不能作出决定。 */
async function history(work){
  const {ui,ui:{page},ref,key}=work
  await page.getByText('无可用提议通道',{exact:true}).waitFor()
  assert.equal(await button(page,'核对虚构项目').count(),0)
  await button(page.getByRole('toolbar',{name:'快捷导轨',exact:true}),'快捷进入总览').click()
  await sameLocation(page,ref,'expired')
  const line=await rows(page,1)
  const {item,target}=await sameLocation(page,await reference(line),'live')
  assert.ok(item.kind==='unknown'&&item.scopeId===key.scopeId&&item.version===key.version)
  assert.ok(target.page==='queue'&&target.taskId===key.taskId)
  // 仅查原申请的只读历史。禁止提交旧决定，即使是为验证拒绝，也不向任何业务入口提供批准参数。
  const {step}=await select(work)
  await button(step,'查看操作').click()
  const p=panel(page)
  await p.state('write','expired')
  await p.evidence.getByText('服务已重开，请重新核对操作。',{exact:true}).waitFor()
  assert.deepEqual(await p.dialog.locator('footer button').allTextContents(),['返回任务'])
  const current=await read(page,key)
  verifyVisit(work.original,current)
  verifyVisit(work.previous,current)
  await verifyTarget({...ui,paths:work.paths},p,false)
  await inspect(work,true)
  await capture(work,1)
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  await inspect(work,true)
}

/** 只经普通工作区重建控制器。身份、原件、已用次数和审批均要与首窗完全对应，不能重连原控制管道。 */
async function cold(work){
  const raw=await work.launch({mode:'desk',runtime:'{}'})
  const watch=watchMainWindow(raw)
  try{
    assert.ok(!raw.project&&!raw.projectDelivery)
    const ui=await attach(raw,1280)
    ui.page.setDefaultTimeout(12000)
    Object.assign(work,{ui,check:()=>{
      work.preserve(ui)
      assert.ok(watch.check()===0&&!ui.errors.length&&!raw.errors.length)
    }})
    await inspect(work,true)
    await history(work)
  }finally{
    watch.end()
    await finishFiles(raw)
    confirmTrialExit(raw.child)
  }
}

/** 实装唯一入口。先验全新隔离目录与运行时，再按原工作区顺序启动两次；未观察到独立指定的事实则中止，绝不重试。 */
export async function pendingExit({launch,control,stage}){
  const root=tmpdir(),runtime=process.env.BANDI_CODEX_RUNTIME
  assert.ok(stage==='installed'&&stage===process.env.BANDI_WIN_ACCEPTANCE&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(typeof control?.read==='function'&&typeof control.write==='function'&&runtime&&runtime!=='{}'&&!offlineRuntime(runtime))
  // 只准原单题控制器签发的完整运行时。保留通道所在批次的限制，缺任一字段即中止，不用本机默认程序回退。
  let spec
  try{spec=JSON.parse(runtime)}catch{throw Error('实装运行时无效')}
  const keys=['binary','cli','home','node','python','repo','scratch']
  assert.ok(spec&&equal(Object.keys(spec).sort(),keys)&&keys.every(key=>
    typeof spec[key]==='string'&&/^[a-z]:\\[^:*?"<>|]+/i.test(spec[key])))
  assert.ok(/\\bandi-questions-[a-z0-9_]{8}$/i.test(spec.scratch))
  // 全新工作区中只有首窗可提一次开发请求，第二次没有运行时，专用于本机核对。
  assert.ok(realpathSync.native(root)===root&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root)))
  for(const file of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(root,file),{throwIfNoEntry:false}))
  const output=join(root,'shots'),work={launch,output}
  mkdirSync(output)
  await first(work,control,runtime)
  await cold(work)
  assert.ok(equal(readdirSync(output).sort(),[...images].sort()))
  const pending={场景:'T12',原申请:1,关闭面板后待批:1,取消退出:1,未保存提示:1,取消后原稿保留:true,明确退出:1,
    同库冷启:1,重开失效:1,自然过期:false,旧入口:'已失效',原印记更换:true,旧决定提交:0,开发结算:'未收到',
    未决尝试:1,保留占用:1,批准:0,拒绝:0,写入:0,命令:0,复核:0,重开新增投递:0}
  const result={frames:work.origin.frames,bytes:work.origin.bytes,pending,images,extra:0}
  safeJson(result)
  return result
}
