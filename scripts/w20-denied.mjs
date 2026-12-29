import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,isAbsolute,join} from 'node:path'
import {button} from './home-check.mjs'
import {persistedDraft} from './win-accept-draft.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

/** 只比较本批对象的物理身份，不读取运行时、临时配置或程序正文。即使是同名重建也不认领。 */
function identity(file,directory=false){
  const info=lstatSync(file,{bigint:true})
  assert.ok(realpathSync.native(file)===file&&info.ino>0n)
  assert.ok(directory?info.isDirectory():info.isFile()&&info.nlink===1n)
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 核对本机隔离运行时及独占图片目录。此处不选择目标，配置仅由原问答宿主按正常路径解析。 */
function scenario({mode,runtime,output}){
  assert.ok(['qdenied','qversion','qscope'].includes(mode)&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(['stage','installed'].includes(process.env.BANDI_WIN_ACCEPTANCE))
  assert.ok(typeof runtime==='string'&&runtime===process.env.BANDI_CODEX_RUNTIME)
  const {home,scratch,binary,cli}=JSON.parse(runtime)
  assert.ok(isAbsolute(home)&&isAbsolute(scratch)&&home!==scratch)
  assert.ok(/^bandi-drift-[a-z0-9_]{8}$/.test(basename(home))&&/^bandi-questions-[a-z0-9_]{8}$/.test(basename(scratch)))
  // 版本组只接受本批新增的独占副本。各组都要在主控新建的空工作区第一次签发，不能以旧库冒充保稿。
  const version=mode==='qversion'
  if(version){
    assert.ok(cli===join(home,'fixture-cli'))
    assert.ok(binary===join(cli,'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'))
  }
  assert.ok(output===join(tmpdir(),'shots')&&readdirSync(output).length===0)
  for(const marker of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(tmpdir(),marker),{throwIfNoEntry:false}))
  const stamp=()=>[identity(output,true),identity(home,true),identity(scratch,true),
    identity(join(home,'.codex'),true),identity(join(home,'.codex','config.toml')),identity(binary)]
  const initial=stamp()
  // 按意图固定预期拒绝码，核验中断、身份变化或一般传输错误均不能冒充跨题阻断。
  const code=mode==='qscope'?'ANSWER_SCOPE':version?'UNVERIFIED':'CONFIG'
  return {output,files:[],code,unchanged:()=>assert.deepEqual(stamp(),initial),
    question:'虚构题号 DEN-'+randomBytes(6).toString('hex').toUpperCase()+'。只在本地核对，保留原稿。'}
}

/** 仅跨题组有两次本机合成收件。每次核验须有完整的数字回执，重开时比较同一原件，不把占位用量写进实测。 */
function scopeMeter(path){
  const id=identity(path)
  assert.ok(lstatSync(path).size<1024)
  const data=readFileSync(path,'utf8')
  assert.ok(data.endsWith('\n')&&identity(path)===id)
  // 限制每行字段和数值，不允许额外普通提问、错误响应或夹带正文。
  const rows=data.slice(0,-1).split('\n').map(line=>JSON.parse(line))
  assert.equal(rows.length,2)
  for(const row of rows){
    const {elapsedMs,requestBytes,responseBytes}=row
    assert.ok(Number.isSafeInteger(elapsedMs)&&elapsedMs>=0)
    // 这两个占位数由本机合成流明确给出，不能据此推断真实用量或成本。
    assert.ok([requestBytes,responseBytes].every(value=>Number.isSafeInteger(value)&&value>0))
    assert.deepEqual(row,{stage:'verify',op:'meter',status:200,elapsedMs,requestBytes,responseBytes,tokens:2})
  }
  return {id,data}
}

/** 首启绑定本次新库。桌面只认固定拒绝码，不可将未知拒绝改写成具体错误，独立宿主另作精确对照。 */
function bind(ui,example){
  const {root,profile,database}=ui
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  const denied=join(profile,'blocked.log'),meter=join(profile,'meter.jsonl')
  for(const file of [denied,meter])assert.ok(!lstatSync(file,{throwIfNoEntry:false}))
  const keys=()=>[identity(root,true),identity(profile,true),identity(database)]
  const original=keys()
  let first,measured
  return current=>{
    example.unchanged()
    assert.ok(current.profile===profile&&current.database===database&&current.root===root)
    assert.deepEqual(keys(),original)
    // 仅原生收到 P、A 后才会触发 ANSWER_SCOPE。配置和版本组始终要求收件为零。
    if(example.code==='ANSWER_SCOPE'){
      const actual=scopeMeter(meter)
      if(measured===undefined)measured=actual
      else assert.deepEqual(actual,measured)
    }else assert.ok(!lstatSync(meter,{throwIfNoEntry:false}))
    // 仅读本组一个固定错误码。本地拒绝后即使出现第二笔核验失败也不能记为无自动续发。
    const id=identity(denied)
    assert.ok(lstatSync(denied).size<32&&readFileSync(denied,'utf8')===example.code+'\n')
    if(first===undefined)first=id
    assert.ok(first===id&&identity(denied)===id)
  }
}

/** 只对原稿做本地核对，同时核实四项未验证、接收方和发送入口。原生拒绝或冷启都不能变成全局离线。 */
async function review(ui,example,status){
  const {page}=ui
  assert.ok(await ui.field('草稿').inputValue()===example.question)
  await button(page,'核对发送内容').click()
  const panel=page.getByRole('region',{name:'发送前核对'})
  await panel.waitFor()
  assert.ok(await panel.getByRole('group',{name:'本次消息'}).locator('p').textContent()===example.question)
  const text=await panel.innerText()
  for(const item of ['个人空间 · 资料 Bot · Codex','未发送','不含历史消息和记忆','仅可本地预览'])assert.ok(text.includes(item))
  // 缺少记忆隔离与目标证明时不能通过本地核对获得调用资格。禁止用没有渲染出页面冒充阻断。
  assert.deepEqual(await panel.locator(':scope > .pair b').allInnerTexts(),['身份与目标','资料范围','记忆隔离','问答权限'])
  assert.ok(text.includes('尚未验证新会话能排除其他范围的摘要和已撤销记忆'))
  assert.ok(await button(page,'确认发送').count()===0&&await button(page,'发送').isDisabled())
  assert.ok(await button(page,'验证第三方 Codex').isEnabled())
  assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:status})
  assert.deepEqual(await persistedDraft(ui,example.question),{draft:1,attempts:0,messages:0,runs:0,calls:0})
  return panel
}

/** 同一虚构题只点一次核验。原窗必须出现受限提示，且检查原配置和程序未变，不能靠超时、断管或替补账号交差。 */
async function reject(ui,example){
  const {page}=ui
  example.check=bind(ui,example)
  assert.ok(await ui.field('草稿').inputValue()==='')
  await ui.field('草稿').fill(example.question)
  const panel=await review(ui,example,'idle')
  // 验证本身不能投递用户问题，若意外通过也不点击发送或重试。
  await button(page,'验证第三方 Codex').click()
  await panel.waitFor({state:'detached'})
  const blocked=page.getByText('第三方 Codex 验证不可用，请核对本机配置。',{exact:true})
  await blocked.or(page.getByText('第三方 Codex 已验证',{exact:true})).waitFor({timeout:45000})
  assert.ok(await blocked.isVisible())
  example.check(ui)
}

/** 通过普通 desk 入口分别首次打开与同库冷启。第二次无客户端，只读核对后正常关闭，不写稿、不申请资格。 */
async function inspect(launch,runtime,example,first){
  const ui=await launch({mode:'desk',runtime})
  const width=first?1024:1280
  let watch
  try{
    watch=watchMainWindow(ui)
    ui.page.setDefaultTimeout(16000)
    await resize(ui,width)
    await button(ui.page,'主会话').click()
    await button(ui.page,'验证第三方 Codex').waitFor()
    if(!first)await reject(ui,example)
    else assert.ok(first.child!==ui.child&&first.app!==ui.app)
    // 只保留受限界面。随机题号、本机配置、位置和账号都不得出现在图片中。
    example.check(ui)
    await review(ui,example,first?'idle':'blocked')
    safeJson(await ui.page.locator('body').innerText())
    const mask=[ui.page.locator('.reference .small,.questionBody p,textarea[aria-label="草稿"]')]
    const bytes=await ui.page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
    const name=first?'T08-阻断后重开-1024.png':'T08-原窗阻断-1280.png'
    writeFileSync(join(example.output,name),bytes,{flag:'wx'})
    checkImage(join(example.output,name),width)
    example.files.push(name)
    watch.check()
    assert.deepEqual(ui.errors,[])
  }finally{watch?.end();await ui.app.close()}
  confirmTrialExit(ui.child)
  example.check(ui)
  return ui
}

/** 调用方只能选择配置、版本或跨题回包反例，不读取任何私人设置。实装与目录预检分别由外层校验归档。 */
export async function run({mode,launch,output,runtime}){
  const example=scenario({mode,output,runtime})
  const first=await inspect(launch,runtime,example)
  await inspect(launch,'{}',example,first)
  assert.deepEqual(readdirSync(output).sort(),[...example.files].sort())
  return {操作:'脚本代点',来源:'本机隔离反例',场景:'T08',原窗拒绝码:example.code,核验点击:1,
    原窗阻断:true,同库重开:1,原稿逐字相同:true,受理:0,新增主窗:0,截图:example.files}
}
