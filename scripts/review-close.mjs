import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {calls} from './auth-proof.mjs'
import {button} from './home-check.mjs'
import {reviewPanel} from './review-window.mjs'

// 仅在新建演练包内暂停一次真实 Git 输出的交还。固定标记不含参数、输出、目录或窗口身份。
const probe=`import {existsSync as observed,writeFileSync as note} from 'node:fs'
import {join as at} from 'node:path'
// 只在本包私有位置生成已约定的观察标记，不接受调用方提供路径。
function signal(name:string) {return at(process.argv[2],'交接观察-'+name)}
// 只跟踪从显式开始到本次答复的区间，不干扰之后主窗口重新准备同一版。
function watching() {
  return ['重载'].find(key=>observed(signal(key))&&!observed(signal(key+'答复')))
}
// 仅记录当前区间内实际发生的事件，绝不从计时器推断撤销或拒绝已送达。
function mark(label:string) {
  const key=watching()
  if (key) note(signal(key+label),'已观察',{flag:'wx'})
}
`

// 不替换 Git、核权方法或服务返回值。让服务仍能处理原生失效通知，超时直接失败，绝不制造成功回执。
const hold=`
      const key=watching()
      if (key&&args[0]==='ls-tree'&&args.at(-1)==='导出模板.csv') {
        mark('收到Git')
        for (let n=0;!observed(signal(key+'放行'));n++) {
          if (n>=300) throw Error('观察超时')
          await new Promise(resolve=>setTimeout(resolve,20))
        }
      }`

/** 仅在独立服务打包注入三个观察位置。原生通知、原回执和首次 Git 返回必须都发生，代码位置改变立即停止演练。 */
export function closeWitness() {
  const hooks=[
    ['bytes=stdout',hold],
    ['service.organization?.detachReview()',"\n    mark('撤销')"],
    // W17 将交接分成原生和本地两路，旧赋值表达式已失效。观察实际发回的答复，只统计本轮准备，不改动任何分支。
    ['process.parentPort.postMessage({seq,value:{requestId:intent.requestId,delivery}})',
      "\n    if (intent.command.op==='prepare') mark(delivery.error==='SCOPE_DENIED'?'答复':'异常')"]
  ]
  /** 通过编译期观察点隔离现有审批计数和普通应用，绝不向页面增加额外命令或控制开关。 */
  function setup(build) {
    const seen=new Set()
    build.onLoad({filter:/[\\/]desktop[\\/](?:checkoutGitRun|service)\.ts$/},({path})=>{
      let code=readFileSync(path,'utf8')
      for (const [point,addition] of hooks) {
        if (!code.includes(point)) continue
        assert.equal(code.split(point).length,2)
        seen.add(point)
        code=code.replace(point,point+addition)
      }
      return {contents:probe+code,loader:'ts'}
    })
    // 缺少任一位置时指出失效的是哪一项，不能减少观察点来绕开关窗时的迟到写入检查。
    build.onEnd(()=>{
      for(const [point] of hooks)assert.ok(seen.has(point),'交接演练缺少观察位置 '+point)
    })
  }
  return {name:'观察交接窗口离开',setup}
}

/** 只读主窗的原任务。相同的准备印记同时核实交付仍为空、审批依据没变且主窗的本次身份仍然有效。 */
async function stamp(page,target) {
  return page.evaluate(async target=>{
    const requestId=crypto.randomUUID()
    const result=await window.reviewDelivery({op:'read',requestId,target})
    const desk=result.desk
    if (result.requestId!==requestId||!desk?.stamp||desk.versions.length||desk.available.join()!=='prepare')
      throw Error('主窗原任务未处于首版准备前')
    return desk.stamp
  },target)
}

// 在原生工作台重载期间延迟实际取证回执，检查旧页身份已被撤销。
async function interrupt(ui,page,target) {
  const mode='重载'
  const view=reviewPanel(page,target)
  await view.open(0,undefined,'准备首版')
  const marker=name=>join(ui.profile,'交接观察-'+mode+name)
  /** 只观察原服务已写出的本次固定标记。答复必须明确拒绝，不能把无回包、超时当作成功阻断。 */
  async function wait(name) {
    for (let n=0;n<230;n++) {
      if (existsSync(marker('异常'))) throw Error('原窗口离开后服务未拒绝取证')
      if (existsSync(marker(name))) return
      await delay(20)
    }
    throw Error(mode+'未收到'+name+'记录')
  }
  writeFileSync(marker(''),'开始',{flag:'wx'})
  await button(view.dialog,'准备首版').click()
  await wait('收到Git')
  // 窗口层面的关闭或导航发生后，须先确认服务已收到该窗撤销，再让真实结果继续经过原来的验权。
  await page.reload()
  await wait('撤销')
  writeFileSync(marker('放行'),'继续',{flag:'wx'})
  await wait('答复')
  return {收到真实Git结果:true,服务收到原窗撤销:true,迟到结果:'拒绝'}
}

// 重载后主动选择原项目，旧凭据不能复用，准备失败也不能增加实际命令调用。
export async function closeFlow(ui,target) {
  const {app,page,profile,database}=ui
  assert.equal(database,join(profile,'bandi-p3-review.sqlite'))
  const old=await stamp(page,target)
  const reload=await interrupt(ui,page,target)
  // 原生窗口保留但页面已经替换，需重新核对交付身份。
  await button(page,'导出服务').click()
  assert.notEqual(await stamp(page,target),old)
  assert.equal(app.windows().length,1)
  assert.deepEqual(calls(ui),{写入:1,命令启动:1,命令正常退出:1})
  assert.deepEqual(ui.errors,[])
  return {重载:{...reload,首版未写入:true},原核对号失效:true}
}
