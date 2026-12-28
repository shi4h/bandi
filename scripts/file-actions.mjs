import assert from 'node:assert/strict'
import {appendFileSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs'
import {join,relative} from 'node:path'
import {button} from './home-check.mjs'

const filename='字段说明.md'

/** 从固定虚构文件取得对照，核实终端和 Git 操作没有改写基线、原件、未选样本及外部历史。只向调用方返回比对函数。 */
export function originalFiles(ui) {
  const {front,review,service,histories}=ui.paths
  const paths=[join(front,filename),join(review,filename),join(service,filename),...histories,
    join(ui.sample,'小程序','project.config.json')]
  if (ui.git) paths.push(join(front,'.git','index'),join(front,'.git','HEAD'))
  const before=paths.map(file=>readFileSync(file))
  return ()=>paths.every((path,index)=>readFileSync(path).equals(before[index]))
}

/** 用 ui 打开对应根的同名文件。核对版本标记与 expected，同时排除 excluded 匹配的其他原文，避免跨目录串用。 */
export async function content(ui,expected,excluded) {
  const {click,page}=ui
  await click(filename)
  const document=page.getByRole('region',{name:'文件预览'})
  await document.locator('pre').waitFor()
  const text=await document.innerText()
  assert.match(text,/版本 [a-f0-9]{10}/)
  assert.ok(text.includes(expected))
  assert.doesNotMatch(text,excluded)
}

/** 先核对宽窗收合和窄窗抽屉。待核对、未运行测试与真实分支不得由界面自动推定为某次工作结果。 */
async function details({page,width,click,shot}) {
  const narrow=width<=1120
  const panel=page.locator(narrow?'dialog.checkoutDetails':'aside.checkoutDetails')
  if (narrow) {
    await click('切换检出详情')
    assert.ok(await button(panel,'关闭检出详情').evaluate(node=>document.activeElement===node))
  }
  // 标签和值在同一行。按整行核对，以免把“未执行”误匹配到抽屉内另一个隐藏副本。
  await panel.locator('.pair').filter({hasText:/自动测试\s*未执行/}).waitFor()
  assert.equal(await panel.locator('.fileRoot').count(),3)
  assert.ok((await panel.innerText()).includes('未关联'))
  await shot(narrow?'窄屏检出抽屉':'核对检出位置')
  if (narrow) await page.keyboard.press('Escape')
  else await click('切换检出详情')
  await panel.waitFor({state:'hidden'})
  // Esc 只关闭本窗抽屉，焦点应回到来源，否则继续键入可能误送给另一控件。
  if (narrow) assert.ok(await button(page,'切换检出详情').evaluate(node=>document.activeElement===node))
  else await click('切换检出详情')
  return narrow?'窗内抽屉':'原栏收合'
}

/** 同一检出的普通层、嵌套边界、不可读文件和分层差异。脚本使用可见按钮，不能直接按内存标识拼出读取许可。 */
async function checkFront(ui) {
  const {page,click,shot}=ui
  const tree=page.locator('.fileTree')
  const list=await tree.innerText()
  assert.match(list,/子仓库/)
  assert.doesNotMatch(list,/外接|小程序|\.env|node_modules|\.git|示例密钥|说明\.md.*子仓库独立原文/s)
  assert.equal(await tree.locator('.fileRow:disabled').count(),ui.git?1:0)
  await content(ui,'前端甲原文',/服务乙原文|复核丙原文/)
  await shot('前端原文')
  // 验证浏览只前进一层，返回时没有残留子目录正文。二进制不能通过文本入口被解码。
  await click('src')
  await click('导出.ts')
  await page.locator('.fileDocument').getByText(/虚构字段导出/).waitFor()
  await shot('逐层查看')
  await click('上一级')
  await click('示例.dat')
  await page.locator('.fileDocument [role="alert"]').waitFor()
  assert.equal(await page.locator('.fileDocument pre').count(),0)
  await shot('二进制限制')
  if (!ui.git) return
  // 只有主仓真实就绪才允许使用两个层次的差异；新增、敏感、二进制三种情形独立核验。
  assert.match(await page.locator('[data-git=ready]').innerText(),/^main · [a-f0-9]{10}$/)
  await click('工作区变更')
  assert.equal(await tree.locator('.fileRow').count(),3)
  assert.ok((await tree.innerText()).includes('已暂存修改 · 未暂存修改'))
  await click('查看差异 '+filename)
  const patch=page.locator('.filePatch')
  await patch.getByText('未暂存',{exact:true}).waitFor()
  const layers=await patch.locator('pre').allTextContents()
  assert.equal(layers.length,2)
  assert.match(layers[0],/^\+# 前端甲原文 · 已暂存甲/m)
  assert.doesNotMatch(layers[0],/未暂存甲/)
  assert.match(layers[1],/^\+复核：未暂存甲/m)
  await shot('两层变更')
  await click('查看差异 补充说明.txt')
  await patch.getByText(/前端甲补充文本/).waitFor()
  await shot('未跟踪文本')
  await click('查看差异 示例.dat')
  await patch.getByText(/二进制/).waitFor()
  assert.equal(await patch.locator('pre').count(),0)
}

/** 复核与前端共享仓库，但分支和身份分别确认。服务目录没有仓库标记，仍然可以读取获准文件。 */
export async function compareFiles(ui) {
  const {page,select,shot,click}=ui
  await checkFront(ui)
  if (!ui.git) {
    assert.equal(await page.locator('[data-git=unavailable]').count(),1)
    await shot('工具不可用')
  }
  await select('服务')
  assert.equal(await page.locator('.fileDocument').count(),0)
  assert.equal(await page.locator('[data-git=none]').count(),1)
  await content(ui,'服务乙原文',/前端甲原文|复核丙原文/)
  await shot('无仓库服务')
  await select('复核')
  await content(ui,'复核丙原文',/服务乙原文|前端甲原文/)
  await shot('独立工作树原文')
  if (ui.git) {
    assert.match(await page.locator('[data-git=ready]').innerText(),/^review · [a-f0-9]{10}$/)
    await click('工作区变更')
    assert.equal(await page.locator('.fileTree .fileRow').count(),1)
    await click('查看差异 '+filename)
    await page.locator('.filePatch pre').waitFor()
    const text=await page.locator('.filePatch').innerText()
    assert.match(text,/复核丙原文/)
    assert.doesNotMatch(text,/前端甲原文|服务乙原文/)
    await shot('独立工作树差异')
  }
  const mode=await details(ui)
  await select('前端')
  return {已选:['前端','服务','复核'],从未勾选:'小程序',取消勾选再单独关联:'复核',同路径重叠提示:2,
    文件:filename,前端:ui.git?'main，已暂存和未暂存分别核对':'工具不可用，预览正常',
    服务:'无仓库，预览正常',复核:ui.git?'review，同仓独立检出，只有未暂存变更':'普通目录，预览正常',
    嵌套仓库:ui.git?'只标边界':'未核实',越界链接:'已排除',详情:mode,任务基线:'未关联',自动测试:'未执行'}
}

/** 只移动脚本刚建立的“服务”目录，原目录保留在本批样本内。独占建立同名替身，供即时及延迟两条失效路径共用。 */
export function replaceService({paths:{service},sample}) {
  const moved=join(sample,'服务原件')
  assert.equal(service,join(sample,'服务'))
  for (const path of [sample,service]) assert.equal(relative(realpathSync.native(path),path),'')
  assert.equal(lstatSync(moved,{throwIfNoEntry:false}),undefined)
  renameSync(service,moved)
  mkdirSync(service)
  writeFileSync(join(service,filename),'同名替身',{flag:'wx'})
  return moved
}

/** 仅在本次试验根内替换已由脚本建立的普通文件，与应用的只读操作分开。确认旧清单失效且刷新后新版本可核实。 */
export async function staleFiles(ui) {
  const {page,click,select,shot,paths:{front,service},sample}=ui
  const file=join(front,filename)
  for (const path of [sample,front,service,file]) assert.equal(relative(realpathSync.native(path),path),'')
  assert.equal(lstatSync(file).nlink,1)
  await content(ui,'前端甲原文',/外部修改/)
  const old=await page.locator('.fileName small').innerText()
  appendFileSync(file,'外部修改待重新核对\n')
  // 已打开的旧清单必须拒绝重新显示，原工作区变更的依据也不能用于打开新差异。
  await click(filename)
  await page.locator('.fileDocument [role="alert"]').waitFor()
  assert.equal(await page.locator('.fileDocument pre').count(),0)
  await shot('原文过期')
  await click('工作区变更')
  await click('查看差异 '+filename)
  await page.locator('.fileDocument [role="alert"]').waitFor()
  assert.equal(await page.locator('.filePatch').count(),0)
  await shot('差异过期')
  await click('刷新文件')
  await page.locator('[data-git=ready]').waitFor()
  await click('文件')
  await content(ui,'外部修改待重新核对',/复核丙原文/)
  assert.notEqual(await page.locator('.fileName small').innerText(),old)
  await shot('另核新版本')
  await select('服务')
  await content(ui,'服务乙原文',/同名替身/)
  // 真实移动只作用于本次创建的虚构目录，保留两份原件。不得把同名替身当作重新授权。
  const moved=replaceService(ui)
  await click('刷新文件')
  await page.locator('.fileChooser [role=alert]').waitFor()
  assert.equal(await button(page,'打开终端').isDisabled(),true)
  assert.doesNotMatch(await page.locator('main').innerText(),/同名替身|服务乙原文/)
  assert.match(readFileSync(join(moved,filename),'utf8'),/服务乙原文/)
  await shot('同名重建不可用')
  await click('返回项目')
  await click('刷新索引')
  await button(page,'查看服务的文件').waitFor()
  await page.waitForFunction(()=>document.querySelector('button[aria-label="查看服务的文件"]')?.disabled===true)
  await click('查看前端的文件')
  await page.locator('[data-git=ready]').waitFor()
  await content(ui,'前端甲原文',/同名替身/)
  return {外部修改:'原文和差异均拒绝旧版本，刷新后版本已变',同名重建:'旧根、索引、终端失效，原件保留',另一目录:'前端仍可打开'}
}
