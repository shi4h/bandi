import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {basename,dirname,join,resolve} from 'node:path'
import {samples} from './samples.mjs'
import {prepareQuestion,withSendWindow} from './send-smoke.mjs'
import {reviseReport} from './revision-check.mjs'
import {checkExport,inspectReport} from './export-check.mjs'
import {checkExportRecovery} from './export-recovery-check.mjs'
import {checkExportMemory} from './export-memory-check.mjs'

const shots=resolve('docs/evidence/p1-export')
const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']

/** 明确限定当前卡片和可见按钮名，不能借相邻决定的同名控件答复。 */
function button(parent,name) {
  return parent.getByRole('button',{name,exact:true})
}

/** 仅对本轮临时目录中的虚构原件替代原生选择，保留真实的解析、读取和选区验证。 */
async function select(app,paths) {
  await app.evaluate(({dialog},filePaths)=>{
    dialog.showOpenDialog=async()=>({filePaths,canceled:!filePaths.length})
  },paths)
}

/** 同时检查弹窗边界、关键滚动区及可见按钮。两条路线分别留下自己的入口，其余重复状态只保留一份图。 */
async function capture({page,width,route},label) {
  const valid=await page.getByRole('dialog').evaluate(el=>{
    const box=el.getBoundingClientRect()
    if (box.left<0 || box.top<0 || box.right>innerWidth || box.bottom>innerHeight) return false
    // 长路径允许换行，禁止横向裁去路径尾部、正文或操作按钮。
    return [el,...el.querySelectorAll('.choices,.footer,.versionBar,.releaseRecord')].every(item=>
      item.scrollWidth<=item.clientWidth+1)
  })
  assert.ok(valid,'弹窗或关键信息超出可见范围：'+label)
  if (route==='quick'||label==='完整草案') await page.screenshot({scale:'css',path:join(shots,label+'-'+width+'.png')})
}

/** 问答使用同一份三处材料，答复确认两个日期有分歧。用户查看建议前后均不应写草案或派发。 */
async function question(context,files) {
  const {app,page}=context
  await page.getByLabel('本次引擎',{exact:true}).selectOption({label:'Codex'})
  const review=await prepareQuestion({app,page,question:'【模拟】两份记录对上线日期的说法一致吗？',files,locations})
  await button(review,'确认发送').click()
  const article=page.locator('article')
  await article.locator('.pill').filter({hasText:'已完成'}).waitFor()
  const answer=await article.locator('.msg').textContent()
  for (const text of ['6 月 18 日','6 月 20 日','首轮核对','最终日期待确认']) assert.ok(answer.includes(text))
  assert.equal(await article.locator('.citation').count(),3)
  // 仅在用户选择本条答复后显示提议；提议不能直接生成任务、计划、草案、验收或记忆。
  assert.deepEqual((await inspectReport(context)).counts,[0,0,0,0,0,0])
  await button(article,'转为任务').click()
  const modal=page.getByRole('dialog',{name:'单步任务草案'})
  await modal.getByText('快捷核对 · 未保存').waitFor()
  const summary=await modal.getByRole('region',{name:'任务摘要'}).innerText()
  for (const text of ['整理本周工作进展','资料 Bot','Codex','单列待确认项及出处',...locations])
    assert.ok(summary.includes(text),'快捷摘要缺少 '+text)
  assert.deepEqual((await inspectReport(context)).counts,[0,0,0,0,0,0])
  return modal
}

/** 快捷和完整草案使用两个全新目录。前者不填表，后者明确更改交付条件，模拟器会再次核对实际输入。 */
async function prepare(context,files) {
  const {app,page,route,root}=context
  const modal=await question(context,files)
  if (route==='quick') {
    assert.equal(await modal.getByLabel('任务目标').count(),0)
    await capture(context,'快捷提议')
  } else {
    await button(modal,'展开完整草案').click()
    assert.equal(await modal.getByLabel('任务目标').inputValue(),'整理本周工作进展')
    await modal.getByLabel('验收条件').fill('列出两个日期各自的出处、首轮核对进展及待确认项。')
    await capture(context,'完整草案')
    await button(modal,'核对草案').click()
  }
  // 快捷路线首次重选直接通过。完整表单另查取消不派发，两路均以逆序重选验证选区编号。
  const verify=button(modal,'重选并核实原件'),submit=button(modal,'确认并生成初稿')
  await verify.waitFor()
  assert.ok(await submit.isDisabled())
  if (route==='full') {
    await select(app,[])
    await verify.click()
    await modal.getByText('未核实原件，未生成初稿。').waitFor()
    assert.deepEqual((await inspectReport(context)).counts,[1,0,0,0,0,0])
  }
  await select(app,[...files].reverse())
  await verify.click()
  await modal.getByText('原件已核实').waitFor()
  assert.ok(!existsSync(join(root,'app','task-started')))
  // 同一轮连续点击不得二次受理，正式外部任务没有在这里获得许可。
  await submit.evaluate(node=>{node.click();node.click()})
  const first=page.getByRole('dialog',{name:'首版文档'})
  await first.waitFor()
  assert.deepEqual((await inspectReport(context)).counts,[1,1,1,1,0,0])
  const original=await first.getByLabel('文档正文').innerText()
  for (const fact of ['6 月 18 日','6 月 20 日','首轮核对','待核实']) assert.ok(original.includes(fact))
}

/** 在构建目录中另建全新目标目录，使预览截图避开真实用户主目录。退出时只清理本次约定的虚构文件。 */
function targets() {
  const base=realpathSync.native(resolve('dist'))
  assert.equal(dirname(base),realpathSync.native(resolve('.')))
  const folder=mkdtempSync(join(base,'bandi-export-'))
  const paths={path:join(folder,'本周工作进展-定稿.md'),other:join(folder,'本周工作进展-已有文件.md')}
  return {...paths,cleanup(){
    // 目录失去归属或出现额外文件时停止，不递归删除任何意外目录项。
    assert.ok(realpathSync.native(folder)===folder&&dirname(folder)===base&&/^bandi-export-\w{6}$/.test(basename(folder)))
    for (const file of Object.values(paths)) if (existsSync(file)) unlinkSync(file)
    rmdirSync(folder)
  }}
}

/** 每档宽度独立跑完整交付与记忆。导出只读本地样本，不接受命令行传入其他程序或现存资料。 */
async function exercise({width,route,recovery=false}) {
  const filesOut=targets()
  try {
    const config={providerPath:'scripts/task-fixture.ts',withTask:true,env:{BANDI_REPORT_ROUTE:route}}
    return await withSendWindow(config,async context=>{
      const {page,app,root}=context
      await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,930),width)
      const view={...context,width,route}
      await page.waitForFunction(w=>innerWidth===w,width)
      const files=samples(root).slice(0,3)
      await prepare(view,files)
      // 由原流程产生父子三版，禁止直接向库插入手工构造的验收或核对结论。
      const tools={button,select,capture}
      // 丢回执演练单独从首版验收开始，不改六份三版演练的任务记录和导出统计。
      if (recovery) return checkExportRecovery(view,filesOut,tools)
      await reviseReport(view,files,tools)
      const result=await checkExport(view,filesOut,tools)
      const memory=await checkExportMemory(view,button)
      return {width,route,...result,memory}
    })
  } finally {filesOut.cleanup()}
}

assert.equal(process.argv.length,2,'只接受本机固定的周报样本')
mkdirSync(shots,{recursive:true})
const results=[]
for (const route of ['quick','full']) for (const width of [1440,1280,1024]) {
  results.push(await exercise({width,route}))
  console.log(width+' 宽度'+(route==='quick'?'快捷摘要':'完整草案')+'通过，已核对指定版、冲突、失败恢复和记忆撤销。')
}
// 六份周报和独立丢回执演练都通过才更新汇总。不将路径、问答正文或原始标识写入报告。
const recovery=await exercise({route:'quick',width:1024,recovery:true})
console.log('独立首版已写后回执丢失，重开与重载均保留待核实且未覆盖。')
const file=join(shots,'核验结果.json')
writeFileSync(file,JSON.stringify({mode:'隔离模拟',results,recovery},null,2)+'\n')
assert.equal(JSON.parse(readFileSync(file,'utf8')).results.length,6)
