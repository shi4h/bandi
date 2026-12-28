import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {facts} from './auth-proof.mjs'
import {locate,panel} from './auth-window.mjs'

/** 绑定唯一工作台弹出本机核对。用户看到的是固定虚构题，模型、账号、目录和凭据不经过窗口。 */
export async function confirmProposal(ui) {
  return ui.app.evaluate(async({BrowserWindow,dialog})=>{
    const [owner,...others]=BrowserWindow.getAllWindows()
    if (!owner||others.length) return false
    // 90 秒内本人只授权一次虚构提议。回车、关闭和超时默认取消，绝不延长服务原有管道时限。
    const {response}=await dialog.showMessageBox(owner,{
      type:'question',buttons:['取消','仅发送本题'],defaultId:0,cancelId:0,signal:AbortSignal.timeout(90000),
      title:'班底 · 虚构项目核对',message:'请小林用 Codex 提议调整导出表头？',
      detail:[
        '接收方为本机已选第三方中转。仅发送本轮随机题号、只读规则和两组虚构列名。',
        '原表头　姓名、电话、房间\n约定顺序　姓名、房间、电话',
        '只返回首行顺序和检查类别。不传目录、备注和历史。原生只读，未验证系统级隔离。',
        '本次请求可能计费。HTTP 明文可能暴露内容与认证。失联不重发。',
        '此窗口仅供临时试用，退出不保留。收到提议后请在 100 秒内分别决定本机写入和测试。'
      ].join('\n\n')
    })
    return response===1&&!owner.isDestroyed()
  })
}

/** 在原工作区定位唯一申请。只代为导航，写入、准备测试、允许或拒绝必须由本人在原面板操作。 */
export async function openProposal(ui) {
  await locate(ui)
  await panel(ui.page).open()
}

/** 仅读取新库中实际决定和操作回执，等待拒绝或测试结果。是否结算由服务再验原尝试和原件。 */
export async function waitForDecision(ui,expires) {
  while (!ui.page.isClosed()&&performance.now()<expires) {
    // 同窗候选使用双仓交付库，沿用单仓默认参数会在收到提议后误判断线。按本次夹具身份核验且不跨库回退。
    const {动作:actions}=await facts(ui,ui.projectDelivery===true)
    const [write,command]=actions
    assert.ok(actions.length<=2&&write?.类型==='写入')
    // 仅允许一笔原写入和可选的一笔测试。未申请测试、运行中或结果未知均不能按成功处理。
    if (write.状态==='已拒绝'&&!command) return 'stopped'
    if (write.状态==='成功'&&write.有回执&&command?.类型==='测试') {
      if (command.状态==='已拒绝') return 'stopped'
      if (command.状态==='成功'&&command.有回执&&command.退出码===0) return 'done'
    }
    // 读到意外或失效操作就关闭提议通道。此处不自动提出新申请、撤销原写入或再次启动测试。
    assert.ok(actions.every(row=>['待授权','已授权','已领取','成功'].includes(row.状态)))
    await delay(600)
  }
  throw Error('OUTCOME_UNKNOWN')
}

/** 手动窗口保留原退出核对。通道关闭后用户可继续查看结果，不由自动化代为确认退出。 */
export async function leaveProposal(app,outcome) {
  const child=app.process()
  if (child.exitCode!==null||child.signalCode!==null) return
  const exited=new Promise(resolve=>child.once('exit',resolve))
  // 即使窗口先关闭，也不能让提示失败覆盖原回执，或把失联解释为已停止。
  const message=outcome==='done'?'已核实本次写入和测试，独立复核未启动。':
    outcome==='stopped'?'本次操作已拒绝，原有写入保留。':
    outcome==='canceled'?'已取消，未发送本题。':'本次结果待核实，已关闭提议通道，不会补发。'
  await app.evaluate(async({BrowserWindow,dialog},message)=>{
    const owner=BrowserWindow.getAllWindows()[0]
    if (owner) await dialog.showMessageBox(owner,{message,buttons:['知道了'],title:'班底 · 虚构项目',
      detail:'可在原窗口查看本次记录。关闭本轮临时窗口后不保留数据。'})
  },message).catch(()=>{})
  await exited
}
