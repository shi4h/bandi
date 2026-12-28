import assert from 'node:assert/strict'
import {windowEvidence} from './window-evidence.mjs'
import {join} from 'node:path'
import {startFiles,setupFiles,fileRecorder,finishFiles} from './file-window.mjs'
import {compareFiles,originalFiles,staleFiles} from './file-actions.mjs'
import {checkTerminal} from './file-terminal.mjs'

const preview=process.argv.includes('--preview')
const trial=preview?null:windowEvidence('核验结果')
const output=trial?.output

/** 只读本次隔离库的表名与计数。文件访问和手动输入都不能偷偷创建问答、执行、审批或持久化终端记录。 */
async function counts({app,profile,folder}) {
  return app.evaluate(({app},{profile,folder})=>{
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder) throw Error('临时包归属错误')
    const {join}=process.getBuiltinModule('node:path')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(join(profile,'bandi-p2.sqlite'),{readOnly:true})
    try {
      const count=name=>db.prepare('SELECT count(*) AS n FROM '+name).get().n
      const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
      return {关联目录:count('org_resources'),问答尝试:count('attempts'),任职目录授权:count('org_grants'),
        终端及文件查看专表:tables.filter(row=>/terminal|checkout/i.test(row.name)).length}
    } finally {db.close()}
  },{profile,folder})
}

/** 用户手动预览只准备虚构项目并打开文件页。绝不替用户启动终端、调用模型或使用演练包以外的目录。 */
async function waitForPreview({app,page,git,errors}) {
  assert.equal(await page.locator('.manualScreen').count(),0)
  assert.deepEqual(errors,[])
  console.log(git?'已打开虚构项目。前端与复核是同仓两份检出，服务是普通目录。':'已打开虚构项目。当前未启用 Git，可预览文本并使用手动终端。')
  console.log('手动终端以本机用户权限运行，请仅操作本次虚构资料。')
  if (!process.argv.includes('--check-preview')) await app.waitForEvent('close',{timeout:0})
}

/** 每个场景都启用不同的临时用户目录和真实主窗。只有实测模式手动模拟键入固定内置命令并检查两次退出。 */
async function run(width,noGit=false) {
  const ui=await startFiles(width,noGit)
  try {
    const {app,page,git,denied,errors}=ui
    await setupFiles(ui)
    if (preview) return await waitForPreview(ui)
    assert.equal(git,!noGit,'本次验收需先核实已安装的本机 Git')
    Object.assign(ui,fileRecorder(ui,output))
    const baseline=originalFiles(ui)
    const before=await counts(ui)
    const files=await compareFiles(ui)
    const terminal=await checkTerminal(ui)
    // 先比较只读操作，再由测试脚本制造外部变化，避免把两者混记成应用写入。
    const after=await counts(ui)
    assert.deepEqual(after,before)
    assert.deepEqual(after,{关联目录:3,问答尝试:0,任职目录授权:0,终端及文件查看专表:0})
    assert.ok(baseline(),'测试前后原件、未选样本、虚构外部历史或索引发生变化')
    const invalid=git?await staleFiles(ui):undefined
    assert.deepEqual(errors,[])
    assert.equal(app.windows().length,1)
    assert.equal(app.windows()[0],page)
    return {宽度:width,高度:900,主窗口数:1,本机Git:git,操作:'隔离虚构项目，真实 Windows 终端，仅固定内置命令',
      目录与文件:files,终端:terminal,未选样本与原件未写入:true,只读操作后:after,越权输入拒绝:denied.length,
      另行模拟外部变更:invalid,页面异常:errors.length,截图:ui.files}
  } finally {await finishFiles(ui)}
}

if (preview) await run(1280,process.argv.includes('--no-git'))
else {
  const results=[]
  for (const [width,noGit] of [[1440,false],[1280,false],[1024,false],[1280,true]]) {
    results.push(await run(width,noGit))
    console.log('FILE-01 目录、预览、工作树和终端通过',width,noGit?'无 Git':'本机 Git')
  }
  trial.finish(results,results)
}
