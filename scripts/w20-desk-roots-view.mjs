import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {content} from './file-actions.mjs'
import {captureSession,denied,restore} from './file-session.mjs'
import {location,marker,normalExit,sample} from './file-terminal.mjs'
import {pickParent} from './w20-picker.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {deskRootsShots} from './w20-desk-roots-proof.mjs'
import {selected,unselected} from './w20-desk-roots-ledger.mjs'

const names=deskRootsShots['desk-roots'].split(' ')

/** 仅允许本轮父根和既有临时终端的固定提示符。其他路径、账户标识或认证提示一旦出现，整帧不得落盘。 */
export function checkVisible(text,root){
  assert.ok(root&&typeof text==='string')
  const cleaned=text.replaceAll(root,'').replaceAll('FILE>','')
  assert.ok(!/W17-[0-9a-f]{16}|bandi-w20-|[a-z]:[\\/]|\\\\/i.test(cleaned))
  safeJson(cleaned)
}

/** 按阶段在本窗独占保存固定画幅。遮罩只作用于截图，目录名、文件标题、核对按钮和终端标记仍能辨认。 */
async function shot(work,index){
  const {ui:{page,root},files,guard,output}=work
  const width=[1440,1280,1280,1024,1024][index]
  guard()
  assert.ok(files.length===index&&await page.evaluate(width=>{
    const targets='.fileChooser,.fileTree,.fileRoot,.fileSplit,.fileName,.manualTools,dialog[open],dialog[open] .choices'
    return innerWidth===width&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(targets)]
      .every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
  },width))
  // 预览弹层位于原生顶层，单靠页面遮罩可能盖不到。额外以截图样式遮住选项、检出和初始位置的绝对路径。
  checkVisible(await page.locator('body').innerText(),root)
  const sensitive='.orgPick .small,.source>small,.checkoutLocation>span:first-child,.manualScreen textarea'
  const style=sensitive+'{color:transparent!important;background:#d9dbe6!important;text-shadow:none!important}'
  const bytes=await page.screenshot({scale:'css',style,mask:[page.getByText(root),page.locator(sensitive)],maskColor:'#d9dbe6'})
  // 核对后仍须是原件和原主窗。名称不由 UI 或路径生成，失败时保留已完成的现场。
  guard()
  const name=names[index]+'.png',file=join(output,name)
  writeFileSync(file,bytes,{flag:'wx'})
  checkImage(file,width)
  files.push(name)
}

/** 新建独立项目。第一次创建无目录对照，第二次留在原新建弹层等待唯一的一次系统目录选择。 */
async function openProject({click,page},name,owner){
  await click('AI 组织')
  await click('新建项目')
  const modal=page.getByRole('dialog',{name:'新建项目',exact:true})
  await modal.getByLabel('项目名称',{exact:true}).fill(name)
  await modal.getByLabel('专属 Bot 名称',{exact:true}).fill(owner)
  return modal
}

/** 只在本批已核准的原生选框选一次父根。逐行对照真实位置，未勾选两项在预览前后都不得自动加入。 */
async function choose(work,modal){
  const {ui,allow}=work
  work.guard()
  assert.ok(allow(ui.sample)&&work.picks===0)
  await pickParent(ui,()=>button(modal,'选择父目录').click())
  work.picks++
  // 只有返回指定父根且四个条目初始均未选择，才允许在应用内独立勾选前端和服务。
  const field=name=>modal.getByLabel(name,{exact:true})
  await field('前端').waitFor()
  for(const name of [...selected,...unselected]){
    const item=field(name),path=join(ui.sample,name)
    assert.ok(!await item.isChecked()&&await item.evaluate((node,p)=>node.closest('label')?.querySelector('.small')?.textContent===p,path))
  }
  work.guard()
  for(const name of selected){
    assert.ok(allow(join(ui.sample,name)))
    await field(name).check()
  }
  assert.ok(await button(modal,'创建并进入').isDisabled())
  await button(modal,'预览目录').click()
  await modal.getByText('已预览 2 个目录',{exact:true}).waitFor()
  // 目录索引只能来自勾选项，不能穿过虚构链接读到小程序，亦不能将同仓工作树算作主检出。
  const preview=modal.locator('.orgFolders .source')
  const sources=await preview.locator('small').allTextContents()
  const content=(await preview.allTextContents()).join('\n')
  assert.ok(await preview.count()===2&&selected.every(name=>sources.includes(join(ui.sample,name))))
  assert.ok(content.includes('package.json')&&content.includes('go.mod')&&!/小程序|复核|project\.config\.json|外接/.test(content))
  for(const name of unselected)assert.ok(!await field(name).isChecked())
  await modal.locator('.choices').evaluate(node=>node.scrollTop=node.scrollHeight)
  await shot(work,0)
}

/** 从产品入口创建两个独立项目，核对零目录没有终端能力，目录预览后才允许确认，其他项目始终没有绑定。 */
export async function createRoots(work){
  const {page,click}=work.ui
  work.step='EMPTY_PROJECT'
  const first=await openProject(work.ui,'零目录乙','小谭')
  await button(first,'创建并进入').click()
  await page.getByText('项目目录 · 0',{exact:true}).waitFor()
  await click('文件与终端')
  await page.getByText('项目还没有关联目录',{exact:true}).waitFor()
  assert.ok(await button(page,'打开终端').isDisabled())
  // 使用原生选框，而非 roots 专用入口预选目录；若取消或范围不明，就停在本步。
  work.step='PICK'
  const second=await openProject(work.ui,'导出服务甲','小林')
  await choose(work,second)
  work.step='CREATE'
  await button(second,'创建并进入').click()
  await page.getByText('项目目录 · 2',{exact:true}).waitFor()
}

/** 重开前后分别在同一项目核实负责人未获权。转到文件页后校验真实目录选项，不能以旧标签或预览代替。 */
export async function noGrants(work,cold){
  const {ui:{page,click},bindings}=work
  if(cold)await click('导出服务甲')
  await page.getByText('项目目录 · 2',{exact:true}).waitFor()
  await click('配置小林')
  const panel=page.getByRole('dialog',{name:'配置任职',exact:true})
  await panel.waitFor()
  const grants=panel.locator('.orgPick input')
  assert.ok(await grants.count()===2&&await grants.evaluateAll(nodes=>nodes.every(node=>!node.checked)))
  await button(panel,'取消').click()
  await panel.waitFor({state:'hidden'})
  // 首启及冷启读到的原号均须仍可用。无默认目录，用户指定之前不能打开终端。
  await click('文件与终端')
  const field=page.getByLabel('当前目录',{exact:true})
  await field.waitFor()
  assert.ok(await field.inputValue()===''&&await button(page,'打开终端').isDisabled())
  const rows=await field.locator('option:enabled').evaluateAll(nodes=>nodes.map(node=>[node.label,node.value]))
  assert.ok(rows.length===2&&bindings.roots.every(row=>rows.some(([name,id])=>name===row.alias&&id===row.id)))
  if(cold)await shot(work,4)
}

/** 逐仓核对实际目录、版本和同名正文，排除其他检出与外接链接。仅在首启记录每个仓库的截图。 */
async function browse(work,name,index){
  const {ui,fixture,bindings}=work,{page}=ui
  // 仅在控制器启动并核准真实窗口后加载文件面板工具；纯离线回执测试不依赖任何 Electron 入口。
  const {selectCheckout}=await import('./file-window.mjs')
  await selectCheckout(page,name)
  const origin=bindings.roots.find(row=>row.alias===name)
  assert.ok(await page.locator('#checkout-root').inputValue()===origin.id)
  assert.ok(await page.locator('.fileToolbar .checkoutPath').textContent()===join(ui.sample,name))
  // 只有同一检出的 Git 提交和正文同时满足才记入，切换不能携带上一个目录的预览结果。
  assert.ok(await page.locator('[data-git=ready]').innerText()==='main · '+fixture.heads[name].slice(0,10))
  assert.ok(!await page.locator('.fileDocument,.filePatch').count())
  assert.ok(!/小程序|外接|\.env|node_modules|\.git|project\.config\.json/.test(await page.locator('.fileTree').innerText()))
  if(name==='前端')await content(ui,'前端甲原文',/服务乙原文|复核丙原文/)
  else await content(ui,'服务乙原文',/前端甲原文|复核丙原文/)
  work.guard()
  if(index!==undefined)await shot(work,index)
}

/** 两个页面宽度下先后实读原件。冷启保持原绑定，不再选框，不重放终端命令。 */
export async function readBoth(work,cold){
  for(const [i,name] of selected.entries()){
    work.step=(cold?'COLD_':'READ_')+(i?'SERVICE':'FRONT')
    await browse(work,name,cold?undefined:i+1)
  }
  return selected.length
}

/** 在前端通过可见按钮开启真实终端，切仓及切项目后仍只允许原会话原位置。仅键入固定内置命令并主动正常退出。 */
export async function terminal(work){
  const {ui,bindings}=work,{page,click}=ui
  work.step='OPEN_TERMINAL'
  await browse(work,'前端')
  const dock=page.getByRole('region',{name:'手动终端',exact:true})
  const front=await captureSession({page,dock})
  assert.ok(front.scopeId===bindings.projects[1].id&&front.resourceId===bindings.roots.find(row=>row.alias==='前端').id)
  // 本窗文件已换到服务，命令行仍实际在前端。清除 cd 的路径回显，只留固定标记供切回后检查。
  work.step='SWITCH'
  await browse(work,'服务')
  await marker(page,'file-begin')
  await location(page,'前端')
  await sample(page,'kept-before')
  await click('零目录乙')
  await page.getByRole('heading',{name:'小谭 · 零目录乙',exact:true}).waitFor()
  await denied(page,front)
  await click('主会话')
  await page.locator('main .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await denied(page,front)
  // 从原导航重进同一项目。恢复检查先验证唯一在运行的原会话和旧输出，不能重键旧标记代替原回放。
  work.step='RETURN'
  await click('导出服务甲')
  await page.getByRole('heading',{name:'小林 · 导出服务甲',exact:true}).waitFor()
  await restore(ui,front,'kept-before')
  await browse(work,'服务')
  await work.resize(1024)
  work.step='ORIGIN'
  await location(page,'前端')
  await sample(page,'kept-after')
  await shot(work,3)
  // 退出须看见原会话的零退出码，关窗和面板收合均不计入该结论。
  work.step='END_TERMINAL'
  await normalExit(page)
  await click('主会话')
  await button(page,'拆分任务').waitFor()
}
