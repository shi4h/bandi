import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {confirmTrialExit,watchMainWindow,resize} from './win-window.mjs'

/** 用同一工作区的两个独立控制器核实名义库和物理文件。禁止靠存活的闭包或 Playwright 输入恢复草稿。 */
function identity(ui) {
  const path=ui.database
  const stat=lstatSync(path,{bigint:true})
  assert.ok(stat.isFile()&&stat.nlink===1n&&realpathSync.native(path)===path)
  assert.equal(path,join(ui.root,'profile','bandi-p3-review.sqlite'))
  return [stat.dev,stat.ino,stat.birthtimeNs]
}

/** 只为本批独立工作区读取三个固定计数，拒绝预置任务、模拟执行、初次打开自动外发或重开继承外发资格。 */
async function inspect({app,database,profile},count) {
  const result=await app.evaluate(({app},{database,profile})=>{
    if(app.getPath('userData')!==profile)throw Error('SCOPE_DENIED')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      return ['attempts','local_tasks','queue_attempts','task_runs','chats']
        .map(name=>db.prepare('SELECT count(*) n FROM '+name).get().n)
    }finally{db.close()}
  },{database,profile})
  assert.deepEqual(result,[0,0,0,0,count])
  for(const item of ['meter.jsonl','context.json','memory.json'])assert.ok(!existsSync(join(profile,item)))
}

/** 用本人工作区入口保存虚构草稿。缺客户端时只核实不可发并继续保稿，原生选框留给本人直接使用。 */
export async function checkDesk(launch) {
  const first=await launch({mode:'desk',runtime:'{}'})
  const text='虚构草稿，列出市场活动的日期 '+randomBytes(4).toString('hex')
  const id=identity(first)
  const monitor=watchMainWindow(first)
  let count
  try{
    const {page}=first
    await resize(first,1280)
    await button(page,'主会话').click()
    await button(page,'新建对话').waitFor()
    assert.equal(await first.field('草稿').inputValue(),'')
    await first.field('草稿').fill(text)
    await page.getByText('草稿已同步',{exact:true}).waitFor()
    await button(page,'核对发送内容').click()
    const region=page.getByRole('region',{name:'发送前核对'})
    await region.waitFor()
    assert.equal(await button(region,'确认发送').count(),0)
    // 用本批空运行环境检查缺客户端。脚本没有真实账号或资料，无法在本次根中获得投递能力。
    await button(page,'验证第三方 Codex').click()
    await page.getByText(/第三方 Codex 验证不可用/).waitFor()
    assert.equal(await first.field('草稿').inputValue(),text)
    count=await first.app.evaluate(({app},database)=>{
      const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
      try{return db.prepare('SELECT count(*) n FROM chats').get().n}
      finally{db.close()}
    },first.database)
    await button(page,'新建对话').click()
    await page.waitForFunction(()=>document.querySelector('textarea[aria-label="草稿"]')?.value==='')
    await inspect(first,count+1)
    monitor.check()
  }finally{monitor.end();await first.app.close()}
  confirmTrialExit(first.child)
  // 第二次重新读独占登记，不调用 ui.reopen，不借用第一窗的工作区对象、凭据或本人旧输入。
  const next=await launch({mode:'desk',runtime:'{}'})
  const later=watchMainWindow(next)
  try{
    assert.deepEqual(identity(next),id)
    await resize(next,1024)
    await button(next.page,'主会话').click()
    await next.page.waitForFunction(value=>document.querySelector('textarea[aria-label="草稿"]')?.value===value,text)
    assert.equal(await next.field('草稿').inputValue(),text)
    await inspect(next,count+1)
    assert.equal(await next.page.getByText('第三方 Codex 已验证',{exact:true}).count(),0)
    later.check()
  }finally{later.end();await next.app.close()}
  confirmTrialExit(next.child)
  return {操作:'脚本代点',来源:'独立工作区入口',重建控制器:true,原库复用:true,新建对话:1,草稿逐字相同:true,
    任务:0,外发:0,原资格复用:false,主窗新增:0}
}
