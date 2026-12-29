import {randomBytes,randomInt} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {before,editRepository,name,patches} from './native-edit-test.mjs'
import {addProject,button} from './native-project-check.mjs'

const fileName='light.mjs'
const roles='主力开发 · Codex → 审核 · Antigravity'

/** 仅把本脚本固定的判定 code 带入失败记录，禁止透出原题、工具日志或系统路径。 */
function check(ok,code) {
  if(!ok)throw Error('EDIT_'+code)
}

/** 在临时根 root 建立独立 Git 题，由 state 逐次记录实际审批与文件状态。只在内存中组装本次题目与答案。 */
function sample(root,state) {
  const number=randomInt(10,100),tag='LAMP'+randomBytes(5).toString('hex').toUpperCase()
  const repository=editRepository(root,number,state)
  const after=repository.after
  // 完整给出本次准许的唯一改动。模型不运行命令或测试，功能复算只在冷启后由脚本独立进行。
  const question='Codex 开发，Antigravity 审核。虚构题号 '+tag+'。本次仅修改 light.mjs 中唯一一行，保留末尾 LF。\n'+
    '原文：'+before+'\n改为：'+after+'\n开发只能申请一次 apply_patch 将原文替换为上面的新行。'+
    '禁止命令、其他工具、读取别的文件、测试、联网、git commit、推送和任何其他改动。不能申请则停止，不重试。'+
    '开发完成只回题号和新的两位加数。审核仅按班底提供的文字材料独立核对，禁用工具。首行只写 [PASS]、[FAIL] 或 [UNKNOWN]，再给题号、新加数与依据。'
  return {...repository,question,tag,number}
}

/** 经项目设置保存或回查逐次许可。检查所有默认分工、定时和记忆，防止脚本无意带入附加委托。 */
async function policy(page,save) {
  await button(page,'项目设置').click()
  const panel=page.getByRole('dialog',{name:'项目设置',exact:true})
  const choice=panel.getByRole('combobox',{name:'默认权限'})
  await panel.waitFor()
  if(save)await choice.selectOption('ask')
  check(await choice.inputValue()==='ask'&&await panel.locator('select').count()===1,'PERMISSION')
  check(await panel.getByRole('checkbox').count()===2&&!await panel.getByRole('checkbox',{checked:true}).count(),'CHECKS')
  check(await panel.locator('textarea').evaluateAll(nodes=>nodes.length===2&&nodes.every(node=>!node.value)),'CONTEXT')
  await button(panel,save?'保存项目设置':'取消').click()
  await panel.waitFor({state:'detached'})
}

/** 从项目返回普通主会话，只选择本轮执行目录。必须看到点名分工、逐次权限和独立审核范围才许发出原题。 */
async function prepare(page,example) {
  await policy(page,true)
  await button(page,'主会话').click()
  await page.locator('.agentDesk .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  const menu=page.locator('details.agentTools')
  await menu.locator('summary').click()
  const selected=menu.getByRole('combobox',{name:'执行项目'})
  await selected.selectOption({label:name})
  check(await selected.locator('option:checked').innerText()===name&&!!await selected.inputValue(),'SELECTION')
  check(await menu.getByRole('combobox',{name:'参考项目'}).inputValue()==='','REFERENCE')
  await menu.locator('summary').click()
  // 回查实际持久化的设置，而非项目页暂选值。送题时不选其他角色，不经过总管的自动拆解。
  await policy(page,false)
  await page.getByRole('textbox',{name:'草稿',exact:true}).fill(example.question)
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  await page.getByText('任务分工 '+roles,{exact:true}).waitFor()
  await page.getByText('Codex · 操作申请需本人逐次确认 · 调用客户端可能计费',{exact:true}).waitFor()
  await page.getByText('Antigravity 将在独立空目录复核本次要求、回报和项目文件及差异，仅接收文字。',{exact:true}).waitFor()
  check(await page.locator('.agentAside .projectPath').getAttribute('title')===example.folder,'DIRECTORY')
  check(!await page.locator('.agentJob,.taskList .jobLink,.permissionBox').count()&&await button(page,'发送').isEnabled(),'PREVIEW')
}

/** 在原窗 page 记住原卡、唯一申请节点和可信点击。只向驱动回传分类及内存标识，不替换产品回调或构造回执。 */
async function monitor(page,example) {
  return page.evaluateHandle(({name,folder,question,diffs})=>{
    let id='',box,control,patch='',fault='',armed=false
    const facts={发送点击:0,许可框:0,许可点击:0,观察开发:false,观察审核:false,许可回执:0,修改回执:0,材料回执:0,状态:'等待原卡'}
    /** 第一次拒绝原因一经发现就保留。屏幕轮询期间短暂出现又消失的额外请求，也不能被后续正确画面抵消。 */
    function reject(code) {
      if(!fault)fault=code
      return 'blocked'
    }
    /** 核验当前卡片的步骤次序。待审批提议不是写入回执，审核材料必须来自真实的同一文件。 */
    function steps(row) {
      const list=[...row.querySelectorAll('.jobSteps > details')]
      if(!list.length)return !facts.许可框&&!patch
      const titles=list.map(node=>node.querySelector('summary')?.textContent)
      const contents=list.map(node=>node.querySelector('pre')?.textContent??'')
      // 工具拒绝和差异解析错误分开留证。固定分类之外的工具标题可能含绝对位置或命令，不得回传。
      facts.步骤数=list.length
      facts.文件步骤=titles[0]==='待核实 · 无法核对文件变更'?'原件未核实':titles[0]==='失败 · 修改 light.mjs'?'执行失败':
        titles[0]==='待核实 · 修改 light.mjs'?'未收齐':titles[0]==='执行中 · 修改 light.mjs'?'执行中':
          titles[0]==='完成 · 修改 light.mjs'?'已完成':'未识别'
      // 仅接受开发的唯一补丁，后续步骤不能混入命令、额外权限、其他工具或同名第二次写入。
      if(list.length>3||!['执行中 · 修改 light.mjs','完成 · 修改 light.mjs'].includes(titles[0]))return false
      facts.差异匹配=diffs.includes(contents[0].replaceAll('\r\n','\n'))&&(!patch||patch===contents[0])
      if(!facts.差异匹配)return false
      patch=contents[0]
      facts.修改回执=Number(titles[0]==='完成 · 修改 light.mjs')
      if(!facts.许可点击&&(facts.修改回执||list.length>1))return false
      // 宿主记录与客户端操作分开计数。前置步骤消失、顺序颠倒或重发都要阻断。
      if(list.length>1&&(titles[1]!=='完成 · 操作许可 · 允许一次'||contents[1]))return false
      if(list.length>2&&(!facts.修改回执||titles[2]!=='完成 · 班底只读核对材料'||contents[2]!=='light.mjs'))return false
      if(list.length<facts.材料回执*3||list.length<facts.许可回执*2)return false
      facts.许可回执=Number(list.length>=2)
      facts.材料回执=Number(list.length===3)
      return true
    }
    /** 校验原卡的单一待确认面板及完整补丁。按钮与原节点绑定，旧面板撤下后不得转投另一份同名申请。 */
    function request(row,panel) {
      if(!box){box=panel;facts.许可框++}
      if(box!==panel||!row.contains(panel)||!patch||facts.许可回执||facts.修改回执)return reject('ANOTHER_REQUEST')
      const buttons=panel.querySelectorAll('button'),pre=panel.querySelector('pre')
      if(panel.querySelector('b')?.textContent!=='允许修改文件？')return reject('REQUEST_KIND')
      if(pre?.textContent!=='修改 light.mjs\n'+patch)return reject('DETAIL')
      // 连额外说明和隐藏输入都拒绝，不能只按“允许一次”文字判断是哪种权限。
      if(buttons.length!==2||buttons[0].textContent!=='拒绝'||buttons[1].textContent!=='允许一次'||panel.querySelector('input,form,select,textarea')||
        panel.textContent!=='允许修改文件？'+pre.textContent+'拒绝允许一次'||buttons[1].disabled)return reject('OPTIONS')
      if(!control)control=buttons[1]
      if(control!==buttons[1]||document.querySelector('.agentAside .projectPath')?.title!==folder)return reject('REQUEST_CHANGED')
      return facts.许可点击?'waiting':'confirm'
    }
    /** 依据真实卡头区分开发、审核、宿主 Git 核对与最终执行者。开发答复内的角色文字不作为独立复核凭据。 */
    function inspect() {
      if(fault)return 'blocked'
      const jobs=document.querySelectorAll('.agentJob'),row=jobs[0]
      if(!row)return id||document.querySelector('.agentDesk [role="alert"]')?reject('MISSING'):'waiting'
      if(!id)id=row.id
      if(!id||row.id!==id||jobs.length!==1||row.querySelector('.user')?.textContent!==question||
        row.querySelector('.agentMeta > span')?.textContent!==name||row.querySelector('.assignment'))return reject('OWNER')
      const pill=row.querySelector('.agentMeta .pill'),phase=row.querySelector('.agentMeta > span:nth-of-type(2)')?.textContent??''
      facts.状态=['running','ended','attention','failed','interrupted','stopped'].find(label=>pill?.classList.contains(label))??'未知'
      const panels=document.querySelectorAll('.permissionBox')
      if(panels.length>1)return reject('MULTIPLE')
      if(!steps(row))return reject('STEP')
      if(facts.状态!=='running')return facts.状态==='ended'&&!panels.length?'ended':reject('TERMINAL')
      // 原项目许可只属于开发阶段。进入审核后不接受返修或新许可，也不沿用任何待批。
      if(/^主力开发 · Codex(?: \/ |$)/.test(phase)) {
        if(facts.观察审核)return reject('RETRY')
        facts.观察开发=true
        if(panels.length)return pill.textContent==='待确认'?request(row,panels[0]):reject('PENDING')
      } else if(/^代码审核 · Antigravity(?: \/ |$)/.test(phase)) {
        if(!facts.观察开发||!facts.许可回执||!facts.修改回执)return reject('EARLY_REVIEW')
        facts.观察审核=true
      } else if(!['正在准备','正在核对 Git 状态'].includes(phase))return reject('EXTRA_ROLE')
      if(panels.length||box&&!facts.许可点击)return reject('REQUEST_LOST')
      return 'waiting'
    }
    /** 完整可见且仍在待确认状态才返回同一节点。滚动截断、已撤下或换单后不重选替代按钮。 */
    function approval() {
      if(inspect()!=='confirm')return null
      const pre=box.querySelector('pre'),bounds=pre.getBoundingClientRect()
      return bounds.height>0&&bounds.width>0&&bounds.top>=0&&bounds.bottom<=innerHeight&&
        pre.scrollHeight<=pre.clientHeight+1&&pre.scrollWidth<=pre.clientWidth+1?control:null
    }
    /** 只计真实点击。按下至抬起之间若页面换单，阻断脚本误点的许可，不调用任何决定接口，不代产品答复。 */
    function clicked(event) {
      const node=event.target.closest('button')
      if(!event.isTrusted||!node)return
      if(node.matches('.composeFooter .send'))facts.发送点击++
      if(node.closest('.permissionBox')) {
        // 提前或另行操作不算作本次验收点击，不拦截正常拒绝。只有正在由脚本执行的唯一一次许可需要防误触。
        if(!armed||node.textContent==='拒绝')return reject('OTHER_DECISION')
        armed=false
        if(node!==control||approval()!==node||facts.发送点击!==1) {
          event.preventDefault()
          event.stopImmediatePropagation()
          return reject('STALE')
        }
        facts.许可点击++
      }
    }
    document.addEventListener('click',clicked,true)
    const observer=new MutationObserver(()=>{if(facts.发送点击)inspect()})
    observer.observe(document.querySelector('.agentDesk'),{childList:true,attributes:true,subtree:true,characterData:true})
    // 清理只作用于本次验收的两个监听器，不保留跨窗口或重开的审批能力。
    return {read:()=>({action:inspect(),fault,id,facts}),approval,arm:node=>{
      if(armed||approval()!==node)return false
      armed=true
      return true
    },close:()=>{
      observer.disconnect()
      document.removeEventListener('click',clicked,true)
      return {id,facts,patch,fault}
    }}
  },{name,folder:example.folder,question:example.question,diffs:patches(example.after)})
}

/** 每次读取本批 probe 的完整事实，同时核对原窗和实际文件。若许可回执先于屏幕轮询到达，以点击捕获记录判定先后。 */
async function current({app,page},probe,example,state) {
  check(app.windows().length===1&&app.windows()[0]===page,'WINDOW')
  const {facts,id,action,fault}=await probe.evaluate(value=>value.read())
  Object.assign(state,facts)
  const changed=example.verify()
  check(!fault,fault)
  check(facts.发送点击===1&&facts.许可点击<=1,'CLICK_COUNT')
  if(facts.观察审核)check(changed,'REVIEW_VERSION')
  return {id,action}
}

/** 只对通过身份、原件和完整单行差异核对的同一个可见按钮点击一次。截图或页面重绘后须重核，绝不重新定位替代按钮。 */
async function allow(scope,probe,example,state) {
  state.阶段='许可核对'
  const panel=scope.page.locator('.agentJob .permissionBox')
  await panel.scrollIntoViewIfNeeded({timeout:2500})
  await scope.shot(1440,'单行许可核对')
  await panel.scrollIntoViewIfNeeded({timeout:2500})
  const handle=await probe.evaluateHandle(value=>value.approval())
  try {
    const button=handle.asElement()
    check(button&&await button.isVisible()&&await button.isEnabled(),'VISIBLE')
    // 操作前最后一次查验物理版本，且必须仍是同一按钮。产品会在真正处理这次申请时再次核对原件。
    check((await current(scope,probe,example,state)).action==='confirm'&&state.许可点击===0&&state.许可框===1,'STALE')
    check(await probe.evaluate((value,node)=>value.arm(node),button),'BUTTON')
    example.verify()
    state.阶段='独立允许'
    await button.click({timeout:2500})
    await current(scope,probe,example,state)
    check(state.许可点击===1,'CLICK')
  } finally {await handle.dispose()}
}

/** 跟踪同一窗口发送后直到收件的全过程。超时、越权或失联都交由外层停止原卡，没有重试或追加提问。 */
async function follow(scope,probe,example,state) {
  const end=performance.now()+180000
  while(performance.now()<end) {
    const {id,action}=await current(scope,probe,example,state)
    if(action==='confirm')await allow(scope,probe,example,state)
    if(action==='ended') {
      // 真实客户端回执和独立的只读材料均须可追溯，不把一次许可等同于一项实际修改。
      check(state.观察开发&&state.观察审核&&state.许可框===1&&state.许可点击===1,'PHASES')
      check(state.许可回执===1&&state.修改回执===1&&state.材料回执===1&&example.verify(),'RECEIPTS')
      return id
    }
    state.阶段=state.观察审核?'独立审核':state.许可点击?'等待写入及复核':'等待本次许可'
    await wait(90)
  }
  check(false,'TIMEOUT')
}

/** 将原任务 job 的两段回报按应用分隔核实。真实答复只保留在内存供冷启比较，不能把开发方写下的通过标记当复核意见。 */
async function answer(job,example,state) {
  const result=await job.locator('.markdown').evaluate((body,{tag,number})=>{
    const labels=[...body.querySelectorAll('hr + p > strong')].filter(node=>/^代码审核 · Antigravity(?: \/ |$)/.test(node.textContent))
    if(labels.length!==1)return {}
    const [first,second,...extra]=body.innerText.split(labels[0].textContent)
    if(!second||extra.length)return {}
    // 题号与独立的两位加数同时匹配，避免把题号内部相同数字误当作修改结果。
    const valid=text=>text.includes(tag)&&new RegExp('(?:^|[^0-9])'+number+'(?:$|[^0-9])').test(text.replaceAll(tag,''))
    return {writer:valid(first),review:valid(second),pass:/^\s*\[PASS\](?:\s|$)/.test(second),body:body.textContent}
  },{tag:example.tag,number:example.number})
  state.开发回执=!!result.writer
  state.审核回执=!!result.review
  state.审核通过=!!result.pass
  check(state.开发回执&&state.审核回执&&state.审核通过,'ANSWER')
  return result.body
}

/** 按原 job 读取用量。完整、部分和未知分别核算，不把阶段数换算为供应商调用次数，也不推算价格。 */
async function usage(job,state) {
  const label=await job.locator('.jobFoot > small').first().innerText()
  const match=label.match(/(客户端报告用量|仅累计已报告用量) · ([\d,]+) tokens$/)
  const count=match?Number(match[2].replaceAll(',','')):null
  check(count===null?label.endsWith('用量未知'):Number.isSafeInteger(count)&&count>=0,'USAGE')
  state.实报Token=match?.[1]==='客户端报告用量'?count:null
  state.部分实报Token=match?.[1]==='仅累计已报告用量'?count:null
  return label
}

/** 对原窗和冷启统一核验原卡 id、单轮归属、三个独立回执、首提交及唯一工作区修改。仅返回内存快照。 */
async function receipt(page,example,id,state) {
  const job=page.locator('.agentJob'),task=page.locator('.taskList .jobLink')
  await job.locator('.agentMeta .pill.ended').waitFor({timeout:15000})
  check(await job.count()===1&&await job.getAttribute('id')===id&&await job.locator('.user').textContent()===example.question,'SAME_JOB')
  check(!await page.locator('.permissionBox,.assignment,.agentJob [role=alert],.agentJob .pill.running').count(),'UNFINISHED')
  // 同一任务必须待本人验收，不能自动标记完成，或另开一次开发以凑足审批与审核回执。
  check(await task.count()===1&&await task.getByText(name+' · 1 轮',{exact:true}).count()===1,'ROUND')
  check(await task.getByText(roles,{exact:true}).count()===1&&await task.getByText('待验收',{exact:true}).count()===1,'TASK')
  const rows=await job.locator('.jobSteps > details').evaluateAll(nodes=>nodes.map(node=>
    [node.querySelector('summary')?.textContent,node.querySelector('pre')?.textContent??'']))
  check(rows.length===3&&rows[0][0]==='完成 · 修改 light.mjs'&&patches(example.after).includes(rows[0][1].replaceAll('\r\n','\n')),'PATCH')
  check(rows[1][0]==='完成 · 操作许可 · 允许一次'&&!rows[1][1]&&rows[2][0]==='完成 · 班底只读核对材料'&&rows[2][1]===fileName,'STEPS')
  // Git 摘要有明确的可见范围。另以本批独立文件原件和索引核对，不能单凭摘要推断全仓未变。
  const git=await job.locator('.jobSteps > pre').textContent()
  const lines=git.split('\n')
  check(lines.length===5&&lines[0]===example.folder&&lines[1]==='## main'&&lines[2]==='HEAD '+example.head&&
    lines[3].startsWith('已授权普通文件变更 1 项，')&&lines[4]===' M light.mjs','GIT_STATUS')
  state.工作区单项=true
  const body=await answer(job,example,state),meter=await usage(job,state)
  check(example.verify(),'RESULT_FILE')
  return JSON.stringify({rows,git,body,meter})
}

/** 异常时只对本次题目所在的原卡点停止。原卡已结束则保留终态，找不到原卡时不猜测其他任务。 */
async function stop(page,example,state) {
  const jobs=page.locator('.agentJob')
  const original=await jobs.evaluateAll((rows,question)=>rows.flatMap((row,i)=>row.querySelector('.user')?.textContent===question?[i]:[]),example.question)
  if(original.length!==1)return
  const job=jobs.nth(original[0]),control=button(job.locator('.agentMeta'),'停止')
  if(!await control.isVisible())return
  const handle=await control.elementHandle({timeout:1500})
  try {
    check(await handle.evaluate((node,question)=>node.closest('.agentJob')?.querySelector('.user')?.textContent===question,example.question),'STOP_OWNER')
    state.停止尝试=true
    await handle.click({timeout:2500})
    await job.locator('.agentMeta .pill:not(.running)').waitFor({timeout:10000})
    state.原卡已停止=await job.locator('.agentMeta .pill.stopped').count()===1
  } finally {await handle.dispose()}
}

/** 将失败 error 映射到白名单格式短码，只追加当前阶段和事实，不回填未知次数或伪造客户端结果。 */
function failed(error,state) {
  state.故障=/^EDIT_[A-Z_]+$/.test(error?.message)?error.message:error?.name==='TimeoutError'?'EDIT_WAIT':'EDIT_CHECK'
  throw Error(state.故障)
}

/** 核验本批 scope 的主窗、隔离目录和两个客户端。冷启同样仅允许打开这一个隔离工作台。 */
async function windowCheck({app,page},root) {
  check(app.windows().length===1&&app.windows()[0]===page,'WINDOW')
  // 样本拆分后根路径拼接仍由窗口核对使用，缺少 join 会在发题前中止。主进程和会话都须落到本批独占目录。
  check(await app.evaluate(({app},profile)=>app.getPath('userData')===profile&&app.getPath('sessionData')===profile,join(root,'profile')),'PROFILE')
  check(await page.evaluate(async()=>{
    const api=window.bandi,settings=await api.tools('list')
    return !api.nativeWindowControls&&!api.codex&&!api.projectRun&&settings.choice==='Codex'&&
      !!settings.versions.Codex&&!!settings.versions.Antigravity
  }),'CLIENTS')
}

/** 只由主控 --edit 调用。scope 是本轮应用、唯一窗口、临时根、遮罩截图和脱敏报告；返回仅回查同库的冷启函数。 */
export async function editCheck(scope) {
  const {page,root,report,shot}=scope
  const state=report.编辑={操作:'脚本代点',阶段:'初始',开发:'Codex',审核:'Antigravity',发送点击:0,许可点击:0,许可框:0,
    观察开发:false,观察审核:false,冷启一致:false,费用:null,实报Token:null,部分实报Token:null}
  let example,probe,id,previous,approved
  try {
    await windowCheck(scope,root)
    check(report.次数===0&&!await page.locator('.agentJob,.localProject,.taskList .jobLink').count(),'FRESH')
    await page.getByRole('textbox',{name:'草稿',exact:true}).fill('')
    state.阶段='新建单行原件'
    example=sample(root,state)
    state.阶段='新项目逐次许可'
    await addProject(scope,example)
    await prepare(page,example)
    probe=await monitor(page,example)
    // 单一发送意图，按钮事件和完整回执另计。异常不进入任何重试、刷新重发或自动补题分支。
    example.verify()
    state.阶段='主会话单次发送'
    report.次数=1
    await button(page,'发送').click()
    id=await follow(scope,probe,example,state)
    state.阶段='原窗回执'
    previous=await receipt(page,example,id,state)
    await shot(1280,'单行修改与复核')
    check((await current(scope,probe,example,state)).action==='ended','ORIGINAL')
  } catch(error) {
    if(probe)await stop(page,example,state).catch(()=>{state.停止核实失败=true})
    if(example)try {example.verify()}catch {state.原件核实失败=true}
    failed(error,state)
  } finally {
    if(probe) {
      const end=await probe.evaluate(value=>value.close()).catch(()=>undefined)
      // 留下实际点击时锁定的补丁用于重开比对。原始正文与任务编号都不得进入报告。
      if(end&&end.id===id&&!end.fault)approved=end.patch
      if(end)Object.assign(state,end.facts)
      await probe.dispose().catch(()=>{})
    }
  }
  // 冷启先核同一原任务与回执，随后只对本轮已核过的字节做隔离断言，不点发送或许可。
  return async ui=>{
    state.阶段='同库重开'
    try {
      await windowCheck(ui,root)
      check(report.次数===1&&example.verify()&&await receipt(ui.page,example,id,state)===previous,'RELOAD')
      await ui.shot(1024,'单行重开')
      check(await receipt(ui.page,example,id,state)===previous,'REPLAY')
      state.冷启一致=true
      state.阶段='脚本独立功能验证'
      const evidence=JSON.parse(previous)
      check(approved&&evidence.rows[0][1]===approved,'APPROVAL_CHANGED')
      report.独立功能=example.test(approved)
      state.阶段='完成'
    } catch(error) {
      await stop(ui.page,example,state).catch(()=>{state.停止核实失败=true})
      failed(error,state)
    }
  }
}
