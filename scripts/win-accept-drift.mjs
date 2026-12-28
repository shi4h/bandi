import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,isAbsolute,join} from 'node:path'
import {finishFiles} from './file-window.mjs'
import {persistedDraft} from './win-accept-draft.mjs'
import {button,recorder} from './home-check.mjs'
import {prepareQuestion} from './send-smoke.mjs'
import {recipient} from './win-input.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

/** 只核对本轮新建的专用目录和文件身份。应用正常启动前拒绝个人目录、共享文件和路径重定向。 */
function fixture(runtime) {
  const {home,scratch}=JSON.parse(runtime)
  assert.ok(isAbsolute(home)&&isAbsolute(scratch)&&home!==scratch)
  assert.match(basename(home),/^bandi-drift-[a-z0-9_]{8}$/)
  assert.match(basename(scratch),/^bandi-questions-[a-z0-9_]{8}$/)
  const file=join(home,'.codex','config.toml')
  /** 不读配置。旧文件和替换件须长度一致、文件号不同，才可以认定是本轮预定的身份变更。 */
  return ()=>{
    assert.ok(realpathSync.native(file)===file&&realpathSync.native(scratch)===scratch)
    const info=lstatSync(file,{bigint:true})
    assert.ok(info.isFile()&&info.nlink===1n&&info.ino>0n&&info.size>0n)
    return {id:info.ino,size:info.size}
  }
}

/** 原进程和冷启后都要只读核实同一隔离数据库。稿件按本次随机标记查，不取其他消息正文。 */
async function ledger(ui,draft) {
  assert.ok(!existsSync(join(ui.profile,'meter.jsonl')))
  const counts=await persistedDraft(ui,draft)
  assert.deepEqual(counts,{draft:1,attempts:0,messages:0,runs:0,calls:0})
}

/** 仅主动点一次验证。新稿没有通过核对，不允许发送，首题是否真的到达另由本机监听器证明。 */
async function begin(ui,question) {
  const {page}=ui
  await resize(ui,1280)
  await button(page,'快捷进入对话').click()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await recipient(page)
  assert.equal(await ui.field('草稿').inputValue(),'')
  assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'idle'})
  const review=await prepareQuestion({...ui,question})
  // 使用原有缺证预览，不能直接调用验证接口或把本地草稿交给验证端。
  assert.equal(await button(review,'确认发送').count(),0)
  await button(page,'验证第三方 Codex').click()
  await review.waitFor({state:'detached'})
  await page.getByText(/正在验证第三方 Codex/).waitFor()
  assert.equal(await ui.field('草稿').inputValue(),question)
  assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'checking'})
}

/** 原稿必须能重新核对且不能发送，排除服务失联导致的通用不可用提示。冷启只核对原稿，不再点验证。 */
async function retained(ui,question,reopened) {
  const {page}=ui
  await recipient(page)
  const field=page.getByLabel('草稿',{exact:true})
  assert.equal(await field.inputValue(),question)
  await button(page,'核对发送内容').click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await review.waitFor()
  assert.equal(await review.locator('.questionBody p').textContent(),question)
  assert.match(await review.innerText(),/仅可本地预览/)
  assert.equal(await button(page,'确认发送').count(),0)
  assert.ok(await button(page,'发送').isDisabled())
  // 只在已知虚构稿与受限状态下留图，出现配置、认证、地址或系统位置直接拒绝。
  await ledger(ui,question)
  const text=await page.locator('body').innerText()
  assert.ok(!/https?:|[a-z]:[\\/]|config\.toml|bearer |authorization|gpt-\d|[a-f0-9]{64}/i.test(text))
  await recorder(page,1280,tmpdir(),'配置变化').shot(reopened?'同库重开':'验证阻断')
  await button(review,'关闭核对').click()
  await review.waitFor({state:'detached'})
  assert.equal(await field.inputValue(),question)
}

/** 等待真实首个验证投影，配置变更前后分别核对同一验证和文件。窗口必须仍在线直到 Python 观察到关断。 */
async function check(ui,control,stamp,question) {
  const initial=stamp()
  await begin(ui,question)
  control.write({checking:true})
  assert.deepEqual(await control.read(),{arrived:true})
  const status=()=>ui.page.evaluate(()=>window.bandi.codex('status'))
  assert.deepEqual(await status(),{state:'checking'})
  assert.deepEqual(stamp(),initial)
  control.write({waiting:true})
  assert.deepEqual(await control.read(),{replaced:true})
  const changed=stamp()
  assert.ok(changed.id!==initial.id&&changed.size===initial.size)
  // 宿主在查询时检查配置文件。监听器未作答，若仅凭超时或 HTTP 错误而失效，外层不会发回关闭证明。
  assert.deepEqual(await status(),{state:'blocked'})
  await ui.page.getByText('第三方 Codex 验证不可用，请核对本机配置。',{exact:true}).waitFor({timeout:5000})
  control.write({blocked:true})
  assert.deepEqual(await control.read(),{closed:true})
  await retained(ui,question,false)
  assert.deepEqual(await status(),{state:'blocked'})
  assert.deepEqual(stamp(),changed)
}

/** 用原件复核控制器签发的唯一重开许可，正常退出后检查同一文件、无资格继承、无自动重验和无补发。 */
async function reopen(ui,question) {
  const app=await ui.reopen()
  const child=app.process()
  try {
    const page=await app.firstWindow()
    const watch=watchMainWindow({app,page})
    try {
      await resize({app,page},1280)
      await button(page,'快捷进入对话').click()
      await page.getByLabel('草稿',{exact:true}).waitFor()
      await button(page,'验证第三方 Codex').waitFor()
      assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'idle'})
      await retained({...ui,app,page},question,true)
      watch.check()
    }finally{watch.end()}
  }finally{await finishFiles({app,profile:ui.profile})}
  confirmTrialExit(child)
}

/** 仅接受安装验收控制器的独立场景。已有工作台连接只读握手，禁止启动项目或从其他入口获取测试身份。 */
export async function drift({input,control,listen,launch}) {
  assert.deepEqual(input,{scenario:'drift'})
  const runtime=process.env.BANDI_CODEX_RUNTIME
  const stamp=fixture(runtime)
  stamp()
  const question='虚构草稿 A06-'+randomBytes(8).toString('hex')+'，仅核对配置变化。'
  const pipe=await listen()
  let ui,watch
  try {
    ui=await launch({mode:'bench',channel:pipe.project,runtime})
    watch=watchMainWindow(ui)
    const host=await pipe.connected
    assert.deepEqual(await host.read(),{hello:pipe.nonce})
    await check(ui,control,stamp,question)
    watch.check()
    assert.deepEqual(ui.errors,[])
  }finally{
    watch?.end()
    pipe.close()
    if(ui)await finishFiles(ui)
  }
  await reopen(ui,question)
  return {draft:true,reopened:true,attempts:0,calls:0,windows:1}
}
