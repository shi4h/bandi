import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,relative} from 'node:path'
import {localGitTool} from './file-tools.mjs'
import {marker} from './file-terminal.mjs'
import {addProject,button,stamp} from './native-project-check.mjs'

const name='虚构灯展文件核对',filename='灯号说明.md',sub='展厅',detail='说明.txt'
const versions=['原始灯号','暂存灯号','现场灯号']

/** 检查本地布尔条件 ok。失败仅向主控返回固定 code，不回显实际路径、终端文本、题号或原始错误。 */
function check(ok,code) {
  if(!ok)throw Error('FILES_'+code)
}

/** 按正式 nativeCheckout 的工具核验规则复查 git。安装程序可能有硬链接，仅本轮虚构文件要求独占。 */
function gitIdentity(git) {
  const info=lstatSync(git,{bigint:true})
  check(info.isFile()&&info.size&&info.ino&&!relative(git,realpathSync.native(git)),'TOOL')
  return [info.dev,info.ino,info.size,info.ctimeNs,info.mtimeNs].join('/')
}

/** 复用 file-sample 的空模板与最小环境。只在新建 folder 建立一个本地首提交和暂存变更，无远端、钩子或个人配置。 */
function baseline(root,folder,file,lines) {
  const git=localGitTool(),empty=join(root,'空白模板')
  check(!!git,'GIT')
  const original=stamp(folder),parent=stamp(root),tool=gitIdentity(git)
  mkdirSync(empty)
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:root,USERPROFILE:root,
    XDG_CONFIG_HOME:root,TMP:root,TEMP:root,GIT_CONFIG_GLOBAL:join(empty,'空配置'),GIT_CONFIG_NOSYSTEM:'1',
    GIT_ATTR_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'',GIT_CEILING_DIRECTORIES:root,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'}
  /** 每条宿主固定命令前均重查本批目录和程序。仅操作内存中构造的虚构样本，不把界面输入拼到命令里。 */
  function run(...args) {
    check(stamp(root)===parent&&stamp(folder)===original&&gitIdentity(git)===tool,'BINDING')
    execFileSync(git,['-c','user.name=sample','-c','user.email=demo@example.invalid','-c','core.hooksPath='+empty,
      '-c','core.autocrlf=false',...args],{cwd:folder,env,windowsHide:true,shell:false,timeout:10000,stdio:'ignore'})
  }
  run('init','-b','main','--template='+empty)
  run('add','--',filename,sub+'/'+detail)
  run('commit','-m','虚构灯展初始记录')
  // 两次改写只针对本次独占创建的同一文件。分别保留首版、索引版和工作区版，便于核实差异方向。
  const own=stamp(file,true)
  for(const [index,line] of lines.slice(1).entries()) {
    check(stamp(folder)===original&&stamp(file,true)===own,'OWN_FILE')
    writeFileSync(file,line)
    if(!index)run('add','--',filename)
  }
}

/** 创建主控系统临时根 root 内的唯一新项目。返回随本批使用的内存对照，冷启不得再次建仓、改文件或读取其他目录。 */
function fixture(root) {
  check(process.platform==='win32'&&dirname(root)===realpathSync.native(tmpdir())&&
    /^native-check-[A-Za-z0-9]{6}$/.test(basename(root)),'ROOT')
  const parent=stamp(root),folder=join(root,name),file=join(folder,filename),leaf=join(folder,sub,detail)
  const id=randomBytes(5).toString('hex'),lines=versions.map(label=>label+' '+id+'\n')
  const nested='本批独立展厅 '+id+'\n',draft='保留本次灯展草稿 '+id
  // 不接受已存在的同名目录，也不删除或复用前次失败留下的目录。
  mkdirSync(folder)
  const identity=stamp(folder)
  mkdirSync(join(folder,sub))
  writeFileSync(file,lines[0],{flag:'wx'})
  writeFileSync(leaf,nested,{flag:'wx'})
  baseline(root,folder,file,lines)
  const admin=join(folder,'.git'),headFile=join(admin,'refs','heads','main')
  const files=[file,leaf,join(admin,'HEAD'),headFile,join(admin,'index')]
  const saved=files.map(path=>({path,key:stamp(path,true,true),bytes:readFileSync(path)}))
  const head=saved[3].bytes.toString('utf8').trim()
  check(/^[a-f0-9]{40}$/.test(head)&&saved[2].bytes.toString('utf8').trim()==='ref: refs/heads/main','HEAD')
  const dirs=[folder,join(folder,sub),admin,join(admin,'refs'),dirname(headFile)].map(path=>[path,stamp(path)])
  /** 原件、暂存索引与分支都不能被预览和手动回显修改。先复核物理身份，再读本批已知文件比较内容。 */
  function verify() {
    check(stamp(root)===parent&&stamp(folder)===identity&&dirs.every(([path,key])=>stamp(path)===key),'REPLACED')
    check(saved.every(({path,key,bytes})=>stamp(path,true,true)===key&&readFileSync(path).equals(bytes)),'CHANGED')
    check(!lstatSync(join(admin,'index.lock'),{throwIfNoEntry:false}),'LOCK')
  }
  return {folder,draft,lines,nested,verify,head}
}

/** 检查 ui 仍在唯一工作台及本批新 profile。首次和冷启都不接受旧中转入口或额外任务。 */
async function workspace({app,page},root) {
  check(app.windows().length===1&&app.windows()[0]===page,'WINDOW')
  check(await app.evaluate(({app},profile)=>app.getPath('userData')===profile&&app.getPath('sessionData')===profile,
    join(root,'profile')),'PROFILE')
  await page.locator('.agentDesk').waitFor()
  check(await page.evaluate(()=>!!window.bandi.tools&&!window.bandi.codex&&!window.bandi.projectRun)&&
    !await page.locator('.agentJob,.permissionBox,.taskList .jobLink').count(),'DESK')
}

/** 从当前项目页打开单窗文件工具。对照 example 的实际目录、分支和提交号，不按名字默认信任选中的目录。 */
async function openFiles(page,example) {
  example.verify()
  await button(page.locator('.agentDesk'),'文件与终端').click()
  const desk=page.locator('.checkoutPage')
  await desk.getByRole('heading',{name:'文件与终端',exact:true}).waitFor()
  const roots=desk.locator('#checkout-root')
  await roots.waitFor()
  check(await roots.locator('option').count()===2,'OPTIONS')
  if(!await roots.inputValue())await roots.selectOption({label:name})
  check(await roots.locator('option:checked').textContent()===name,'ROOT_NAME')
  check(await desk.locator('.fileToolbar .checkoutLocation').textContent()===example.folder,'SELECTED')
  const status=desk.locator('[data-git=ready]')
  await status.waitFor()
  check(await status.innerText()==='main · '+example.head.slice(0,10),'BRANCH')
  check(!await desk.locator('.manualTools .pill,.manualScreen,.manualTools select').count(),'RESTORED_TERMINAL')
  return desk
}

/** 在界面按原目录层级读取 example 的两个文件，根层不提前列出后代，回退后不得继续展示下层正文。 */
async function browse(desk,example) {
  const tree=desk.locator('.fileTree'),body=desk.locator('.fileDocument pre')
  await button(tree,filename).waitFor()
  check(await tree.locator('.fileRow').count()===2&&!await button(tree,detail).count(),'FIRST_LAYER')
  await button(tree,sub).click()
  await button(tree,detail).click()
  check(await body.textContent()===example.nested,'NESTED')
  await button(tree,'上一级').click()
  await button(tree,filename).click()
  await desk.locator('.fileName').getByText(filename,{exact:true}).waitFor()
  check(await body.textContent()===example.lines[2]&&!await button(tree,detail).count(),'ORIGINAL')
}

/** 读取唯一变更，分别核对首提交到暂存、暂存到工作区。只读预览不将手工差异记作模型成果。 */
async function changes(desk,example) {
  await button(desk,'工作区变更').click()
  const row=button(desk,'查看差异 '+filename)
  await row.waitFor()
  check(await desk.locator('.fileTree .fileRow').count()===1&&
    (await row.innerText()).includes('已暂存修改 · 未暂存修改'),'CHANGE_LIST')
  await row.click()
  const patch=desk.locator('.filePatch')
  await patch.getByText('未暂存',{exact:true}).waitFor()
  check((await patch.locator('h4').allTextContents()).join('/')==='已暂存/未暂存','ORDER')
  const layers=await patch.locator('pre').allTextContents()
  check(layers.length===2,'COUNT')
  for(const [index,body] of layers.entries()) {
    // 比较带增删标记的完整行，避免把头部、块号或相同文件名误当作差异。
    const delta=body.split('\n').filter(line=>/^[+-]/.test(line)&&!/^(\+\+\+|---) /.test(line))
    check(delta.length===2&&delta.join('\n')+'\n'==='-'+example.lines[index]+'+'+example.lines[index+1],'PATCH')
  }
  example.verify()
}

/** 仅当唯一终端仍属 folder 时，通过原生确认页请求结束并等待实际终态。失败不改用命令行或按进程名结束。 */
async function endTerminal(dock,folder) {
  check(await dock.locator('.manualTools .pill').getAttribute('title')===folder,'END_OWNER')
  await button(dock,'结束终端').click()
  const prompt=dock.getByRole('dialog',{name:'结束终端',exact:true})
  check(await prompt.locator('bdi').textContent()===folder,'CONFIRM_OWNER')
  await button(prompt,'确认结束').click()
  await dock.locator('.manualTools .pill').filter({hasText:'已结束'}).waitFor()
  check(!await button(dock,'结束终端').count()&&await button(dock,'打开终端').isEnabled(),'END')
}

/** 仅通过唯一终端的可信键盘路径输入随机的 cmd 内置 echo 一次。未收到独立输出行即失败，关闭时不再键入第二条命令。 */
async function terminal({app,page},example,state) {
  const dock=page.locator('.manualTerminal'),open=button(dock,'打开终端')
  const word='lamp'+randomBytes(6).toString('hex')
  check(await open.getAttribute('title')===example.folder,'OPEN_OWNER')
  await open.click()
  await dock.locator('.manualTools .pill').filter({hasText:'运行中'}).waitFor()
  try {
    check(await dock.locator('.manualOrigin').getAttribute('title')===example.folder&&
      await dock.locator('.manualTools .pill').getAttribute('title')===example.folder,'TERMINAL_OWNER')
    await page.waitForFunction(()=>document.querySelector('.manualScreen textarea')?.readOnly===false)
    const input=dock.getByLabel('手动终端输入',{exact:true})
    await input.focus()
    example.verify()
    check(app.windows().length===1&&await input.evaluate(node=>document.activeElement===node&&!node.readOnly),'FOCUS')
    // 不使用粘贴、终端桥接或 CDP 指令，回车前再次核对焦点；命令文本不含路径、重定向和外部工具。
    await page.keyboard.type('echo '+word)
    check(await input.evaluate(node=>document.activeElement===node&&!node.readOnly),'KEYS')
    await page.keyboard.press('Enter')
    state.手动输入次数=1
    await marker(page,word)
    check(await dock.locator('.xterm-rows>div').evaluateAll((rows,tag)=>
      rows.filter(row=>row.textContent.trim()===tag).length===1,word),'ECHO')
    state.独立回显=true
  } finally {
    await endTerminal(dock,example.folder)
    state.终端已结束=true
  }
}

/** 从文件工具回到原项目，通过唯一输入框核实原始草稿，不用回填代替恢复。 */
async function back(page,example) {
  await button(page.locator('.checkoutPage'),'返回项目').click()
  await page.locator('.agentDesk .top').getByRole('heading',{name,exact:true}).waitFor()
  check(await page.getByRole('textbox',{name:'草稿',exact:true}).inputValue()===example.draft,'DRAFT')
  check(!await page.locator('.agentJob,.checkoutPage,.manualScreen,.permissionBox').count(),'RETURN')
  example.verify()
}

/** 主控在同批冷启后传入新 ui，只读回查旧项目、原稿、原提交和两层差异。严禁重新开终端或生成替代样本。 */
async function reopen(ui,root,example,state) {
  const {page,shot}=ui
  await workspace(ui,root)
  example.verify()
  const item=page.locator('.localProject .nav')
  check(await item.getAttribute('title')===example.folder,'COLD_OWNER')
  if(!await page.locator('.localProject .nav.active').count())await item.click()
  await page.locator('.agentDesk .top').getByRole('heading',{name,exact:true}).waitFor()
  check(await page.getByRole('textbox',{name:'草稿',exact:true}).inputValue()===example.draft,'COLD_DRAFT')
  const desk=await openFiles(page,example)
  await changes(desk,example)
  await shot(1024,'文件冷启')
  await back(page,example)
  state.重开原件一致=true
  state.自动重开终端=false
}

/** 从 app、page 的普通项目入口核验本批 root 内的虚构文件与手动终端。report 仅含固定脱敏字段，shot 由主控负责遮罩。
 * 返回绑定同一原件的冷启检查函数，未执行冷启时不写冷启结论。失败只抛短码，不重试命令或触发模型。 */
export async function filesCheck({app,page,root,report,shot}) {
  const state=report.文件={阶段:'新建样本',操作:'脚本代点',手动输入次数:0}
  let example
  try {
    await workspace({app,page},root)
    check(report.次数===0&&!await page.locator('.localProject').count(),'FRESH')
    example=fixture(root)
    state.阶段='目录选择'
    await addProject({app,page,root},example)
    const field=page.getByRole('textbox',{name:'草稿',exact:true})
    await field.fill(example.draft)
    // 项目页不显示“草稿已同步”。通过原会话切换完成保存并核实原稿，防止防抖保存恰好使文件授权修订过期。
    await button(page,'主会话').click()
    await page.locator('.agentDesk .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
    check(await field.inputValue()!==example.draft,'ISOLATION')
    await page.locator('.localProject .nav').click()
    await page.locator('.agentDesk .top').getByRole('heading',{name,exact:true}).waitFor()
    check(await field.inputValue()===example.draft,'SAVED')
    state.阶段='原文'
    const desk=await openFiles(page,example)
    await browse(desk,example)
    state.逐层核实=true
    await shot(1440,'文件原文')
    state.阶段='差异'
    await changes(desk,example)
    state.同一提交=true
    state.变更层数=2
    await shot(1280,'两层差异')
    state.阶段='手动终端'
    await terminal({app,page},example,state)
    await shot(1440,'终端已结束')
    state.阶段='返回项目'
    await back(page,example)
    check(report.次数===0&&app.windows().length===1,'SINGLE')
    state.原稿一致=true
    state.阶段='首窗完成'
  } catch(error) {
    state.故障=/^(FILES|PROJECT)_[A-Z_]+$/.test(error?.message)?error.message:'FILES_CHECK'
    throw Error(state.故障)
  }
  // 回调只持有本轮内存对照。主控切换窗口时不导出路径、正文或原始 Git 标识。
  return async ui=>{
    state.阶段='同库重开'
    try {
      await reopen(ui,root,example,state)
      check(report.次数===0&&ui.app.windows().length===1,'COLD_SINGLE')
      state.阶段='完成'
    } catch(error) {
      state.故障=/^FILES_[A-Z_]+$/.test(error?.message)?error.message:'FILES_COLD'
      throw Error(state.故障)
    }
  }
}
