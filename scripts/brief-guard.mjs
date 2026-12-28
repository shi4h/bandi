import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {observePlan} from './plan-observe.mjs'
import {evidence} from './brief-fixture.mjs'
import {row,choose,generate,order} from './brief-actions.mjs'

const a='养老服务平台',b='乙空项目',c='丙独立项目'
const count=['待决定数']

/** 暂缓特定项目的一条真实成功应答。只影响本轮演练进程，未挂起时不得报告完成故障复现。 */
async function hold({app},kind,scope){
  await app.evaluate((_,delay)=>{
    const trace=globalThis.briefProbe
    if(trace.release||trace.delay)throw Error('上一条应答尚未核对')
    trace.delay=delay
  },{kind,scope})
}

/** 等主进程实际收到应答再撤权，不用固定休眠猜测哪次请求正在处理。 */
async function held({app}){
  return app.evaluate(async()=>{
    const trace=globalThis.briefProbe,end=Date.now()+7000
    while(!trace.release&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,15))
    if(!trace.release||!trace.held)throw Error('未捕获指定应答')
    return trace.held
  })
}

/** 强制使用旧凭据复核一次。只返回本机错误码，旧卡字段和原始查询标识不写入证据。 */
async function replay(page,proof){
  const code=await page.evaluate(async proof=>{
    const requestId=crypto.randomUUID()
    const result=await window.organization({op:'brief',command:{kind:'verify',proof},requestId})
    if(result.brief||result.requestId!==requestId)throw Error('过期引用重新获得内容')
    return result.error
  },proof)
  assert.equal(code,'SCOPE_DENIED')
  return code
}

/** 让已完成的旧回执回到渲染进程，等两帧确认没有迟到重装。独立核对服务已撤销原权限。 */
async function release({page,app},proof){
  await app.evaluate(()=>globalThis.briefProbe.release())
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
  return replay(page,proof)
}

/** 只在两个已选项目内比对统计。保留真实请求分布及字段清单，证明初始总览未继续后台刷新。 */
async function coverage(ui){
  const {app,page,ids,shot}=ui
  await choose(page,[a,b],count)
  await app.evaluate(()=>{globalThis.briefProbe.events=[]})
  await generate(page,[a,b])
  assert.match(await row(page,a).innerText(),/1 项待决定/)
  assert.match(await row(page,b).innerText(),/0 项待决定/)
  await shot('甲一项乙零项')
  // 在刚取得的甲乙快照内定位原任务，页面仅可向服务提交甲的原步骤。
  await button(row(page,a),'查看原请求').click()
  await page.locator('main .taskSteps [data-work-id]').filter({hasText:'等待测试许可'}).waitFor()
  const log=await app.evaluate(()=>globalThis.briefProbe.events)
  const reads=log.filter(e=>e.kind==='read')
  assert.deepEqual(reads.map(e=>e.scope),[ids.care,ids.empty])
  assert.deepEqual(log.filter(e=>e.op==='visit'||e.kind==='locate').map(e=>e.scope),[ids.care,ids.care])
  assert.equal(log.filter(e=>e.scope===ids.other||e.op==='hub'||e.op==='inbox').length,0)
  assert.deepEqual(reads[0].item,['ref'])
  assert.deepEqual(reads[0].keys,['at','counts','fields','item','scopeId','stamp','state','todo','viewId'])
  await button(page,'返回简报').click()
  await row(page,a).waitFor()
  return {甲待决定:1,乙待决定:0,甲请求:1,乙请求:1,丙请求:0,回甲时全量查询:0,
    仅数目时卡字段:reads[0].keys,代表字段:reads[0].item}
}

/** 已选甲乙时先点甲原请求，待定位成功后撤掉甲再放行。旧回调不能抢走乙的视图或发起访问。 */
async function lateVisit(ui){
  const {app,page,ids,shot}=ui
  await app.evaluate(()=>{globalThis.briefProbe.events=[]})
  await hold(ui,'locate',ids.care)
  await button(row(page,a),'查看原请求').click()
  const proof=await held(ui)
  await button(row(page,a),'移除本次授权').click()
  await page.getByText('已移除本次授权。',{exact:true}).waitFor()
  const code=await release(ui,proof)
  assert.deepEqual(await order(page),[b])
  assert.equal(await app.evaluate(()=>globalThis.briefProbe.events.filter(e=>e.op==='visit').length),0)
  await shot('撤权后旧定位未跳转')
  return {撤权后:[b],旧定位引发跳转:0,旧引用:code}
}

/** 乙进入项目前在另一连接停用现任。丢弃跨进程的旧详情，回到原选择刷新后乙不得仍是完整零。 */
async function vacant(ui){
  const {app,page,ids,shot}=ui
  await choose(page,[a,b],count)
  await generate(page,[a,b])
  await hold(ui,'visit',ids.empty)
  await button(row(page,b),'进入项目').click()
  const proof=await held(ui)
  await evidence(ui,'vacant')
  // 送出和副窗变更相同的无正文消息。事件到达时主窗尚未收到目标 scope 的视图。
  await app.evaluate(({BrowserWindow},id)=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.webContents.send('org-change',id)
    win.webContents.send('inbox-change')
  },ids.empty)
  await button(page,'返回简报').waitFor()
  await release(ui,proof)
  await page.getByRole('alert').filter({hasText:'原请求已变化'}).waitFor()
  assert.equal(await page.locator('main .taskSteps,main .review').count(),0)
  await shot('换任期间旧详情拒收')
  await button(page,'返回简报').click()
  await page.getByRole('alert').filter({hasText:'简报已过期'}).waitFor()
  await generate(page,[a,b],true)
  const status=await row(page,b).innerText()
  assert.match(status,/未知/)
  assert.doesNotMatch(status,/0 项|进入项目|查看原请求/)
  await shot('乙零项转为未知')
  return {乙原状态:'完整可见，0 项',乙停用后:'未知',迟到旧详情:0}
}

/** 甲读完但未返回时换选乙。即使甲最后到达、主窗重载或重放凭据，旧内容和选项也不得恢复。 */
async function lateRead(ui){
  const {app,page,ids,shot}=ui
  await hold(ui,'read',ids.care)
  await button(page,'刷新简报').click()
  const proof=await held(ui)
  await choose(page,[b],count)
  await generate(page,[b])
  const code=await release(ui,proof)
  assert.deepEqual(await order(page),[b])
  assert.ok(!await page.getByRole('checkbox',{name:a,exact:true}).isChecked())
  await shot('甲迟到只留乙')
  // 取仍有效的乙印记，重载后须同样失效。先等新主会话就绪，避免在旧页完成核验。
  const live=await app.evaluate(()=>globalThis.briefProbe.proof)
  assert.equal(live.scopeId,ids.empty)
  await page.reload()
  await button(page,'去总览选择项目和字段').waitFor()
  const after=await replay(page,live)
  await button(page,'工作总览').click()
  await button(page,'项目简报').click()
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  assert.deepEqual(await order(page),[])
  assert.equal(await page.locator('.briefSelection input:checked').count(),0)
  await shot('重载后授权清空')
  return {换选后:[b],甲迟到重放:code,重载前有效乙重放:after,重载后默认勾选:0}
}

/** 混合意图沿用主会话拆分，每个项目各自待确认。丙换任后现任只能看到另一个独立决定。 */
export async function separate(ui){
  const {page,shot}=ui
  await button(page,'主会话').click()
  const message=a+'核对测试资料，'+c+'核对排班资料'
  await page.getByLabel('草稿',{exact:true}).fill(message)
  await button(page,'拆分任务').click()
  await button(page,'预览拆分').click()
  for(const [i,name] of [a,c].entries()){
    const selected=page.getByLabel('第'+(i+1)+'项范围').locator('option:checked')
    assert.ok((await selected.innerText()).includes(name))
  }
  const before=await observePlan(ui)
  await button(page,'生成独立草案').click()
  await page.getByText('2 份待确认',{exact:true}).waitFor()
  const after=await observePlan(ui)
  assert.deepEqual(after.drafts.filter(d=>d.status==='open').map(d=>d.scope),[a,c])
  assert.deepEqual(after.versions,before.versions)
  assert.equal(after.attempts,before.attempts)
  await page.getByLabel('草稿',{exact:true}).fill('')
  await shot('跨项目各自待确认')
  // 先从简报进入丙原草案。负责人变化时，原编辑器必须和旧卡一并撤下，不能继续开放确认。
  await button(page,'工作总览').click()
  await button(page,'项目简报').click()
  await choose(page,[c],count)
  await generate(page,[c])
  assert.match(await row(page,c).innerText(),/2 项待决定/)
  await button(row(page,c),'查看原请求').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  await editor.waitFor()
  assert.equal(await editor.getByLabel('任务目标',{exact:true}).inputValue(),c+'核对排班资料')
  await evidence(ui,'replace')
  await ui.app.evaluate(({BrowserWindow},id)=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.webContents.send('org-change',id)
    win.webContents.send('inbox-change')
  },ui.ids.other)
  await editor.waitFor({state:'detached'})
  await page.getByRole('alert').filter({hasText:'任职已变化'}).waitFor()
  assert.doesNotMatch(await page.locator('main').innerText(),/排班资料/)
  await shot('换任后撤下原编辑器')
  await button(page,'返回简报').click()
  await page.getByText(/简报已过期/).waitFor()
  // 继任没有参与原草案。只能取得另一个独立原决定，不能根据总量推断未知部分。
  await generate(page,[c],true)
  const text=await row(page,c).innerText()
  assert.match(text,/仅可见部分/)
  assert.match(text,/1 项待决定（待授权 1）/)
  assert.doesNotMatch(text,/待派发|排班资料|2 项/)
  await shot('丙换任后仅可见部分')
  return {独立草案:[a,c],新增派发:0,换任后旧编辑器:'已卸载',丙换任后:'仅可见部分，1 项待授权'}
}

/** 每个时序场景以上一步确实完成的选择为起点，禁止重置同一库或模拟按钮代替业务结果。 */
export async function guard(ui){
  return {范围:await coverage(ui),定位中撤权:await lateVisit(ui),访问中停任:await vacant(ui),查询中换选:await lateRead(ui)}
}
