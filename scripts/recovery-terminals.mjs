import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileRecorder,startFiles,setupPair,finishFiles} from './file-window.mjs'
import {start,marker,sample} from './file-terminal.mjs'
import {cancel} from './recovery-exit.mjs'

/** 向本轮独立构建 build 注入退出观察点。仅在原生退出回调写固定标记，不能把终止请求当成退出通知。 */
function terminationProbe(build){
  const point='this.finish(s,exitCode)'
  let injected=false
  // 仅替换内存中的终端实现。回调位置发生变化或出现多个匹配时立即失败，避免取错证据。
  build.onLoad({filter:/[\\/]desktop[\\/]manualTerminal\.ts$/},({path})=>{
    const code=readFileSync(path,'utf8')
    assert.equal(code.split(point).length,2)
    // 目标由可信宿主的本次隔离配置确定，既不读终端输出，也不取得机器上其他进程的标识。
    const record="appendExit(exitPath(this.owner.profile,'本轮终端回执.txt'),'退出\\n')"
    const imports="import {appendFileSync as appendExit} from 'node:fs'\nimport {join as exitPath} from 'node:path'\n"
    // 先让产品按原逻辑处理退出，再追加一条记录。构建若完全漏掉该模块也不能继续核验。
    injected=true
    return {loader:'ts',contents:imports+code.replace(point,point+'\n      '+record)}
  })
  build.onEnd(()=>assert.ok(injected))
}

/** 按 width 验证同项目两个绑定的手动进程。取消后分别检查输入，确认后返回原生退出记录数和 output 中的截图名。 */
export async function checkTerminals(width,output){
  const ui=await startFiles(width,true,[{name:'本轮终端结束观察',setup:terminationProbe}])
  const {page,app,profile,click,select}=ui
  const record=join(profile,'本轮终端回执.txt'),images=fileRecorder(ui,output)
  const dock=page.getByRole('region',{name:'手动终端',exact:true})
  const sessions=dock.getByLabel('终端会话',{exact:true})
  try{
    // 分别在两个绑定目录显式开进程，以不同标记区分切换标签和真正保留各自的原会话。
    await setupPair(ui)
    await click('文件与终端')
    await select('前端')
    await start({page,dock},'前端','first-open')
    // 切换文件目录不会改变第一个终端的初始位置，必须另开第二份会话。
    await select('服务')
    await start({page,dock},'服务','second-open')
    // 取消时连收起的一份输出也必须保留，不允许按当前标签或面板可见性漏计另一份。
    await click('收起终端')
    const prompt=await cancel(ui)
    assert.match(prompt.message,/2 个手动终端未结束/)
    assert.equal(prompt.defaultId,0)
    assert.equal(existsSync(record),false)
    // 取消后先看原标记再键入新标记。仅看见最后一屏无法证明进程还在接收输入。
    await click('展开终端')
    await marker(page,'second-open')
    await sample(page,'second-kept')
    // 通过会话标签核对先开的终端，避免在同一进程里连续输入两次冒充两个进程。
    await sessions.selectOption({label:'前端 · 运行中'})
    await marker(page,'first-open')
    await sample(page,'first-kept')
    // 保留两份会话的不同回显。截图只含固定提示和第一份终端的虚构输出，原路径被遮盖。
    assert.equal(await sessions.locator('option').count(),2)
    await images.shot('双终端取消后继续输入')
    assert.equal(existsSync(record),false)
    // 本轮只同意准确列出两个终端的结束请求。数量或按钮含义变化时返回取消，不扩大授权。
    await app.evaluate(({app,dialog},profile)=>{
      if(app.getPath('userData')!==profile) throw Error('终端不属于本轮窗口')
      dialog.showMessageBoxSync=(_,options)=>Number(options.message.includes('2 个手动终端')&&options.buttons[1]==='结束终端并关闭')
    },profile)
    // 实际应用退出后查验本次会话的两个原生通知。不能从窗口消失、回收超时或先前的启动数量推定成功。
    const closed=app.waitForEvent('close',{timeout:12000})
    await click('退出')
    await closed
    assert.equal(readFileSync(record,'utf8'),'退出\n退出\n')
    assert.deepEqual(ui.errors,[])
    // 先核对原始记录再返回数量。断言失败时也仅由夹具清理当前演练窗口。
    return {宽度:width,高度:900,提示:prompt,取消后已退出:0,原终端继续输入:2,确认后实际退出回执:2,截图:images.files}
  } finally{await finishFiles(ui)}
}
