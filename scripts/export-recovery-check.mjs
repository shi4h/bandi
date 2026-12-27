import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,lstatSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {inspectReport} from './export-check.mjs'

/** 仅允许独立快捷样本的首版及两个未使用的虚构目标。记下测试库身份，后续故障注入不得换库。 */
function fixture({root,profile,width,route},{path,other}) {
  assert.ok(width===1024&&route==='quick')
  assert.ok(dirname(root)===tmpdir()&&/^bandi-send-\w{6}$/.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&existsSync(join(root,'app','task-started')))
  const file=join(profile,'bandi-p1.sqlite')
  // 同名文件可能位于链接目录或指向另一份库，路径与身份同时核对。
  assert.ok(realpathSync(file)===join(realpathSync(tmpdir()),basename(root),'profile','bandi-p1.sqlite'))
  const info=lstatSync(file,{bigint:true})
  assert.ok(info.isFile()&&info.nlink===1n&&info.ino!==0n)
  const folder=dirname(path)
  // 仅使用外层为本轮新建的唯一目录，不允许已有文件或重定向目标。
  assert.ok(realpathSync.native(folder)===folder&&/^bandi-export-\w{6}$/.test(basename(folder)))
  assert.ok(dirname(other)===folder&&basename(path)==='本周工作进展-定稿.md'&&path!==other)
  assert.ok(!existsSync(path)&&!existsSync(other))
  return {file,profile,identity:String(info.dev)+'/'+String(info.ino)}
}

/** 目标仅由保存框替身返回一次。定位和打开文件均拦截计数，演练期间不能启动外部程序。 */
async function picker(app,path) {
  await app.evaluate(({dialog,shell},filePath)=>{
    const counts=globalThis.recoveryCalls={pick:0,reveal:0,open:0}
    shell.showItemInFolder=()=>{counts.reveal++}
    shell.openPath=async()=>{counts.open++;return '演练禁止打开文件'}
    // 验收不应调起选择器，拒绝非本版或再次选取。
    dialog.showSaveDialog=async(_window,options)=>{
      if (++counts.pick!==1||options.defaultPath!=='文档-v1.md'||!options.properties.includes('dontAddToRecent')||
          JSON.stringify(options.filters[0].extensions)!=='["md"]') throw Error('保存参数异常')
      return {canceled:false,filePath}
    }
  },path)
}

/** 通过界面明确验收首版，随后只预览本轮空目标。确认导出之前不得有文件或预留回执。 */
async function prepare(context,path,button) {
  const modal=context.page.getByRole('dialog',{name:'首版文档'})
  await modal.getByText('文档 v1 · 待验收').waitFor()
  await button(modal,'验收此版本').click()
  const check=modal.getByRole('region',{name:'验收核对'})
  assert.ok((await check.innerText()).includes('文档 v1 · 作者 资料 Bot · 交付负责人 资料 Bot'))
  await button(check,'确认验收').click()
  await modal.getByText('文档 v1 · 已验收').waitFor()
  const {counts,accepted,rows}=await inspectReport(context)
  assert.deepEqual(counts,[1,1,1,1,1,0])
  assert.ok(accepted?.version===1&&accepted.author==='research'&&!rows.length)
  // 验收正文取自确切版本及决定，校验三处原件编号和摘要。
  for (const fact of ['6 月 18 日','6 月 20 日','首轮核对','[1]','[2]','[3]','待核实'])
    assert.ok(accepted.body.includes(fact))
  assert.ok(createHash('sha256').update(accepted.body).digest('hex')===accepted.digest)
  assert.equal(await context.app.evaluate(()=>globalThis.recoveryCalls.pick),0)
  // 选择仅允许新建，预览阶段不触碰目标文件。
  await button(modal,'导出 Markdown').click()
  const preview=modal.getByRole('region',{name:'导出预览'})
  const text=await preview.textContent()
  for (const part of [path,'文档 v1','Markdown','UTF-8','新建文件']) assert.ok(text.includes(part))
  assert.ok(!existsSync(path)&&!(await inspectReport(context)).rows.length)
  return {modal,accepted,confirm:button(preview,'确认导出')}
}

/** 仅阻止原预留从待核实改成成功。临时故障须跨 SQLite 连接可见，核对结束前主动移除。 */
async function fault(app,owner,reviewId,install) {
  await app.evaluate(({app},{owner,reviewId,install})=>{
    const {file,profile,identity}=owner
    const fs=process.getBuiltinModule('node:fs')
    if (app.getPath('userData')!==profile||process.env.BANDI_REPORT_ROUTE!=='quick') throw Error('窗口归属异常')
    // 确认数据库仍是本轮临时目录内的同一文件。不得跟随链接、重建空库或在其他连接上试错。
    const info=fs.lstatSync(file,{bigint:true})
    if (!info.isFile()||info.nlink!==1n||String(info.dev)+'/'+String(info.ino)!==identity) throw Error('样本库已变化')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(file)
    try {
      // 只在唯一的首版验收决定与界面核对一致时注入，不能改变问答、任务、验收或实际文件写入。
      const rows=db.prepare('SELECT reviewId,version FROM document_acceptances').all()
      if (rows.length!==1||rows[0].reviewId!==reviewId||rows[0].version!==1) throw Error('首版验收不匹配')
      if (install) db.exec(`CREATE TRIGGER simulated_missing_receipt BEFORE UPDATE ON document_exports
        WHEN OLD.state='unknown' AND NEW.state='succeeded'
        BEGIN SELECT RAISE(ABORT,'模拟写后回执丢失'); END`)
      else db.exec('DROP TRIGGER simulated_missing_receipt')
    } finally {db.close()}
  },{owner,reviewId,install})
}

/** 导出进入未知后，正文和原决定继续可读。排除页面忙碌导致的暂时禁用及同内容被再次写入。 */
async function verify(context,targets,tools,{modal,accepted}) {
  const {button}=tools
  const record=modal.getByRole('region',{name:'验收记录'})
  await modal.getByText('文档 v1 · 已验收').waitFor()
  await record.getByText('任务已完成').waitFor()
  const pending=record.getByRole('status').filter({hasText:'导出结果待核实'})
  await pending.waitFor()
  // 当服务已查到这笔预留，应提供确切文件名和核对号，避免提示用户在重开后继续重复重开。
  if (await pending.getByText(basename(targets.path),{exact:true}).count()) assert.match(await pending.innerText(),/导出编号/)
  assert.ok(await button(modal,'查看最新版').isEnabled())
  assert.ok(await button(modal,'导出 Markdown').isDisabled())
  for (const name of ['验收此版本','编辑文档','退回修改','打开位置','确认导出','确认覆盖'])
    assert.equal(await button(modal,name).count(),0)
  // 独立回查同一份验收和唯一预留，禁止用预期字节数填充未取得的实际结果。
  const result=await inspectReport(context)
  assert.deepEqual(result.counts,[1,1,1,1,1,0])
  assert.deepEqual(result.accepted,accepted)
  assert.deepEqual(result.rows,[{action:'task.exportConfirm',state:'unknown',beforeDigest:null,
    beforeSize:0,afterDigest:null,afterSize:null}])
  // 对照实际 UTF-8 字节与文件身份，重开不能静默重选、改写或定位。
  assert.deepEqual(await context.app.evaluate(()=>globalThis.recoveryCalls),{pick:1,reveal:0,open:0})
  const {path,other}=targets
  const info=lstatSync(path,{bigint:true})
  assert.ok(info.isFile()&&info.nlink===1n&&!existsSync(other))
  assert.ok(readFileSync(path).equals(Buffer.from(accepted.body,'utf8')))
  return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs]
}

/** 只在第七组独立快捷样本运行。写后撤除故障，再经关闭重开和页面重载分别回查，不输出路径或标识。 */
export async function checkExportRecovery(context,targets,tools) {
  const {app,page}=context
  const owner=fixture(context,targets)
  const prior=await inspectReport(context)
  assert.deepEqual(prior.counts,[1,1,1,1,0,0])
  assert.ok(!prior.accepted&&!prior.rows.length)
  // 成功结清故障只覆盖用户确认写入这一段，恢复后仍须依靠持久化预留阻止二次写入。
  await picker(app,targets.path)
  const sample=await prepare(context,targets.path,tools.button)
  const {accepted,modal,confirm}=sample
  await fault(app,owner,accepted.reviewId,true)
  try {
    await confirm.click()
    await modal.getByRole('region',{name:'验收记录'}).getByRole('status').filter({hasText:'导出结果待核实'}).waitFor()
  } finally {await fault(app,owner,accepted.reviewId,false)}
  // 每轮均从原答复重新打开，重载后不依赖组件缓存。实际输出和原权限状态须保持一致。
  const written=await verify(context,targets,tools,sample)
  for (const reload of [false,true]) {
    await page.keyboard.press('Escape')
    await modal.waitFor({state:'hidden'})
    if (reload) await page.reload()
    await tools.button(page,'转为任务').click()
    assert.deepEqual(await verify(context,targets,tools,sample),written)
  }
  // 截图只取重载后的只读记录，不包含预览目录。
  const current=await modal.getByRole('region',{name:'验收记录'}).innerText()
  assert.ok(current.includes(basename(targets.path))&&current.includes('导出编号')&&!current.includes('请重新打开'))
  await tools.capture(context,'回执待核实')
  return {acceptedVersion:1,taskCount:1,attempts:1,versions:1,acceptedCount:1,memoryCount:0,
    markdownMatched:true,state:'unknown',receiptCount:1,reopened:true,reloaded:true,rewriteBlocked:true}
}
