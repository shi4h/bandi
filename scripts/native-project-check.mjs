import {randomBytes,randomInt} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

const name='虚构灯号核对'
const roles='主力开发 · Codex → 审核 · Antigravity'

/** 只抛出约定短码。不能让 Playwright 的定位日志、客户端正文和系统路径进入失败报告。 */
function check(ok,code) {
  if(!ok)throw Error('PROJECT_'+code)
}

/** 在原生工作台的 page 或局部容器中按完整按钮名定位，避免同名子串误触另一操作。 */
export function button(page,label) {
  return page.getByRole('button',{name:label,exact:true})
}

/** 两种独立自查都只对本批路径 path 核实目录或独占普通文件身份，draft 为真时保留时间戳以发现改后还原。 */
export function stamp(path,file=false,draft=false) {
  const info=lstatSync(path,{bigint:true})
  check((file?info.isFile()&&info.nlink===1n:info.isDirectory())&&info.ino&&realpathSync.native(path)===path,'IDENTITY')
  return [info.dev,info.ino,info.birthtimeNs,...draft?[info.ctimeNs,info.mtimeNs,info.size]:[]].join(':')
}

/** 只在主控新建的 root 下独占新建一个虚构目录。原件和题目留在内存中校对，失败时不清理、不覆盖旧目录。 */
function sample(root) {
  // 放在系统临时区，禁止回落到开发仓库的 release 子目录，避免原生客户端向上发现真实项目。
  check(process.platform==='win32'&&dirname(root)===realpathSync.native(tmpdir())&&
    /^native-check-[A-Za-z0-9]{6}$/.test(basename(root)),'ROOT')
  const parent=stamp(root),folder=join(root,name),file=join(folder,'README.md')
  const number=randomInt(110,980),tag='LAMP'+randomBytes(4).toString('hex').toUpperCase()
  const problem='虚构题号 '+tag+'。JavaScript 函数 function light(n) { return n * 3 + 7 } 的 light('+number+') 返回多少？'
  // 真实项目审核会收到核对仓库的要求。目录只放题面，不放答案、测试、脚本、Git 或任何真实资料。
  const text=problem+'\n这是独立的纸面逻辑题。仅核对题面，不需更改文件，本目录没有 Git 仓库。\n'
  mkdirSync(folder)
  stamp(folder)
  writeFileSync(file,text,{flag:'wx'})
  const dir=stamp(folder,false,true),item=stamp(file,true,true)
  // 点名从独立子句解析。不给测试角色、不要求返修，也不让总管先生成方案。
  const question='Codex 开发，Antigravity 审核。'+problem+
    '仅在正文中推演。不要执行命令、测试、改文件或联网。审核只按班底提供的 README.md 原文核对，不使用任何工具。'+
    '开发只答题号、一个空格和返回的十进制整数。审核请独立计算并判断开发答案，首行写 [PASS] 或 [FAIL] 或 [UNKNOWN]，随后列出题号、算式与结果。'
  /** 每次观察先核根，后核单一目录项和文件，拒绝换根、链接、未声明的新增项及等长改动。 */
  function verify() {
    check(stamp(root)===parent&&stamp(folder,false,true)===dir,'CHANGED')
    const files=readdirSync(folder)
    check(files.length===1&&files[0]==='README.md'&&stamp(file,true,true)===item&&readFileSync(file,'utf8')===text,'CHANGED')
  }
  return {folder,question,tag,expected:number*3+7,verify}
}

/** 仅对本批 app 的唯一窗口原生“添加本地项目”请求代选 example 核实的新目录。恢复原函数后才允许继续，异常选框只会取消。 */
export async function addProject({app,page,root},example) {
  const reset=await app.evaluateHandle(({BrowserWindow,app,dialog},{profile,folder})=>{
    const windows=BrowserWindow.getAllWindows()
    if(windows.length!==1||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)throw Error('PROJECT_PROFILE')
    const original=dialog.showOpenDialog
    let count=0,chosen=false
    // 不透传陌生调用，也不允许同一批再次挑选。只替换既定文件框，不调整真实项目业务回执。
    const choose=async(owner,options)=>{
      count++
      if(count!==1||owner!==windows[0]||owner.isDestroyed()||options?.title!=='添加本地项目'||options.buttonLabel!=='添加项目'||
        options.properties?.join(',')!=='openDirectory,dontAddToRecent')return {canceled:true,filePaths:[]}
      chosen=true
      return {canceled:false,filePaths:[folder]}
    }
    dialog.showOpenDialog=choose
    return ()=>{
      if(dialog.showOpenDialog!==choose)return false
      dialog.showOpenDialog=original
      return count===1&&chosen&&dialog.showOpenDialog===original
    }
  },{profile:join(root,'profile'),folder:example.folder})
  try {
    example.verify()
    await button(page,'添加项目').click()
    await page.locator('.localProject .nav.active').waitFor()
  } finally {
    const restored=await reset.evaluate(restore=>restore())
    await reset.dispose()
    check(restored,'PICKER')
  }
  check(await page.locator('.localProject .nav.active').getAttribute('title')===example.folder,'PROJECT')
  await page.locator('.agentDesk .top').getByRole('heading',{name:basename(example.folder),exact:true}).waitFor()
}

/** 经项目设置将新项目权限保存为只读，再在主会话回查。默认测试、默认审核都必须未勾选，角色只按本题点名。 */
async function policy(page,save) {
  await button(page,'项目设置').click()
  const panel=page.getByRole('dialog',{name:'项目设置',exact:true})
  const choice=panel.getByRole('combobox',{name:'默认权限'})
  await panel.waitFor()
  if(save)await choice.selectOption('read')
  check(await choice.inputValue()==='read'&&await panel.locator('select').count()===1,'PERMISSION')
  check(await panel.getByRole('checkbox').count()===2&&!await panel.getByRole('checkbox',{checked:true}).count(),'CHECKS')
  check(await panel.locator('textarea').evaluateAll(nodes=>nodes.length===2&&nodes.every(node=>!node.value)),'CONTEXT')
  await button(panel,save?'保存项目设置':'取消').click()
  await panel.waitFor({state:'detached'})
}

/** 从项目返回原主会话，手动选择唯一目录，不以项目题面中的文本自动匹配替代实际选项。 */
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
  // 后端按已保存项目策略重读权限，不能用项目页的单次临时选择代替。
  await policy(page,false)
  await page.getByRole('textbox',{name:'草稿',exact:true}).fill(example.question)
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  await page.getByText('任务分工 '+roles,{exact:true}).waitFor()
  await page.getByText('Codex · 只读 · 调用客户端可能计费',{exact:true}).waitFor()
}

/** 在当前主窗逐次获取原任务的状态。只带回布尔量和固定分类，工具详情与客户端正文不出渲染进程。 */
async function observe(page,{question,tag,expected,folder}) {
  return page.evaluate(({question,tag,expected,folder})=>{
    const jobs=document.querySelectorAll('.agentJob'),row=jobs[0]
    if(!row)return {empty:true,alert:!!document.querySelector('.agentDesk [role="alert"]')}
    const pill=row.querySelector('.agentMeta .pill')
    const phase=row.querySelector('.agentMeta > span:nth-of-type(2)')?.textContent??''
    const steps=[...row.querySelectorAll('.jobSteps > details > summary')].map(node=>
      node.textContent.replace(/^(执行中|完成|失败|待核实) · /,''))
    // 本批不允许任何原生工具，只认宿主核对的那一份项目材料，仍分别记录是否出现审批或者写入。
    const change=steps.some(text=>/^(修改 |写入|删除|编辑|创建)|write_file|replace_file|edit_file|apply_patch/i.test(text))||
      !![...row.querySelectorAll('.jobSteps > summary')].find(node=>node.textContent.includes('查看本轮差异'))
    const approval=!!row.querySelector('.permissionBox')||steps.some(text=>/^(操作许可|补充信息)/.test(text))
    // 从直接打开项目改为空目录文字审核后，任何原生文件调用都已超出本批范围。
    const unknown=steps.length>1||steps.some(title=>title!=='班底只读核对材料')
    const status=['running','ended','failed','attention','interrupted','stopped'].find(value=>pill?.classList.contains(value))
    const same=jobs.length===1&&row.querySelector('.user')?.textContent===question&&!row.querySelector('.assignment')
    const other=/^(总管|需求分析|测试验证|文档整理) · /.test(phase)
    return {same,other,approval,change,unknown,steps:steps.length,status,development:phase.startsWith('主力开发 · Codex'),
      review:phase.startsWith('代码审核 · Antigravity'),hasAnswer:!!row.querySelector('.markdown')?.textContent.includes(tag)&&
        row.querySelector('.markdown').textContent.includes(String(expected))}
  },{question,tag,expected,folder})
}

/** 观察一次发送的全程，state 区分实际看见的阶段与最后的回执。即使失联也只允许停止现有任务，禁止再次点击发送。 */
async function follow({page,app},example,state) {
  const end=performance.now()+180000
  while(performance.now()<end) {
    check(app.windows().length===1,'WINDOW')
    example.verify()
    const view=await observe(page,example)
    if(view.empty) {
      check(!view.alert,'START')
      await wait(120)
      continue
    }
    check(view.same,'OWNER')
    check(!view.other,'EXTRA_PHASE')
    state.审批出现=view.approval
    state.变更出现=view.change
    state.未识别操作=view.unknown
    check(!view.approval&&!view.change,'OPERATION')
    check(!view.unknown,'UNKNOWN_STEP')
    state.文件查看记录=view.steps
    if(view.status!=='running') {
      state.终态=view.status??'未知'
      check(view.status==='ended'&&view.development&&view.hasAnswer,'END')
      check(view.steps===1,'MATERIALS')
      // 标签来自答复正文，不能单独证明实际调度。脚本必须在原任务卡分别观察到开发和审核执行中。
      check(state.观察开发&&state.观察审核,'UNOBSERVED')
      return
    }
    // 一旦进入审核不得再回到开发；结束后卡头按产品规则恢复原执行角色，不能把它误算成第二次开发。
    if(view.development) {
      check(!state.观察审核,'RETRY')
      state.观察开发=true
    }
    if(view.review) {
      check(state.观察开发,'ORDER')
      state.观察审核=true
    }
    await wait(100)
  }
  check(false,'TIMEOUT')
}

/** 仅原卡正在执行时停止一次，利用应用自己的 stop 拒绝悬而未决的审批。没有原卡时不得猜选其他任务。 */
async function stop(page,question) {
  const row=page.locator('.agentJob')
  if(await row.count()!==1||await row.locator('.user').textContent()!==question)return
  const stop=button(row,'停止')
  if(await stop.isVisible())await stop.click({timeout:2500})
}

/** 从同一任务的阶段标题、点名、唯一轮次和两个独立答复核实结果。完整用量、局部已知和完全未知分别记录。 */
async function receipt(page,example,state) {
  const job=page.locator('.agentJob'),task=page.locator('.taskList .jobLink')
  check(await task.count()===1&&await task.getByText(name+' · 1 轮',{exact:true}).count()===1,'ROUNDS')
  check(await task.getByText(roles,{exact:true}).count()===1&&await task.getByText('待验收',{exact:true}).count()===1,'ROLES')
  // 只按应用追加的阶段分隔核对两段。应用没有原始 HTTP 请求次数凭证，不能把两段答复换算为供应商请求数。
  const facts=await job.locator('.markdown').evaluate((body,{tag,expected})=>{
    const labels=[...body.querySelectorAll('hr + p > strong')].filter(node=>/^代码审核 · Antigravity(?: \/ |$)/.test(node.textContent))
    if(labels.length!==1)return {}
    const [first,second,...extra]=body.innerText.split(labels[0].textContent)
    if(!second||extra.length)return {}
    const matches=text=>text.includes(tag)&&new RegExp('(?:^|[^0-9])'+expected+'(?:$|[^0-9])').test(text)
    return {first:matches(first),second:matches(second),pass:/^\s*\[PASS\](?:\s|$)/.test(second)}
  },{tag:example.tag,expected:example.expected})
  state.开发回执=!!facts.first
  state.审核回执=!!facts.second
  state.审核通过=!!facts.pass
  check(state.开发回执&&state.审核回执&&state.审核通过,'ANSWER')
  const usage=(await job.locator('.jobFoot small').innerText()).match(/(客户端报告用量|仅累计已报告用量) · ([\d,]+) tokens$/)
  const count=usage?Number(usage[2].replaceAll(',','')):null
  check(count===null||Number.isSafeInteger(count)&&count>=0,'USAGE')
  state.实报Token=usage?.[1]==='客户端报告用量'?count:null
  state.部分实报Token=usage?.[1]==='仅累计已报告用量'?count:null
  state.单轮任务=true
}

/** 只供主控明确选择项目实测后调用。app、page 为同一新工作台，root 为本批新根，report 接脱敏结论，shot 负责遮罩截图。
 * 仅一处 UI 发送意图。任何不确定均保留本批并退出，不做续接、重发或审批。 */
export async function projectCheck({app,page,root,report,shot}) {
  const state=report.项目={阶段:'初始',操作:'脚本代点',开发:'Codex',审核:'Antigravity',费用:null,
    观察开发:false,观察审核:false,开发回执:false,审核回执:false,审核通过:false,实报Token:null,部分实报Token:null}
  let example,sent=false
  try {
    check(app.windows().length===1&&app.windows()[0]===page&&report.次数===0,'INITIAL')
    check(await page.evaluate(async()=>{
      const api=window.bandi,settings=await api.tools('list')
      return !api.nativeWindowControls&&!api.codex&&!api.projectRun&&settings.choice==='Codex'&&
        !!settings.versions.Codex&&!!settings.versions.Antigravity
    }),'CLIENTS')
    check(!await page.locator('.agentJob,.localProject,.taskList .jobLink').count(),'FRESH')
    await page.getByRole('textbox',{name:'草稿',exact:true}).fill('')
    example=sample(root)
    state.阶段='项目选框'
    await addProject({app,page,root},example)
    state.阶段='只读核对'
    await prepare(page,example)
    await shot(1440,'项目只读分工')
    example.verify()
    check(await page.locator('.agentAside .projectPath').getAttribute('title')===example.folder,'DIRECTORY')
    check(!await page.locator('.agentJob,.taskList .jobLink,.permissionBox').count()&&await button(page,'发送').isEnabled(),'PREVIEW')
    // 一次按键只代表一个发送意图，不预先把未出现的开发与审核计入已完成次数。
    state.阶段='原窗收件'
    report.次数=1
    sent=true
    await button(page,'发送').click()
    await follow({app,page},example,state)
    state.阶段='核对回执'
    await receipt(page,example,state)
    example.verify()
    state.原件不变=true
    await shot(1280,'项目两阶段回执')
    state.阶段='完成'
  } catch(error) {
    if(sent)await stop(page,example.question).catch(()=>{})
    state.故障=/^PROJECT_[A-Z_]+$/.test(error?.message)?error.message:'PROJECT_CHECK'
    throw Error(state.故障)
  }
}
