import {randomBytes,randomInt} from 'node:crypto'
import {mkdirSync,readdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {addProject,button,stamp} from './native-project-check.mjs'

const name='虚构展台核算'
const modes=new Map([['--stop','Codex'],['--stop-agy','Antigravity']])

/** 条件 ok 不满足时仅传递脚本短码 code。禁止把客户端原文、任务标识、界面快照或系统错误写入凭据。 */
function check(ok,code) {
  if(!ok)throw Error('STOP_'+code)
}

/** 给明确指定的 engine 在本次 root 内独占一个空项目。只读题干本身即可作答，不给项目附带任何文件或脚本。 */
function sample(root,engine) {
  check(process.platform==='win32'&&dirname(root)===realpathSync.native(tmpdir())&&
    /^native-check-[A-Za-z0-9]{6}$/.test(basename(root)),'ROOT')
  const base=stamp(root),folder=join(root,name)
  mkdirSync(folder)
  const identity=stamp(folder,false,true)
  // 题号让首段可对应本次请求；不要求故意慢答、大段输出或反复计算来制造停止窗口。
  const code='DESK'+randomBytes(4).toString('hex').toUpperCase()
  const question=engine+' 分析。仅阅读本条虚构题面，不用任何工具，不读目录，不写文件，不运行命令，不联网。'+
    '第一行只写题号 '+code+'。某展台早上有 '+randomInt(41,81)+' 盏灯，午间取走 9 盏，又补入 6 盏。'+
    '请用四个短句分别说明初始数量、取走后的数量、补货后的数量以及怎样用逆算核实结果，全文不超过一百二十字。'
  /** 原目录被重建、移走或出现任何文件都必须中止，冷启仅复核同一根，不另建替代项目。 */
  function verify() {
    check(stamp(root)===base&&stamp(folder,false,true)===identity&&!readdirSync(folder).length,'CHANGED')
  }
  return {name,folder,verify,question,code,role:'需求分析 · '+engine}
}

/** 检查 ui 仍指向主控的唯一新窗与新 profile。只读取选中引擎和可用性，不能依赖当前页面上的历史回答。 */
async function workspace({app,page},root,engine) {
  check(app.windows().length===1&&app.windows()[0]===page,'WINDOW')
  check(await app.evaluate(({app},dir)=>app.getPath('userData')===dir&&app.getPath('sessionData')===dir,join(root,'profile')),'PROFILE')
  check(await page.evaluate(async engine=>{
    const api=window.bandi,info=await api.tools('list')
    return !api.nativeWindowControls&&!api.codex&&!api.projectRun&&info.choice===engine&&!!info.versions[engine]
  },engine),'CLIENT')
  await page.locator('.agentDesk .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
}

/** 经唯一目录与原生设置页确定本次只读。主会话按保存的项目策略派发，不能只依赖输入框的角色文案。 */
async function prepare(ui,example,engine) {
  const {page}=ui
  check(!await page.locator('.localProject,.agentJob,.taskList .jobLink').count(),'FRESH')
  const field=page.getByRole('textbox',{name:'草稿',exact:true})
  await field.fill('')
  await addProject(ui,example)
  await button(page,'项目设置').click()
  const policy=page.getByRole('dialog',{name:'项目设置',exact:true})
  const permission=policy.getByRole('combobox',{name:'默认权限'})
  await permission.selectOption('read')
  // 额外阶段和自定义上下文都不能随本题外发。任一项不符即保留样本退出。
  check(await permission.inputValue()==='read'&&await policy.locator('select').count()===1,'POLICY')
  check(await policy.getByRole('checkbox').count()===2&&!await policy.getByRole('checkbox',{checked:true}).count(),'EXTRA')
  check(await policy.locator('textarea').evaluateAll(nodes=>nodes.length===2&&nodes.every(node=>!node.value)),'CONTEXT')
  await button(policy,'保存项目设置').click()
  await policy.waitFor({state:'detached'})
  await button(page,'主会话').click()
  await page.locator('.agentDesk .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  // 项目选择与引擎选择都必须在发送前可核实，不能把总管的回答算成该项目的分析回报。
  const menu=page.locator('details.agentTools')
  await menu.locator('summary').click()
  const target=menu.getByRole('combobox',{name:'执行项目'})
  await target.selectOption({label:name})
  check(!!await target.inputValue()&&await target.locator('option:checked').textContent()===name,'TARGET')
  check(!await menu.getByRole('combobox',{name:'参考项目'}).inputValue(),'REFERENCE')
  await menu.locator('summary').click()
  await field.fill(example.question)
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  await page.getByText('任务分工 '+example.role,{exact:true}).waitFor()
  await page.getByText(engine+' · 只读 · 调用客户端可能计费',{exact:true}).waitFor()
}

/** 发送前为 page 安装只读观察器。仅在同一任务实际执行中、答复可见时取首段；停止计数来自可信点击，不改拦截或返回值。 */
async function observe(page,{question,name,role}) {
  return page.evaluateHandle(({question,name,role})=>{
    let id='',first=''
    const facts={发送点击:0,停止点击:0,在途片段:false,停止时可见:false,工具或变更:false,审批:false,先结束:false}
    // 状态仅在首窗中记录，不将任务号和流式正文带入报告。角色头、项目名、原题及卡片身份必须吻合。
    function inspect() {
      const jobs=document.querySelectorAll('.agentJob'),row=jobs[0]
      if(!row)return document.querySelector('.agentDesk [role="alert"]')?'error':''
      if(!id)id=row.id
      if(!id||jobs.length!==1||row.id!==id||row.querySelector('.user')?.textContent!==question||
        row.querySelector('.agentMeta > span')?.textContent!==name||row.querySelector('.assignment'))return 'owner'
      // 终态可能先于自动化点击出现。即使正文完整且可供重新编辑，也不能算成“实答中停止”。
      const running=row.querySelector('.agentMeta .pill.running')
      if(row.querySelector('.jobSteps'))facts.工具或变更=true
      if(row.querySelector('.permissionBox')||running?.textContent==='待确认')facts.审批=true
      if(!running) {
        if(!facts.停止点击)facts.先结束=true
        return 'ended'
      }
      if(facts.工具或变更||facts.审批)return 'operation'
      const phase=row.querySelector('.agentMeta > span:nth-of-type(2)')?.textContent
      if(phase!==role&&!phase?.startsWith(role+' / '))return ''
      // UI 的用户原话、题号、等待提示和“回合结束”兜底都不能单独证明已收到客户端答复。
      const body=row.querySelector('.markdown'),bounds=body?.getBoundingClientRect()
      const text=body?.innerText.trim()
      if(!text||text==='回合结束，请查看工具结果。'||!bounds?.height||bounds.bottom<=0||bounds.top>=innerHeight)return ''
      if(!first)first=text
      facts.在途片段=true
      return 'fragment'
    }
    /** 在 React 处理点击前复查原卡。只观察主窗发送和原卡停止，不自动调用服务，也不阻止控件本身的操作。 */
    function clicked(event) {
      if(!event.isTrusted)return
      const node=event.target.closest('button')
      if(node?.matches('.composeFooter .send'))facts.发送点击++
      if(node?.closest('.agentMeta')&&node.textContent.trim()==='停止') {
        facts.停止时可见=inspect()==='fragment'
        facts.停止点击++
      }
    }
    document.addEventListener('click',clicked,true)
    // 记录两个页面刷新之间可能短暂出现的工具或审批。点击由外层通过真实可见按钮完成。
    const observer=new MutationObserver(()=>{if(facts.发送点击)inspect()})
    observer.observe(document.querySelector('.agentDesk'),{childList:true,subtree:true,attributes:true,characterData:true})
    return {inspect,finish(){
      observer.disconnect()
      document.removeEventListener('click',clicked,true)
      return {facts,id,first}
    }}
  },{question,name,role})
}

/** 通过页面只读观察器 probe 等待可见片段或越界步骤，仅点一次原卡停止，返回当次界面终态。异常和超时均不能重投。 */
async function interrupt(page,probe) {
  const row=page.locator('.agentJob')
  const first=await page.waitForFunction(probe=>probe.inspect(),probe,{timeout:120000})
  const cause=await first.jsonValue()
  await first.dispose()
  check(cause!=='owner'&&cause!=='error','START')
  if(cause==='fragment'||cause==='operation') {
    // 只定位原卡自己的停止，不点输入框旁的同名按钮，不在摘要页补点。竞态下由实际点击和终态判定。
    const stop=button(row.locator('.agentMeta'),'停止')
    try {await stop.click({timeout:1800})}
    catch {check(!await row.locator('.pill.running').count(),'CLICK')}
  }
  await row.locator('.agentMeta .pill:not(.running)').waitFor({timeout:20000})
  return row.locator('.agentMeta .pill').evaluate(node=>
    ['stopped','ended','failed','interrupted','attention'].find(value=>node.classList.contains(value))??'未知')
}

/** 核实 page 的单一原任务、原点名及停止记录。返回只保留在进程内的回报与用量文本，供冷启逐字对照。 */
async function stopped(page,example,id) {
  const row=page.locator('.agentJob'),task=page.locator('.taskList .jobLink')
  await row.locator('.agentMeta .pill.stopped').waitFor()
  await task.getByText('已停止',{exact:true}).waitFor({state:'attached'})
  check(await row.count()===1&&await row.getAttribute('id')===id&&await row.locator('.user').textContent()===example.question,'TASK')
  check(await task.count()===1&&await task.getByText(name+' · 1 轮',{exact:true}).count()===1&&
    await task.getByText(example.role,{exact:true}).count()===1,'ROUND')
  check(!await page.locator('.permissionBox,.assignment,.jobSteps,.agentJob .pill.running').count(),'OPERATIONS')
  check(!await button(page,'停止').count()&&await button(row,'重新编辑').isEnabled(),'RETRY')
  // 只读取固定的协议归类，不能把按钮已按、进程退出或费用变化推断成远端取消。
  const status=row.locator('[data-stop][data-query]')
  const query=await status.getAttribute('data-query'),end=await status.getAttribute('data-stop')
  check(['active','unknown','unavailable'].includes(query)&&['interrupted','cancelled','completed','unknown'].includes(end),'RECEIPT')
  return {body:(await row.locator('.markdown').innerText()).trim(),foot:await row.locator('.jobFoot small').innerText(),query,end}
}

/** 在 ui 上仅发送一次，finally 无条件释放观察器并保存已观察的数字和布尔量。首段及编号仅在内存复核。 */
async function once(ui,example,state) {
  const {page,app,report}=ui
  check(app.windows().length===1&&await page.locator('.agentAside .projectPath').getAttribute('title')===example.folder,'ROOT_VIEW')
  check(!await page.locator('.agentJob,.taskList .jobLink,.permissionBox').count()&&await button(page,'发送').isEnabled(),'PREVIEW')
  example.verify()
  const probe=await observe(page,example)
  let kept
  try {
    report.次数=1
    await button(page,'发送').click()
    state.终态=await interrupt(page,probe)
  } finally {
    kept=await probe.evaluate(log=>log.finish())
    await probe.dispose()
    Object.assign(state,kept.facts)
  }
  check(!state.工具或变更&&!state.审批,'OPERATION')
  check(!state.先结束&&state.终态!=='ended','EARLY')
  check(state.终态==='stopped','OUTCOME')
  check(state.发送点击===1&&state.停止点击===1&&state.在途片段&&state.停止时可见,'UNOBSERVED')
  const value=await stopped(page,example,kept.id)
  check(!!kept.first&&value.body.startsWith(kept.first),'FRAGMENT')
  state.首段保留=true
  state.在途查询=value.query
  state.客户端回执=value.end
  state.确认取消=value.end===(state.客户端==='Codex'?'interrupted':'cancelled')
  state.题号已出现=value.body.includes(example.code)
  // 按界面区分完整、仅部分实报及未知，不用首段长度估计费用或供应商调用次数。
  const usage=value.foot.match(/(客户端报告用量|仅累计已报告用量) · ([\d,]+) tokens$/)
  if(usage) {
    const total=Number(usage[2].replaceAll(',',''))
    check(Number.isSafeInteger(total)&&total>=0,'USAGE')
    if(usage[1]==='客户端报告用量')state.实报Token=total
    else state.部分实报Token=total
  }
  return {...value,id:kept.id}
}

/** 冷启原 ui 后先等一个完整闲置轮询周期核实没有续发，再点重新编辑。仅检查能恢复输入框，绝不点击第二次发送。 */
async function reload(ui,root,example,previous,state) {
  const {page,shot}=ui
  await workspace(ui,root,state.客户端)
  example.verify()
  await stopped(page,example,previous.id)
  const field=page.getByRole('textbox',{name:'草稿',exact:true})
  check(await field.inputValue()==='','COLD_DRAFT')
  await wait(2800)
  const original=await stopped(page,example,previous.id)
  check(original.body===previous.body&&original.foot===previous.foot&&
    original.query===previous.query&&original.end===previous.end,'COLD_RECEIPT')
  state.重开原回执=true
  await button(page.locator('.agentJob'),'重新编辑').click()
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  check(await field.inputValue()===example.question&&await field.isEditable(),'DRAFT')
  await page.getByText('任务分工 '+example.role,{exact:true}).waitFor()
  await page.getByText(state.客户端+' · 只读 · 调用客户端可能计费',{exact:true}).waitFor()
  await shot(1024,'重开重新编辑')
  const current=await stopped(page,example,previous.id)
  check(current.body===previous.body&&current.foot===previous.foot&&await field.inputValue()===example.question,'EDIT')
  example.verify()
  state.重新编辑保稿=true
  state.重开新增轮次=0
}

/** 仅接受两种显式模式，ui 携带 app、page、root、report、shot。返回绑定同题原件的冷启检查，任何失败只交固定短码。 */
export async function stopCheck({app,page,root,report,shot,mode}) {
  const engine=modes.get(mode)
  check(engine&&report.次数===0,'MODE')
  const state=report.停止={阶段:'初始',客户端:engine,操作:'脚本代点',实报Token:null,部分实报Token:null,费用:null}
  let example,previous
  try {
    await workspace({app,page},root,engine)
    state.阶段='选择空项目'
    example=sample(root,engine)
    await prepare({app,page,root},example,engine)
    await shot(1440,'停止前核对')
    state.阶段='首片段与停止'
    previous=await once({app,page,report},example,state)
    example.verify()
    await shot(1280,'原任务已停止')
    state.阶段='原窗已停止'
  } catch(error) {
    state.故障=/^(STOP|PROJECT)_[A-Z_]+$/.test(error?.message)?error.message:'STOP_CHECK'
    throw Error(state.故障)
  }
  // 调用方只重开同一库。冷启失败保留前次原件，不重新创建项目或付费回合。
  return async ui=>{
    state.阶段='同库重开'
    try {
      await reload(ui,root,example,previous,state)
      check(report.次数===1&&ui.app.windows().length===1,'COLD_WINDOW')
      state.阶段='完成'
    } catch(error) {
      state.故障=/^STOP_[A-Z_]+$/.test(error?.message)?error.message:'STOP_RELOAD'
      throw Error(state.故障)
    }
  }
}
