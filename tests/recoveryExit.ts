import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {test} from 'node:test'
import type {BrowserWindow,MessageBoxSyncOptions} from 'electron'
import type {ExitDrafts} from '../shared/exit'
import {ExitWindow} from '../desktop/exitWindow'
import {exitPrompt} from '../desktop/exitPrompt'

const empty={reserved:0,running:0,stopping:0,queued:0,paused:0,unknown:0,
  decisions:0,approvals:0,operations:0,unknownOperations:0,exports:0}
const saved:ExitDrafts={personal:0,organization:0,plan:0,document:0,queue:0,decision:0,reply:0,submitting:0}

/** 模拟原生窗口接到关闭但尚未销毁的时段。由测试精确安排重复关闭的时机，无须抢实际系统的销毁时机。 */
function page(){
  const state={enabled:true,closed:0,ids:[] as string[]}
  const webContents=Object.assign(new EventEmitter(),{
    /** 只接收宿主生成的调查号，测试按号答复，不模拟任意页面调用。 */
    send(channel:string,id:string){
      assert.equal(channel,'inspect-drafts')
      state.ids.push(id)
    }
  })
  // close 到 closed 之间 isDestroyed 仍为假，用户仍有机会请求退出。
  const owner=Object.assign(new EventEmitter(),{webContents,isDestroyed:()=>false,
    setEnabled:(value:boolean)=>{state.enabled=value},close:()=>{state.closed++}})
  return {state,window:owner as unknown as BrowserWindow,webContents}
}

/** 仅用窗口事件和主进程公开入口观察决定。记录原生弹框时父窗能否接收取消，避免测试桩掩盖禁用父窗的问题。 */
function scenario(){
  const main=page(),other=page()
  const prompts:MessageBoxSyncOptions[]=[]
  const seen={reads:0,choice:0,parents:[] as boolean[],running:0}
  // 记录读取次数，防止重复退出引发多次确认。
  const host=new ExitWindow({primary:()=>main.window,terminals:()=>undefined,
    read:async()=>{seen.reads++;return {impact:{...empty,running:seen.running},unsettled:false}},
    dialog:{showMessageBoxSync:(...args:unknown[])=>{
      // 必须在弹框出现时检查父窗。若只看取消后的状态，会漏掉用户无法点击取消的情形。
      seen.parents.push((args[0]===main.window?main:other).state.enabled)
      prompts.push(args[1] as MessageBoxSyncOptions)
      return seen.choice
    }}})
  host.bind(main.window)
  /** 只回答本窗口最后收到的检查。允许传入畸形值以验证宿主始终拒绝正文和未知字段。 */
  function answer(target:ReturnType<typeof page>,raw:unknown=saved){
    const id=target.state.ids.at(-1)
    assert.ok(id)
    host.receive(target.window,id,raw)
  }
  return {main,other,host,prompts,seen,answer}
}

test('标题栏与退出应用都只核对一次工作，确认后重复请求不会再次关闭',async()=>{
  const {host,main,answer,seen,prompts}=scenario()
  seen.running=1
  seen.choice=1
  const first=host.request(main.window)
  answer(main)
  await first
  // 真实系统从关闭到销毁有间隔，这期间不能再次确认或停止终端。
  await host.request(main.window)
  assert.deepEqual([main.state.closed,seen.reads,prompts.length],[1,1,1])
  assert.match(prompts[0].detail!,/运行中 1/)
})

test('单窗退出合并编辑，拒绝外来答复与重复请求，取消后可继续编辑',async()=>{
  const {host,main,other,answer,seen,prompts}=scenario()
  const quit=host.request(main.window)
  assert.ok(!main.state.enabled)
  // 即便其他来源猜中原请求号，也不能以空清单覆盖当前页面的真实编辑。
  host.receive(other.window,main.state.ids[0],saved)
  await host.request(main.window)
  answer(main,{...saved,document:2,organization:1})
  answer(main)
  await quit
  // 草稿分类都在同一份提示中，默认取消后恢复工作台输入。
  assert.deepEqual([seen.reads,prompts.length,main.state.closed],[1,1,0])
  assert.match(prompts[0].detail!,/主窗口未保存 · 项目草稿 1，文档与意见 2/)
  assert.deepEqual(seen.parents,[true])
  assert.equal(prompts[0].defaultId,0)
  assert.equal(prompts[0].cancelId,0)
  assert.ok(main.state.enabled)
})

test('未知字段不交给原生提示，旧调查迟到也不能使下次静默关闭',async()=>{
  const {host,main,answer,prompts}=scenario()
  const first=host.request(main.window)
  // 计数均为零时额外夹带正文，整份申报应作废，不能当成空清单或将正文送进原生弹窗。
  answer(main,{...saved,body:'虚构的未保存正文'})
  await first
  assert.match(prompts[0].detail!,/无法核实/)
  assert.doesNotMatch(JSON.stringify(prompts),/虚构的未保存正文/)
  // 两次调查即使来自同一窗口也有独立编号。旧的空清单不能批准新一轮决定。
  const next=host.request(main.window)
  host.receive(main.window,main.state.ids[0],saved)
  answer(main,{...saved,queue:1})
  await next
  assert.match(prompts[1].detail!,/队列草稿 1/)
  assert.equal(main.state.closed,0)
})

test('原生关闭失败后恢复输入，重试必须重新核对未保存内容',async()=>{
  const {host,main,answer,seen,prompts}=scenario()
  const close=main.window.close
  main.window.close=()=>{throw Error('模拟关闭失败')}
  const first=host.request(main.window)
  answer(main)
  await first
  // 即使首轮没有编辑并已放行，原生错误后仍须允许用户继续编辑。
  assert.ok(main.state.enabled)
  assert.match(prompts[0].message,/未能完成退出核对/)
  main.window.close=close
  const next=host.request(main.window)
  answer(main,{...saved,organization:1})
  await next
  // 重试时按新稿件决定，默认取消不得丢掉这次新增的编辑。
  assert.equal(seen.reads,2)
  assert.match(prompts[1].detail!,/项目草稿 1/)
  assert.equal(main.state.closed,0)
})

test('调查期间主文档被替换时终止旧关闭，下一次由新页面重新申报',async()=>{
  const {host,main,answer,prompts}=scenario()
  const first=host.request(main.window)
  answer(main)
  // 故意在旧页已回答、关闭尚未生效时替换主文档。旧页的空清单不能证明新页没有编辑。
  main.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false})
  await first
  assert.equal(main.state.closed,0)
  assert.equal(main.state.enabled,true)
  // 同页定位和子框架不会替换编辑器，也就不能中断合法的退出决定。
  const next=host.request(main.window)
  main.webContents.emit('did-start-navigation',{isMainFrame:false,isSameDocument:false})
  main.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:true})
  answer(main,{...saved,reply:1})
  await next
  assert.match(prompts.at(-1)!.detail!,/任务回复 1/)
})

test('空清单可静默退出，服务失联或在途受理单独提示且不捏造未保存文字',()=>{
  const report={edits:saved,terminals:0,unsettled:false}
  // 窗口已确认没有草稿，但只有服务也明确返回空清单才能排除仍在执行的工作。
  assert.equal(exitPrompt({...report,impact:empty}),undefined)
  assert.match(exitPrompt(report)!.message,/未能核实/)
  // 用户已经提交但还未看到受理回执时，只提示核对原请求，不应声称会丢失编辑。
  const sent=exitPrompt({...report,impact:empty,edits:{...saved,submitting:1}})!
  assert.match(sent.detail!,/受理回执/)
  assert.doesNotMatch(sent.detail!,/未保存的文字/)
  assert.match(exitPrompt({...report,impact:empty,unsettled:true})!.detail!,/本机请求未返回/)
})

test('审批结果和个人导出不并入任务数，也不把已批准的命令当作执行完成',()=>{
  // 同一回合可以有多次操作，个人导出另有独立回执。分开设置三类数量，防止合并后重复计数。
  const impact={...empty,reserved:1,stopping:2,unknown:1,approvals:1,operations:2,unknownOperations:3,exports:1}
  const prompt=exitPrompt({edits:saved,terminals:0,unsettled:false,impact})!
  assert.match(prompt.message,/4 个任务回合.*6 项操作/)
  assert.match(prompt.detail!,/待授权 1，已批准待结果 2，待核实 3/)
  assert.match(prompt.detail!,/文档导出待核实 1/)
  assert.match(prompt.detail!,/许可失效/)
})
