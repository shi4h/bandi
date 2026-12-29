import assert from 'node:assert/strict'
import {choose,enterBrief,generate,order,row} from './brief-actions.mjs'
import {button} from './home-check.mjs'
import {controls} from './w20-lead-window.mjs'
import {authorise} from './w20-brief-user.mjs'

const a='养老服务平台',b='乙空项目',c='丙独立项目'
const week='内部周报',outside='外部合作',audit='月度核对',store='商城系统',vacant='内容周刊'
const names=[a,week,outside,audit,store,vacant],expected=[a,week,audit,store,outside,vacant]
const count=['待决定数'],all=[...count,'等待方','影响级别','等待时长','阻塞原因','最近截止时间']

/** 复用简报实窗夹具的按次授权。实装库独立核对真实交接，旧演练申请号不能替代审批原件。 */
async function compare({page,shot,size,click,inspect},before){
  await enterBrief({page})
  await shot('按次选择')
  await choose(page,names,['最近截止时间'])
  const byDate=[outside,week,a,audit,store,vacant]
  const dates=await generate(page,byDate)
  assert.doesNotMatch(dates,/项待决定|待验收|已等 |阻塞上线|等我|Bot 建议/)
  assert.match(await row(page,store).innerText(),/截止时间 未设置/)
  assert.match(await row(page,vacant).innerText(),/未知/)
  await shot('仅比较期限')
  await choose(page,names,['等待方','影响级别'])
  const byImpact=await generate(page,expected)
  assert.doesNotMatch(byImpact,/项待决定|待验收|已等 |截止时间/)
  assert.match(byImpact,/Bot 建议，未确认/)
  // 窄屏也只展示两项授权依据，关闭抽屉后焦点应归还原按钮。
  await size(1024)
  await click('切换详情')
  const panel=page.getByRole('dialog',{name:'查询边界'})
  await panel.waitFor()
  assert.equal(await panel.locator('ol li').count(),2)
  await shot('窄屏查询边界')
  await button(panel,'关闭详情').click()
  assert.ok(await button(page,'切换详情').evaluate(node=>node===document.activeElement))
  await choose(page,names,all)
  await generate(page,expected)
  // 时间值来自同批交接。较慢机器的首项可能已越过下一分钟，范围仍不得倒退或以其他项目的时间充数。
  assert.match(await row(page,a).innerText(),/1 项待决定（待验收 1）[\s\S]*等我.*阻塞上线.*已等 [23] 分钟/)
  assert.match(await row(page,week).innerText(),/1 项待决定（待验收 1）[\s\S]*已等 3 小时/)
  assert.match(await row(page,outside).innerText(),/0 项待决定[\s\S]*等外部.*已等 2 天/)
  assert.match(await row(page,audit).innerText(),/5 项待决定（待验收 5）/)
  assert.match(await row(page,store).innerText(),/AI 执行中.*Bot 建议，未确认.*未在等待/)
  assert.doesNotMatch(await row(page,vacant).innerText(),/0 项|进入项目|调整影响|查看原请求/)
  await shot('全选建议顺序')
  await row(page,vacant).scrollIntoViewIfNeeded()
  await shot('外部与空缺')
  await size(1280)
  await click('内部周报上移')
  const up=await order(page)
  assert.deepEqual(up,[week,a,...expected.slice(2)])
  await shot('手动上移')
  await click('内部周报下移')
  assert.deepEqual(await order(page),expected)
  await click('月度核对上移')
  await click('恢复建议顺序')
  assert.deepEqual(await order(page),expected)
  assert.deepEqual(inspect(),before)
  return {仅期限:byDate,等待与影响:expected,全选:expected,上移后:up,恢复后:expected}
}

/** 手调后定位同名任务的原步骤，离开再返回时保留选择和焦点。另一项目的外部依赖不算本人验收决定。 */
async function locate({page,click,shot,inspect},before){
  await click('内部周报上移')
  const previous=await order(page)
  for(const [name,title] of [[a,'等待测试验收'],[outside,'等待合作方确认']]){
    const line=row(page,name)
    await button(line,'查看原请求').click()
    const task=page.locator('main .taskSteps [data-work-id]').filter({hasText:title})
    await task.waitFor()
    await page.locator('main .top').getByText(name,{exact:true}).waitFor()
    assert.equal(await page.locator('main [data-task-id]').count(),1)
    assert.ok(await task.evaluate(el=>el===document.activeElement))
    assert.doesNotMatch(await page.locator('main').innerText(),/样本标记-(weekly|audit|store|empty|other)/)
    if(name===outside)await task.getByText('已记录外部依赖，等待外部确认。',{exact:true}).waitFor()
    await shot(name===a?'原项目交接':'同名任务外部依赖')
    await click('返回简报')
    await line.waitFor()
    assert.ok(await line.evaluate(el=>el===document.activeElement))
    assert.deepEqual(await order(page),previous)
  }
  // 只有确认才新增一条用户影响判断，排队、尝试、步骤、许可、记忆、聊天和截止记录都须保持。
  const line=row(page,store),dialog=page.getByRole('dialog',{name:'调整任务影响'})
  await button(line,'调整影响').click()
  await dialog.getByLabel('任务影响级别').selectOption('normal')
  await button(dialog,'取消').click()
  assert.deepEqual(inspect(),before)
  await button(line,'调整影响').click()
  await dialog.getByLabel('任务影响级别').selectOption('important')
  await shot('单独确认任务影响')
  await button(dialog,'确认影响').click()
  await line.getByText(/重要（用户已确认）/).waitFor()
  assert.deepEqual(inspect(),{...before,counts:{...before.counts,影响:before.counts.影响+1}})
}

/** 使用简报角色独有的主进程观察点暂缓一次已成功应答。必须捕获匹配范围才继续，避免靠固定休眠猜测时序。 */
async function hold({app},kind,scope,click){
  await app.evaluate((_,delay)=>{
    const trace=globalThis.briefProbe
    if(!trace||trace.delay||trace.release)throw Error('观察点不可用')
    trace.delay=delay
  },{kind,scope})
  await click()
  return app.evaluate(async()=>{
    const trace=globalThis.briefProbe,end=Date.now()+7000
    while(!trace.release&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,15))
    if(!trace.release||!trace.held)throw Error('未捕获应答')
    return trace.held
  })
}

/** 按旧印记执行只读鉴权。必须明确拒绝且不给卡片，凭据只在本轮脚本和主窗内使用。 */
async function replay(page,proof){
  assert.ok(await page.evaluate(async proof=>{
    const requestId=crypto.randomUUID()
    const out=await window.organization({op:'brief',command:{kind:'verify',proof},requestId})
    return out.requestId===requestId&&!out.brief&&out.error==='SCOPE_DENIED'
  },proof))
}

/** 晚到的原回执经原业务链传回窗口，两帧后核对旧定位没有夺回界面，旧引用也不能再次读到结果。 */
async function release({app,page},proof){
  await app.evaluate(()=>globalThis.briefProbe.release())
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))
  await replay(page,proof)
}

/** 只选甲乙时统计真实调用和字段。撤销甲的定位能力后才放回旧应答，不允许跨项目跳转或刷新未选项目。 */
async function coverage(ui){
  const {app,page,ids,shot,click}=ui
  await choose(page,[a,b],count)
  await app.evaluate(()=>{globalThis.briefProbe.events=[]})
  await generate(page,[a,b])
  assert.match(await row(page,a).innerText(),/1 项待决定（待验收 1）/)
  assert.match(await row(page,b).innerText(),/0 项待决定/)
  await shot('甲一项乙零项')
  const open=()=>button(row(page,a),'查看原请求').click()
  await open()
  await page.locator('main .taskSteps [data-work-id]').filter({hasText:'等待测试验收'}).waitFor()
  const log=await app.evaluate(()=>globalThis.briefProbe.events)
  const reads=log.filter(item=>item.kind==='read')
  assert.deepEqual(reads.map(item=>item.scope),[ids.care,ids.empty])
  assert.deepEqual(log.filter(item=>item.op==='visit'||item.kind==='locate').map(item=>item.scope),[ids.care,ids.care])
  assert.equal(log.filter(item=>item.scope===ids.other||item.op==='hub'||item.op==='inbox').length,0)
  assert.deepEqual(reads[0].item,['ref'])
  assert.deepEqual(reads[0].keys,['at','counts','fields','item','scopeId','stamp','state','todo','viewId'])
  await click('返回简报')
  await row(page,a).waitFor()
  await app.evaluate(()=>{globalThis.briefProbe.events=[]})
  const proof=await hold(ui,'locate',ids.care,open)
  await button(row(page,a),'移除本次授权').click()
  await page.getByText('已移除本次授权。',{exact:true}).waitFor()
  await release(ui,proof)
  assert.deepEqual(await order(page),[b])
  assert.equal(await app.evaluate(()=>globalThis.briefProbe.events.filter(e=>e.op==='visit').length),0)
  await shot('撤权后旧定位未跳转')
  return {甲读数:1,乙读数:1,丙请求:0,原卡字段:reads[0].keys,撤权后旧定位跳转:0}
}

/** 由另一连接先提交变动，再发送既有无正文通知。窗口须自行重查原授权，脚本不构造业务应答。 */
async function change({app,inspect},id,action){
  assert.equal(inspect(action),true)
  await app.evaluate(({BrowserWindow},scope)=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.webContents.send('org-change',scope)
    win.webContents.send('inbox-change')
  },id)
}

/** 乙进入项目途中失去现任，甲读数途中换选。任一迟到应答与主窗重载都不应恢复已经失效的查看能力。 */
async function delayed(ui){
  const {app,page,ids,shot,click}=ui
  await choose(page,[a,b],count)
  await generate(page,[a,b])
  const proof=await hold(ui,'visit',ids.empty,()=>button(row(page,b),'进入项目').click())
  await change(ui,ids.empty,'vacant')
  await button(page,'返回简报').waitFor()
  await release(ui,proof)
  await page.getByRole('alert').filter({hasText:'原请求已变化'}).waitFor()
  assert.equal(await page.locator('main .taskSteps,main .review').count(),0)
  await shot('退任期间拒收旧详情')
  await click('返回简报')
  await page.getByRole('alert').filter({hasText:'简报已过期'}).waitFor()
  await generate(page,[a,b],true)
  const status=await row(page,b).innerText()
  assert.match(status,/未知/)
  assert.doesNotMatch(status,/0 项|进入项目|查看原请求/)
  await shot('乙零项转为未知')
  const late=await hold(ui,'read',ids.care,()=>click('刷新简报'))
  await choose(page,[b],count)
  await generate(page,[b])
  await release(ui,late)
  assert.deepEqual(await order(page),[b])
  assert.ok(!await page.getByRole('checkbox',{name:a,exact:true}).isChecked())
  await shot('甲迟到只留乙')
  const previous=await app.evaluate(()=>globalThis.briefProbe.proof)
  assert.equal(previous.scopeId,ids.empty)
  await page.reload()
  await button(page,'去总览选择项目和字段').waitFor()
  await replay(page,previous)
  await click('工作总览')
  await click('项目简报')
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  assert.equal(await page.locator('.briefSelection input:checked').count(),0)
  assert.deepEqual(await order(page),[])
  await shot('重载后授权清空')
}

/** 跨项目拆单只建独立草案，进入丙原草案后换任，原编辑器必须撤下，现任仅能看独立可见的交接事项。 */
async function separate(ui){
  const {click,field,inspect,ids,page,shot}=ui
  await click('主会话')
  await field('草稿').fill(a+'核对测试资料，'+c+'核对排班资料')
  await click('拆分任务')
  await click('预览拆分')
  for(const [i,name] of [a,c].entries())
    assert.ok((await field('第'+(i+1)+'项范围').locator('option:checked').innerText()).includes(name))
  await click('生成独立草案')
  await page.getByText('2 份待确认',{exact:true}).waitFor()
  assert.deepEqual(inspect().drafts.filter(d=>d.status==='open').map(d=>d.scope),[a,c])
  await field('草稿').fill('')
  await shot('跨项目各自待确认')
  await click('工作总览')
  await click('项目简报')
  await choose(page,[c],count)
  await generate(page,[c])
  assert.match(await row(page,c).innerText(),/2 项待决定/)
  await button(row(page,c),'查看原请求').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  await editor.waitFor()
  assert.equal(await field('任务目标').inputValue(),c+'核对排班资料')
  await change(ui,ids.other,'replace')
  await editor.waitFor({state:'detached'})
  await page.getByRole('alert').filter({hasText:/任职已变化|项目已更新/}).waitFor()
  assert.doesNotMatch(await page.locator('main').innerText(),/排班资料/)
  await shot('换任撤下原编辑器')
  await click('返回简报')
  await page.getByText(/简报已过期/).waitFor()
  await generate(page,[c],true)
  const summary=await row(page,c).innerText()
  assert.match(summary,/仅可见部分/)
  assert.match(summary,/1 项待决定（待验收 1）/)
  assert.doesNotMatch(summary,/待派发|排班资料|2 项/)
  await shot('丙换任后仅可见部分')
}

/** 使用同一实装窗复核 T15。商城模拟是已有一条本地尝试，查询前后必须完全相同，不得将其称为外部实答。 */
export async function run(input){
  const ui=await controls(input,'brief'),{app,page,inspect,files}=ui
  assert.ok(await app.evaluate(()=>!!globalThis.briefProbe))
  const ids=inspect('seed'),work={...ui,ids}
  const before=inspect()
  assert.equal(before.counts.队列尝试,1)
  await page.reload()
  await button(page,a).waitFor()
  try{
    const compareResult=await compare(work,before)
    await locate(work,before)
    const range=await coverage(work)
    await delayed(work)
    const after=inspect()
    assert.deepEqual(after,{...before,counts:{...before.counts,影响:before.counts.影响+1}})
    await separate(work)
    const final=inspect()
    assert.equal(final.digest,before.digest)
    assert.deepEqual(final.counts,after.counts)
    // 旧样本核对结束才建立本人可从空项目重做的两份草案，保留既有八项目及换任的精确断言。
    const user=await authorise(work)
    assert.deepEqual(inspect().counts,final.counts)
    return {场景:'T15',范围:range,比较:compareResult,乙停任后:'未知',丙换任后:'仅可见一项待验收',
      独立草案:2,手调无副作用:true,重载后勾选:0,查询前:before.counts,查询后:after.counts,
      本人入口:user,说明:'核验待派发、待验收和外部交接，商城为本地模拟。待授权对照未验。',截图:files}
  }finally{
    await app.evaluate(()=>{globalThis.briefProbe.release?.()})
  }
}
