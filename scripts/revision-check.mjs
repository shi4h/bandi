import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {build} from 'esbuild'
import electron from 'electron'

const shots=resolve('docs/evidence/p1-revision')
const note='人工补充：日期确认后再更新周报。'
const conclusion='待核实：上线日期存在分歧，最终日期尚未确定。'

/** 独立测试副本在同一临时目录开第二个连接，只有明确标注的并发样本才追加第四版。 */
async function secondConnection({root,profile}) {
  assert.equal(profile,join(root,'profile'))
  const outfile=join(root,'revision.cjs')
  await build({entryPoints:['scripts/revision-fixture.ts'],platform:'node',target:'node24',bundle:true,outfile})
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,HOME:root,TEMP:root,TMP:root,
    APPDATA:root,USERPROFILE:root,LOCALAPPDATA:root,PATH:root,ELECTRON_RUN_AS_NODE:'1'}
  return mode=>execFileSync(electron,[outfile,mode],{env,cwd:root,windowsHide:true})
}

/** 逐档检查真实对话框与滚动区。后续周报演练同样检查布局，避免改写独立修订批次的证据。 */
async function capture({page,width,route},label) {
  const dialog=page.getByRole('dialog')
  assert.ok(await dialog.evaluate(el=>{
    const {top,bottom,left,right}=el.getBoundingClientRect()
    return left>=0&&top>=0&&bottom<=innerHeight&&right<=innerWidth&&
      [el,...el.querySelectorAll('.choices')].every(node=>node.scrollWidth<=node.clientWidth)
  }),'窗口或版本操作越界')
  if (!route) await page.screenshot({scale:'css',path:join(shots,label+'-'+width+'.png')})
}

/** 原版退回两条，追加与重做分别点击。选择器取消一次，避免把上一次原件授权误用成新许可。 */
async function resubmit(context,files,tools) {
  const {app,page,root,width,second}=context
  const {button,select}=tools
  const first=page.getByRole('dialog',{name:'首版文档'})
  await button(first,'退回修改').click()
  const send=button(first,'确认退回')
  assert.ok(await send.isDisabled())
  await first.getByLabel('修改意见 1').fill('单列待确认项')
  await first.getByLabel('必须解决 1').check()
  await button(first,'添加意见').click()
  await first.getByLabel('修改意见 2').fill('标明负责人')
  await capture(context,'退回')
  await send.click()
  // 退回只登记意见。额度不足时还不能发起重做，补足也不会立即执行。
  await button(first,'追加一次额度').click()
  const redo=button(first,'重选原件并重新交付')
  await redo.waitFor()
  assert.ok(!existsSync(join(root,'app','revision-started')))
  await select(app,[])
  await redo.click()
  await first.getByText(/未收到新版/).waitFor()
  assert.ok(!existsSync(join(root,'app','revision-started')))
  if (width===1280) second('fail')
  await select(app,[...files].reverse())
  await redo.click()
  if (width===1280) {
    // 候选只允许重试入库，服务故障不重复传输，也不显示半份交付。
    const retry=button(first,'重新保存新版')
    await retry.waitFor()
    await capture(context,'新版保存失败')
    second('recover')
    await retry.click()
  }
  await page.getByRole('dialog',{name:'文档预览'}).waitFor()
}

/** 逐条决定分开核对。没有证据的第二条不能判解决，用户可明确保留待确认。 */
async function decisions(context,button) {
  const {page}=context
  const dialog=page.getByRole('dialog')
  const opinions=dialog.getByRole('region',{name:'修改意见'})
  const rows=opinions.locator('details')
  assert.equal(await rows.count(),2)
  assert.equal(await opinions.locator('details[open]').count(),2)
  assert.ok((await rows.first().innerText()).includes(conclusion))
  assert.ok(await button(rows.last(),'确认已解决').isDisabled())
  assert.equal(await button(rows.first(),'保留待确认').count(),0)
  await button(rows.first(),'确认已解决').click()
  await opinions.getByText(/意见 01 · 已解决/).waitFor()
  assert.equal(await opinions.locator('details[open]').count(),1)
  await opinions.scrollIntoViewIfNeeded()
  await capture(context,'逐条核对')
  await button(rows.last(),'保留待确认').click()
  await opinions.getByText(/意见 02 · 已保留待确认/).waitFor()
  await button(dialog,'与父版比较').click()
  const diff=dialog.getByRole('region',{name:'父版比较'})
  await diff.waitFor()
  assert.ok((await diff.innerText()).includes(conclusion))
  await diff.scrollIntoViewIfNeeded()
  await capture(context,'比较')
  await button(dialog,'返回正文').click()
}

/** 独立修订用例删除第三处引用；周报验收仍需清单依据，人工补充时保留三处。两条路径均回看首版。 */
async function edit(context,files,{button,select}) {
  const {page,app,second}=context
  const modal=page.getByRole('dialog')
  const draft=modal.getByLabel('文档草稿')
  await button(modal,'编辑文档').click()
  const body=await draft.inputValue()
  // 只有专门的删减样本移除清单。周报交付条件要求用户最终能对照首轮核对进展。
  const base=context.route?body:body.split('\n').filter(line=>!line.endsWith('[3]')).join('\n')
  const revised=base+'\n'+note
  await draft.fill(revised)
  await button(modal,'另存新版').click()
  await modal.getByText('文档 v3 · 待验收').waitFor()
  await modal.getByText(note,{exact:true}).waitFor()
  assert.equal(await button(modal,'回查出处 3').count(),context.route?1:0)
  second('check')
  await capture(context,'人工版')
  // 比较必须覆盖本次人工补充，删减用例还须明确指出被移除的原选区编号。
  await button(modal,'与父版比较').click()
  const changes=modal.getByRole('region',{name:'父版比较'})
  await changes.waitFor()
  const diff=await changes.innerText()
  assert.ok(diff.includes(note))
  if (!context.route) assert.ok(diff.includes('[3]'))
  await button(modal,'返回正文').click()
  // 选择旧版不能退回或再修改，历史依据和归属仍保留。
  const picker=modal.getByLabel('文档版本')
  await picker.selectOption('1')
  await modal.getByText('文档 v1 · 历史版本').waitFor()
  assert.equal(await button(modal,'退回修改').count(),0)
  await select(app,[files[2]])
  await button(modal,'回查出处 3').click()
  await modal.getByLabel('原文片段').waitFor()
  await page.keyboard.press('Escape')
  await page.reload()
  await button(page,'转为任务').click()
  await modal.getByText('文档 v3 · 待验收').waitFor()
  assert.equal(await picker.inputValue(),'3')
  assert.ok((await modal.getByLabel('文档正文').innerText()).includes(note))
}

/** 另一连接发布新版，旧编辑框不能直接覆盖。主动查看并选择新基准后才能继续编辑。 */
async function conflict(context,button) {
  const {page,second}=context
  const modal=page.getByRole('dialog')
  await button(modal,'编辑文档').click()
  const draft=modal.getByLabel('文档草稿')
  const local=await draft.inputValue()+'\n当前窗口尚未保存的要求。'
  await draft.fill(local)
  second('other')
  await button(modal,'另存新版').click()
  await modal.getByText('文档状态已变化，请先查看最新版。').waitFor()
  assert.equal(await draft.inputValue(),local)
  await button(modal,'查看最新版').click()
  await modal.getByText('最新版 v4').waitFor()
  assert.equal(await draft.inputValue(),local)
  assert.equal(await button(modal,'另存新版').count(),0)
  await capture(context,'并发编辑')
  await button(modal,'基于新版继续编辑').click()
  assert.equal(await draft.inputValue(),local)
  assert.ok(await button(modal,'另存新版').isEnabled())
  await button(modal,'放弃草稿').click()
  await modal.getByText('文档 v4 · 待验收').waitFor()
}

/** 从真实首版窗口依次退回、重做、核对与人工另存，后续验收必须沿用这份任务和同一个新库。 */
export async function reviseReport(view,files,tools) {
  if (!view.route) mkdirSync(shots,{recursive:true})
  const context={...view,second:await secondConnection(view)}
  await resubmit(context,files,tools)
  await decisions(context,tools.button)
  await edit(context,files,tools)
  return context
}

/** 独立修订批次在最窄窗口额外验证并发编辑，不能把第四版混入后续三版验收的样本。 */
export async function checkRevision(view,files,tools) {
  const context=await reviseReport(view,files,tools)
  if (view.width===1024) await conflict(context,tools.button)
}
