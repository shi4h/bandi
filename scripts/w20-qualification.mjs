import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {usage} from './w20-window.mjs'
import {persistedDraft} from './win-accept-draft.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const name='周一例会.md',location='第 3 段'
const missing=['当前账号、客户端版本与模型目标未核实','尚未验证引擎只会收到本次选中的资料',
  '尚未验证新会话能排除其他范围的摘要和已撤销记忆','尚未在同一配置下验证原生只读、审批和宿主限制']

/** 锁定本批真实原件。保留盘号、文件号和创建时间在内存中比对，拒绝同名替换、目录重定向和硬链接。 */
function identity(path,file=true) {
  const info=lstatSync(path,{bigint:true})
  assert.ok(info.ino>0n&&realpathSync.native(path)===path&&(file?info.isFile()&&info.nlink===1n:info.isDirectory()))
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 首次签发与重开均使用本轮空目录。只读核对原库与图片目的地，原生选材也只允许指定样本。 */
export function bind(ui,output,selected) {
  const {root,profile,database}=ui
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  assert.ok(!existsSync(join(profile,'meter.jsonl')))
  const dirs=[root,profile,output],files=[database]
  if(selected){
    dirs.push(join(root,'虚构资料'))
    files.push(join(root,'虚构资料',name))
  }
  // 不将原件身份或本机位置放入回执。冷启虽由另一控制器签发，也必须接回原件。
  const stamp=()=>[...dirs.map(path=>identity(path,false)),...files.map(path=>identity(path))]
  const initial=stamp()
  return current=>{
    assert.ok(current.profile===profile&&current.database===database&&current.root===root)
    assert.ok(stamp().every((value,i)=>value===initial[i]))
  }
}

/** 验证后冻结四次真实核验的计量。过期或重开时哪怕只有新增验证或覆盖原件，也不能算无补发。 */
export function measure(profile) {
  const path=join(profile,'meter.jsonl'),stages=Array(4).fill('verify')
  const rows=usage(profile,stages),file=identity(path),bytes=readFileSync(path)
  return {rows,check(){
    assert.ok(identity(path)===file&&readFileSync(path).equals(bytes))
    assert.deepEqual(usage(profile,stages),rows)
  }}
}

/** 只从本批系统选框确认一份虚构原件，再在产品内选第三段。选框或原件异常不得转跑纯文字组。 */
export async function select(ui,pick) {
  const {page}=ui
  await button(page,'选择资料').click()
  await pick(ui)
  const dialog=page.getByRole('dialog',{name:'资料预览'})
  await dialog.waitFor()
  // 核对唯一原件和来源段落，不能代入整份文件或同名题意的其他片段。
  assert.deepEqual(await dialog.locator('.source b').allTextContents(),[name])
  const part=dialog.locator('.part').filter({has:page.getByText(location,{exact:true})})
  assert.ok(await part.locator('p').textContent()==='计划 6 月 18 日上线，周三再核对准备情况。')
  await part.getByText(location,{exact:true}).click()
  await button(dialog,'确认引用').click()
  await dialog.waitFor({state:'hidden'})
}

/** 选材、本人任职、本题原文和四项权限必须与本次核对一致。只观察确认按钮，所有路径均不允许点击。 */
async function review(ui,example,ready=false) {
  const {page}=ui,{question,selected}=example
  assert.ok(await ui.field('草稿').inputValue()===question)
  await button(page,'核对发送内容').click()
  const panel=page.getByRole('region',{name:'发送前核对'})
  await panel.waitFor()
  // 清单仍由真实服务解析授权原件后生成。缺证页也要覆盖相同修订，不能以空稿或损坏的来源证明阻断。
  assert.ok(await panel.getByRole('group',{name:'本次消息'}).locator('p').textContent()===question)
  const text=await panel.innerText()
  for(const item of ['个人空间 · 资料 Bot · Codex','未发送','不含历史消息和记忆'])assert.ok(text.includes(item))
  assert.deepEqual(await panel.locator('.reviewBox .pair .flex').allTextContents(),selected?[name+' · '+location]:[])
  // 已验证和未验证分别核实每条理由，防止只剩一条检查也被算成完整四证。
  assert.deepEqual(await panel.locator(':scope > .pair b').allInnerTexts(),['身份与目标','资料范围','记忆隔离','问答权限'])
  assert.deepEqual(await panel.locator(':scope > .pair .mute').allInnerTexts(),ready?Array(4).fill('当前配置已核实'):missing)
  if(ready){
    for(const item of ['本机已选第三方中转','禁止写入和执行命令','原生只读','未验证系统级目录与网络隔离','本次核对有效至'])assert.ok(text.includes(item))
    await button(panel,'确认发送').waitFor()
    assert.ok(await button(panel,'确认发送').isEnabled())
  }else{
    // 禁止把后台失联或收起面板当作资格失效。必须还有能用的本地核对和重新验证入口。
    assert.ok(text.includes('仅可本地预览')&&await panel.locator('.delivery').count()===0)
    assert.ok(await button(page,'确认发送').count()===0&&await button(page,'发送').isDisabled())
    assert.ok(await button(page,'验证第三方 Codex').isEnabled())
    assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'idle'})
  }
  return panel
}

/** 仅保存当前虚构页。覆盖本批模型别名、时间之外的身份标记与随机题号，拒绝任何可见路径或认证字段。 */
export async function shot(ui,example,width,label) {
  const {page}=ui,{output,files,check}=example
  check(ui)
  safeJson(await page.locator('body').innerText())
  // 核对页和侧栏各显示一次目标别名，侧栏还会带短版本。两处都遮蔽，核对结论与资料位置仍然可见。
  const mask=[page.locator('.delivery > div:nth-child(2),.reference .small,.questionBody p,textarea[aria-label="草稿"]')]
  const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  // 使用独占新文件，不能把早先的证据当成同一核对自然失效。
  const file='T08-'+label+'-'+width+'.png'
  writeFileSync(join(output,file),data,{flag:'wx'})
  checkImage(join(output,file),width)
  files.push(file)
}

/** 首次观察原面板消失即冻结两个时差。仅收整数毫秒，不接受附带身份、路径或正文的扩展字段。 */
export function deadlineSample(input) {
  const {remaining,elapsed,ended,expiresAt}=input
  assert.deepEqual(Object.keys(input).sort(),['elapsed','ended','expiresAt','remaining'])
  assert.ok(Object.values(input).every(Number.isSafeInteger))
  // 复合断言曾令选段组失败后无法定位是哪只钟提前。保留原判据，不以稍后宿主读数改判。
  assert.ok(remaining>0&&remaining<=120000&&elapsed>=0&&ended>0&&expiresAt>0)
  return Object.freeze({核对时剩余毫秒:remaining,自然等待毫秒:elapsed,墙钟差毫秒:ended-expiresAt,
    单调钟差毫秒:elapsed-remaining,墙钟符合:ended>=expiresAt,单调钟符合:elapsed+100>=remaining})
}

/** 在冻结判定后只读本次窗口，宿主回执只取固定枚举。旁证缺失时保留首次读数，不能令缺证批通过。 */
async function observeWithdrawal(ui,example,sample) {
  const {page}=ui
  example.check(ui)
  const probe=await page.evaluate(async()=>{
    // 同步采集按钮和页面提示，再取一次宿主状态。绝不点验证或确认，也不将页面内容带离渲染进程。
    const buttons=Array.from(document.querySelectorAll('button'))
    // 精确比对按钮名，避免把“确认发送”误识为普通发送入口。
    const buttonNamed=name=>buttons.find(el=>el.textContent.trim()===name)
    const surface={仍有确认:!!buttonNamed('确认发送'),可再验证:buttonNamed('验证第三方 Codex')?.disabled===false,
      发送禁用:buttonNamed('发送')?.disabled===true,仍显示已验证:document.body.innerText.includes('第三方 Codex 已验证')}
    // 仅作事后诊断。状态可能比脚本记录撤下时更晚，永远不得拿此状态替代撤下时点。
    const state=await window.bandi.codex('status').then(item=>item?.state,()=>undefined)
    return {...surface,事后宿主:['idle','ready','blocked','busy','checking'].includes(state)?state:'未知'}
  }).catch(()=>({事后宿主:'未知'}))
  // 先保留原判定再断言，成功与失败都仅独占写入本批空目录，不改原回执契约和同版构建。
  example.check(ui)
  writeFileSync(join(tmpdir(),'qualification-time.json'),safeJson({...sample,...probe}),{flag:'wx'})
  assert.ok(probe.事后宿主!=='未知')
}

/** 按当前宿主实际过期时刻等待同一核对自动撤下。先等页面自身计时，不读状态催促失效，不切换视图或修改时间。 */
async function expire(ui,example) {
  const {page}=ui
  const panel=await review(ui,example,true)
  const status=await page.evaluate(()=>window.bandi.codex('status'))
  const remaining=status.expiresAt-Date.now(),started=performance.now()
  assert.ok(status.state==='ready'&&Number.isSafeInteger(remaining)&&remaining>0&&remaining<=120000)
  // 同一份核对必须一直保留到期。窗口提前撤回、系统时钟跳变或后台失联不能视作正常到期。
  await shot(ui,example,1440,'待确认')
  assert.ok(await button(panel,'确认发送').isEnabled())
  await panel.waitFor({state:'detached',timeout:remaining+15000})
  const elapsed=Math.round(performance.now()-started),ended=Date.now()
  const sample=deadlineSample({remaining,elapsed,ended,expiresAt:status.expiresAt})
  await observeWithdrawal(ui,example,sample)
  assert.ok(ended>=status.expiresAt&&elapsed+100>=remaining)
  // 两处界面各有到期观察，谁先执行都必须撤下原号，不要求一定显示某一句提示。
  await button(page,'验证第三方 Codex').waitFor()
  assert.ok(!await page.getByText('第三方 Codex 已验证',{exact:true}).count())
  assert.ok(!await button(page,'确认发送').count()&&await button(page,'发送').isDisabled())
  return {验证时限毫秒:120000,核对时剩余毫秒:remaining,自然等待毫秒:elapsed}
}

/** 两次核查均按同一份已保存的虚构原稿重新预览，另查本库无历史、尝试和排队领取。 */
async function retained(ui,example,width,label) {
  await resize(ui,width)
  await review(ui,example)
  assert.deepEqual(await persistedDraft(ui,example.question),{draft:1,attempts:0,messages:0,runs:0,calls:0})
  await shot(ui,example,width,label)
  example.meter.check()
}

/** 单次启动须核实原生主窗、用户区和正常退出，任何一步失败均关闭本次窗口且不再签发下一次启动号。 */
async function windowRun(launch,runtime,work) {
  const ui=await launch({mode:'desk',runtime})
  let monitor
  try{
    monitor=watchMainWindow(ui)
    ui.page.setDefaultTimeout(16000)
    await button(ui.page,'主会话').click()
    await button(ui.page,'验证第三方 Codex').waitFor()
    await work(ui)
    assert.deepEqual(ui.errors,[])
    monitor.check()
  }finally{monitor?.end();await ui.app.close()}
  confirmTrialExit(ui.child)
  return ui
}

/** 安装版独立验收。由主控签发一次真实客户端环境，只点四道验证题，冷启改用空运行环境，返回数字与固定结论。 */
export async function run({launch,output,runtime,pick}) {
  assert.ok(process.env.BANDI_WIN_ACCEPTANCE==='installed'&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(typeof runtime==='string'&&runtime.length>0&&runtime!=='{}'&&(pick===undefined||typeof pick==='function'))
  assert.ok(output===join(tmpdir(),'shots')&&identity(output,false)&&readdirSync(output).length===0)
  for(const file of ['workspace-w20.json','.w20-created'])assert.ok(!existsSync(join(tmpdir(),file)))
  const question='虚构题号 QG-'+randomBytes(6).toString('hex').toUpperCase()+'。'+
    (pick?'例会计划在几月几日上线？':'松溪站有六盏灯，点亮两盏，剩余几盏未点亮？')
  const example={question,selected:!!pick,files:[],output}
  const first=await windowRun(launch,runtime,async ui=>{
    const {page}=ui
    example.check=bind(ui,output,example.selected)
    await resize(ui,1440)
    assert.ok(await ui.field('草稿').inputValue()==='')
    if(pick)await select(ui,pick)
    // 先在缺证状态按实际原稿核对，确认本机尚未触发任何请求，验证也不会发送本题或资料。
    await ui.field('草稿').fill(question)
    const before=await review(ui,example)
    assert.deepEqual(await persistedDraft(ui,question),{draft:1,attempts:0,messages:0,runs:0,calls:0})
    assert.ok(!existsSync(join(ui.profile,'meter.jsonl')))
    example.check(ui)
    // 只有这里点击一次验证。失败、超时或部分通过均不重试，也不尝试直接提交旧核对号。
    await button(page,'验证第三方 Codex').click()
    await before.waitFor({state:'detached'})
    const ready=page.getByText('第三方 Codex 已验证',{exact:true})
    await ready.or(page.getByText(/第三方 Codex 验证不可用/)).waitFor({timeout:165000})
    assert.ok(await ready.isVisible())
    example.meter=measure(ui.profile)
    example.time=await expire(ui,example)
    await retained(ui,example,1280,'到期保稿')
  })
  // 只有独立重开控制器，未配置客户端，不点验证，绝不重新填题或重新选择资料。
  example.check(first)
  example.meter.check()
  await windowRun(launch,'{}',async ui=>{
    assert.ok(ui.child!==first.child&&ui.app!==first.app)
    example.check(ui)
    await retained(ui,example,1024,'无客户端重开')
  })
  example.meter.check()
  const result={场景:'T08 同一核对自然过期',组别:pick?'虚构选区':'纯文字',资料段数:pick?1:0,
    ...example.time,实传:example.meter.rows,原预览自动失效:true,同库重开:1,原稿逐字相同:true,原资格复用:false,
    原题外发:0,受理:0,重开计量新增:0,新增主窗:0,截图:example.files}
  safeJson(result)
  return result
}
