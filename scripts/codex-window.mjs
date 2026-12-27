import {checkAnswerTask} from './check-answer-task.mjs'
import {checkAnswerMemory} from './check-answer-memory.mjs'
import {checkInterruption} from './check-interruption.mjs'
import {withSendWindow,prepareQuestion} from './send-smoke.mjs'
import {createInterface} from 'node:readline'
import {createServer} from 'node:net'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {writeFileSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'

// 只允许独立验收控制程序在内存传入本轮虚构题。此驱动不读取私人配置，也不实现真实中转。
const input=createInterface({input:process.stdin})[Symbol.asyncIterator]()
const pipe='bandi-'+randomBytes(16).toString('hex')
const shots=resolve('docs/evidence/p1-send')
let calls=0,answer,stage='准备'

/** 向上层控制程序交付实际窗口受理后的业务输入，不能在点击确认前请求或重复转交。 */
async function relay(socket,context) {
  const lines=createInterface({input:socket})[Symbol.asyncIterator]()
  const request=JSON.parse((await lines.next()).value)
  assert.equal(++calls,1)
  assert.deepEqual(request,context.expected)
  // 仅有控制进程可以读取标准管道，日志和结果不保存转发正文。
  process.stdout.write(JSON.stringify({request})+'\n')
  answer=JSON.parse((await input.next()).value)
  socket.end(JSON.stringify(answer))
}

/** 在新建目录制造两个准确的片段位置，邻段为未选择的随机标记。核对、发送、重载均走实窗。 */
async function exercise(window,context) {
  const {app,page,root}=window
  const {expected,model,profile}=context
  const files=['周一例会.md','周三评审.md'].map((name,i)=>{
    const path=join(root,name)
    const prior=Array.from({length:i?4:2},()=>randomBytes(12).toString('hex'))
    writeFileSync(path,[...prior,expected.excerpts[i].text].join('\n\n'),{flag:'wx'})
    return path
  })
  // 选择原始位置，禁止通过脚本替换窗口核对结果。
  stage='核对'
  const locations=['第 3 段','第 5 段']
  await page.getByRole('textbox',{name:'草稿'}).waitFor()
  const review=await prepareQuestion({app,page,files,locations,question:expected.question})
  const summary=await review.innerText()
  for (const value of [model,profile,'明文传输',...locations]) assert.ok(summary.includes(value))
  assert.equal(calls,0)
  stage='确认'
  await review.getByRole('button',{name:'确认发送',exact:true}).click()
  // 控制端只对脱敏后的回执作断言。原件位置必须与发送前一致，重载不得产生第二次转交。
  const article=page.locator('article')
  stage='等待回答'
  // 故障组必须显式出现待核实，不能将控制进程意外退出或服务超时误当作故障样本。
  const status=context.interrupt?'待核实':'已完成'
  await article.locator('.pill').filter({hasText:status}).waitFor({timeout:100000})
  if (context.interrupt) {
    stage='中断回查'
    assert.equal(calls,1)
    assert.equal(typeof answer?.partial,'string')
    return checkInterruption(window,answer.partial,context.capture)
  }
  for (const reload of [false,true]) {
    if (reload) await page.reload()
    stage=reload?'重载':'回答'
    await article.locator('.msg').waitFor()
    assert.equal(await article.count(),1)
    assert.equal(await article.locator('.msg').textContent(),answer.text)
    assert.equal(await page.getByRole('textbox',{name:'草稿'}).inputValue(),'')
    assert.deepEqual(await article.locator('.citation').allInnerTexts(),['周一例会.md · 第 3 段','周三评审.md · 第 5 段'])
  }
  // 只保存本次验收的虚构资料。离线演练不能产出真实问答截图。
  if (context.capture && !context.decisions) {
    mkdirSync(shots,{recursive:true})
    await page.screenshot({path:join(shots,'Codex-实问重载.png'),scale:'css'})
  }
  const result={calls,locations,reloaded:true,cleared:true,matches:true}
  if (context.decisions) {
    // 两个决定使用相同的已完成答复。执行完草案取消才打开记忆卡，以免窗口焦点和重载相互干扰。
    const target={...window,article,capture:context.capture}
    stage='任务草案'
    result.task=await checkAnswerTask(target)
    stage='记忆提议'
    result.memory=await checkAnswerMemory(target)
  }
  assert.equal(calls,1)
  return result
}

/** 随机本机命名管道只为本次窗口开放。关闭时无论是否收到终态，都禁止继续接入。 */
async function run() {
  const context=JSON.parse((await input.next()).value)
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy())
    void relay(socket,context).catch(()=>socket.destroy())
  })
  server.listen('\\\\.\\pipe\\'+pipe)
  await once(server,'listening')
  try {
    const env={BANDI_WINDOW_PIPE:pipe,BANDI_WINDOW_CASE:JSON.stringify(context)}
    return await withSendWindow({providerPath:'scripts/codex-window-provider.ts',env},window=>exercise(window,context))
  } finally {server.close()}
}

// 断言失败只返回阶段，绝不向调用方日志输出报文、路径或认证信息。
try {process.stdout.write(JSON.stringify({window:await run()})+'\n')}
catch {process.stdout.write(JSON.stringify({blocked:stage,calls})+'\n')}
finally {process.stdin.destroy()}
