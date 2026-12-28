import assert from 'node:assert/strict'
import {button} from './home-check.mjs'

/** 只对已附着的界面文本框逐键输入本脚本固定的 cmd 内置指令。不会直接调用进程桥、粘贴或拼接目录参数。 */
async function type(page,command){
  await page.waitForFunction(()=>document.querySelector('.manualScreen textarea')?.readOnly===false)
  const input=page.getByLabel('手动终端输入',{exact:true})
  await input.focus()
  assert.ok(await input.evaluate(node=>document.activeElement===node))
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

/** 以命令行内置 exit 正常结束当前会话，等待退出码而非仅凭面板消失判断已退出。保留回显以验证后续撤销。 */
export async function normalExit(page){
  await type(page,'exit')
  await page.locator('.manualTools .pill').filter({hasText:'已结束（退出码 0）'}).waitFor()
}

/** 仅在页面内比对真实初始位置与 cd 的回显。窄屏下路径可跨多行，任何实际路径都不作为返回值或断言参数。 */
export async function location(page,name){
  await type(page,'cls')
  await type(page,'cd')
  await page.waitForFunction(name=>{
    const root=document.querySelector('.manualOrigin bdi')?.textContent
    const rows=document.querySelector('.manualScreen .xterm-rows')?.textContent
    if (!root?.endsWith('\\'+name)||!rows) return false
    // 提示符已换成固定标记，因此只可能匹配 cd 输出，不能拿启动时的提示符代替核对。
    return rows.replace(/\s/g,'').toLowerCase().includes(root.replace(/\s/g,'').toLowerCase())
  },name)
}

/** 以独立一行的输出证明执行过 echo。重新附着后只检查已有结果，不能再键入同样的指令冒充会话保留。 */
export async function marker(page,word){
  await page.waitForFunction(word=>Array.from(document.querySelectorAll('.manualScreen .xterm-rows>div'))
    .some(row=>row.textContent.trim()===word),word)
}

/** 清除带路径的定位回显。截图前只允许屏幕出现固定提示符、演练命令和虚构结果，路径标签另由调用方遮盖。 */
export async function sample(page,word){
  await type(page,'cls')
  await type(page,'echo '+word)
  await marker(page,word)
  await page.waitForFunction(word=>{
    const lines=Array.from(document.querySelectorAll('.manualScreen .xterm-rows>div'))
      .map(row=>row.textContent.replace(/\s/g,'')).filter(Boolean)
    // 必须看到本次命令之后的提示符，避免只检查到一帧尚未稳定的回显。
    const allowed=['FILE>','FILE>echo'+word,'echo'+word,word]
    return lines.at(-1)==='FILE>'&&lines.includes(word)&&lines.every(line=>allowed.includes(line))
  },word)
}

/** 只有点打开才创建进程。修改当前临时 cmd 的提示符只为截图脱敏，不改变目录、文件或系统配置。 */
export async function start({page,dock},name,word){
  await button(dock,'打开终端').click()
  await type(page,'prompt FILE$G')
  await location(page,name)
  await sample(page,word)
}

/** 主动收起并确认显示端已卸载，再重新展开核对原标记，防止只测试 CSS 隐藏或误启另一个进程。 */
async function fold({page,dock},word){
  await button(dock,'收起终端').click()
  await dock.locator('.manualScreen').waitFor({state:'detached'})
  await button(dock,'展开终端').click()
  await marker(page,word)
}

/** 确认只结束当前标签。等待真实退出通知，不能以弹窗关闭、正在结束或待核实替代退出完成。 */
async function finish({page,dock},name){
  await button(dock,'结束终端').click()
  const panel=page.getByRole('dialog',{name:'结束终端',exact:true})
  assert.ok(await panel.locator('bdi').evaluate((node,name)=>node.textContent.endsWith('\\'+name),name))
  await button(panel,'确认结束').click()
  await panel.waitFor({state:'hidden'})
  await page.waitForFunction(name=>{
    const option=document.querySelector('.manualTools option:checked')
    return option?.textContent.startsWith(name+' · 已结束')
  },name)
  assert.equal(await button(dock,'结束终端').count(),0)
}

/** 在同一文件工作台核对两个临时绑定根。调用方提供目录切换与脱敏截图，返回值仅包含固定中文结论。 */
export async function checkTerminal({page,select,shot}){
  const dock=page.getByRole('region',{name:'手动终端',exact:true})
  const ui={page,dock}
  const picker=dock.getByLabel('终端会话',{exact:true})
  assert.equal(await dock.locator('.manualScreen').count(),0)
  await start(ui,'前端','file-one')
  await shot('手动终端')
  // 文件改看服务端，原进程仍在前端目录。已收起的一份输出也应来自同一进程。
  await select('服务')
  await marker(page,'file-one')
  assert.equal(await picker.count(),0)
  await location(page,'前端')
  await sample(page,'file-kept')
  await fold(ui,'file-kept')
  // 先取消终止，再继续输入。切到另一目录启动之前必须能继续核对原会话。
  await button(dock,'结束终端').click()
  await button(page.getByRole('dialog',{name:'结束终端'}),'取消').click()
  await location(page,'前端')
  await sample(page,'file-cancelled')
  await shot('切换后原终端')
  // 显式为另一份绑定打开终端，两份会话独立保存初始位置和屏幕。切回原标签时不得出现另一份结果。
  await start(ui,'服务','file-two')
  assert.equal(await picker.locator('option').count(),2)
  await shot('双目录终端')
  await picker.selectOption({label:'前端 · 运行中'})
  await marker(page,'file-cancelled')
  assert.ok(await dock.locator('.xterm-rows').evaluate(node=>!node.textContent.includes('file-two')))
  // 提前结束第一份后再检查另一份的实际工作目录，防止按项目批量结束或把输入转发给旧进程。
  await finish(ui,'前端')
  await picker.selectOption({label:'服务 · 运行中'})
  await marker(page,'file-two')
  await location(page,'服务')
  await sample(page,'file-last')
  await finish(ui,'服务')
  await button(dock,'收起终端').click()
  await select('前端')
  assert.equal(await dock.locator('.manualScreen').count(),0)
  assert.equal(await picker.locator('option').filter({hasText:'已结束'}).count(),2)
  return {手动键入:'仅临时命令行内置命令',初始目录:['前端','服务'],文件切换后原终端:'前端',
    收起重开:'保留原输出',取消结束:'可继续键入',分开结束:'仍可操作另一份',已核实退出:2,最终面板:'收起'}
}
