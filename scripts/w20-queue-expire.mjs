import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {button} from './home-check.mjs'
import {seedEmptyProjects} from './queue-setup.mjs'
import {limits,open,task,verify} from './w20-delivery-read.mjs'
import {bind,measure} from './w20-qualification.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

import {expiryGuard} from './w20-expire-runtime.mjs'
import {queueExpiryProof,queueExpiryShots} from './w20-queue-expire-proof.mjs'

const names=queueExpiryShots['queue-expire'].split(' ')
const proofName='queue-expire-proof.json'

/** 通过原页的队列查询核实两项虚构任务的范围、名额、用量和原核验截止点。只读状态，不给页面投递或重验命令。 */
async function status(page,tasks){
  return page.evaluate(async tasks=>{
    /** 每次查询都需绑定当前请求号和本批两项原任务。令牌、题号及任何响应原文均不出页面。 */
    async function query(command){
      const requestId=crypto.randomUUID(),r=await window.organization({op:'queue',requestId,command})
      if(r.requestId!==requestId||r.error||!r.queue)throw Error('QUEUE_EXPIRE_REPLY')
      const {view}=r.queue
      if(view.simulated!==false||!view.reading||view.capacity!==1||view.occupied||view.groups.length!==2)
        throw Error('QUEUE_EXPIRE_SCOPE')
      for(const {id} of tasks){
        const g=view.groups.find(x=>x.taskId===id)
        if(g?.budget.limit!==1||g.budget.held||g.budget.used||g.rows.length!==1||g.rows[0].attempts!==0)
          throw Error('QUEUE_EXPIRE_ATTEMPT')
      }
      return r.queue
    }
    const {view}=await query({kind:'list'}),first=tasks[0]
    const row=view.groups.find(g=>g.taskId===first.id).rows[0]
    if(row.reading!=='preview'||row.engine!=='Codex')throw Error('QUEUE_EXPIRE_ROLE')
    const {reading}=await query({kind:'reading',itemId:row.itemId,token:row.token,decision:{action:'status'}})
    if(reading?.state==='blocked')return {state:'blocked'}
    if(!['ready','idle'].includes(reading?.state)||reading.question!==first.question)throw Error('QUEUE_EXPIRE_BODY')
    return reading.state==='ready'?{state:'ready',at:reading.expiresAt}:{state:'idle'}
  },tasks)
}

/** 截图只保留核对状态和按钮，遮挡两项题号及本地身份。异常时保留本批原始材料，禁止覆盖上轮图。 */
async function shot(work,index){
  const {ui,check,output}=work,{page}=ui
  check(ui)
  safeJson(await page.locator('body').innerText())
  const mask=[page.locator('textarea,input[type=text],span[title],.source>small,[data-reading-input],[data-reading-answer],.queueExcerpt')]
  const file=join(output,names[index]+'.png')
  writeFileSync(file,await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'}),{flag:'wx'})
  checkImage(file,index===2?1024:1280)
}

/** 静置旧面板至原四证过期。先看原按钮再读服务，防止刷新、点击或计时器替代产品自身的撤销表现。 */
async function observe(work,board){
  const {ui,tasks}=work,{page}=ui,{details,cards:[first]}=board
  await verify(board,first)
  const meter=measure(ui.profile),old=button(details,'只发送本步一次')
  const initial=await status(page,tasks),remaining=initial.at-Date.now(),started=performance.now()
  assert.ok(initial.state==='ready'&&Number.isSafeInteger(remaining)&&remaining>0&&remaining<=120000)
  await shot(work,0)
  assert.ok(await old.isEnabled())
  // 中途不切换视图、不改系统时间、不查询宿主。到期前应仍有操作，提前因故失联不能算主动失效。
  await sleep(Math.max(0,initial.at-Date.now()-2400))
  assert.ok(Date.now()<initial.at&&await old.isVisible()&&await old.isEnabled())
  await sleep(Math.max(0,initial.at-Date.now()+1800))
  const elapsed=Math.round(performance.now()-started)
  assert.ok(Date.now()>=initial.at&&elapsed>=remaining+1500&&elapsed<=remaining+30000)
  assert.ok(Math.abs(elapsed-(Date.now()-initial.at+remaining))<=1000)
  const stale=await old.isVisible()&&await old.isEnabled()
  const notice=await details.getByText('本次核验已到期，请重新核对。',{exact:true}).isVisible()
  await shot(work,1)
  // 无论是否失败，都要分别记录服务端和原窗口状态。旧票本身不离开验证进程，绝不试投。
  const current=await status(page,tasks)
  assert.ok(['blocked','idle'].includes(current.state))
  await button(details,'返回队列').click()
  await resize(ui,1024)
  await button(first.card,'核对只读步骤').click()
  const confirm=button(details,'仅验证本步 4 题')
  await confirm.waitFor()
  assert.ok(await confirm.isDisabled()&&await old.count()===0)
  assert.ok(await details.locator('[data-reading-input]').textContent()===first.question)
  assert.equal((await status(page,tasks)).state,'idle')
  await shot(work,2)
  meter.check()
  return {meter,proof:{原任务:2,验证:4,本题:0,尝试:0,用量新增:0,原位到期:notice,旧发送可点:stale,
    服务端已失效:true,重看未勾选:true,原文一致:true,初始剩余毫秒:remaining,实际等待毫秒:elapsed}}
}

/** 仅允许安装版本人工作区新题，启动前核实原根及实传运行时。返回真实验证计量，失败批只保留观察，不能计入归档。 */
export async function queueExpire({mode,launch,output,stage,runtime}){
  const guard=expiryGuard('queue-expire',{mode,stage,runtime,output})
  const ui=await launch({mode:'desk',runtime}),watch=watchMainWindow(ui),{page}=ui
  let result
  try{
    guard()
    assert.ok(ui.git===true&&ui.acceptance==='desk'&&!ui.project&&ui.projectDelivery===false)
    const check=bind(ui,output,false)
    page.setDefaultTimeout(12000)
    await resize(ui,1280)
    await seedEmptyProjects(page)
    const tasks=[await task(page,'A'),await task(page,'B')]
    assert.notEqual(tasks[0].id,tasks[1].id)
    const board=await open(page,tasks)
    await limits(board)
    result=await observe({ui,check,output,tasks},board)
    watch.check()
    assert.deepEqual(ui.errors,[])
  }finally{
    watch.end()
    await ui.app.close()
  }
  confirmTrialExit(ui.child)
  const {proof,meter}=result
  // 关闭后原件和用量仍须相符。按钮滞留时保留失败批，禁止把它提交给已通过的用量汇总。
  guard()
  meter.check()
  const data={操作:'脚本代点',来源:'真实第三方 Codex',结果:{...proof,实传:meter.rows,截图:names.map(n=>n+'.png')}}
  if(!proof.旧发送可点&&proof.原位到期)queueExpiryProof(mode,data,()=>{})
  writeFileSync(join(tmpdir(),proofName),safeJson(data),{flag:'wx'})
  if(proof.旧发送可点)throw Error('QUEUE_EXPIRE_STALE_ENABLED')
  if(!proof.原位到期)throw Error('QUEUE_EXPIRE_NO_NOTICE')
  return data
}
