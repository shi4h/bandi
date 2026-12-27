import assert from 'node:assert/strict'
import {join} from 'node:path'
import {observePlan} from './plan-observe.mjs'

/** 局部按钮优先，避免主窗导航、原任务和决定卡同名时点到背景入口。 */
export function button(root,name){
  return root.getByRole('button',{name,exact:true})
}

/** 按实窗内容宽度和固定场景前缀记录。截图前核对当前范围没有横向溢出，不能通过裁切掩盖不可操作的按钮。 */
export function recorder(page,width,output,prefix='核验'){
  const files=[]
  /** label 仅使用固定场景名称，截图和记录里均不包含机器路径、账号或外部响应。 */
  async function shot(label){
    const errors=await page.evaluate(width=>{
      if(innerWidth!==width||innerHeight!==900)return ['窗口尺寸不符']
      const areas='.feed,.side,.inboxControls,.inboxItem,dialog[open],dialog[open] .choices,.queueItem,.queueCard,.planSummary'
      return [document.documentElement,...document.querySelectorAll(areas)]
        .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)
        .map(el=>[el.className,el.clientWidth,el.scrollWidth])
    },width)
    assert.deepEqual(errors,[],label)
    assert.equal(await page.locator('dialog[open] [role="alert"]').count(),0)
    const file=prefix+'-'+label+'-'+width+'.png'
    await page.screenshot({path:join(output,file),scale:'css'})
    files.push(file)
  }
  return {files,shot}
}

/** 等待列表完成本轮重查。只记录可见的种类与数量，工作编号、印记、原件和草稿均不写进验收档案。 */
export async function rows(page,count){
  try{
    await page.waitForFunction(count=>document.querySelector('.inboxResults[aria-busy=false]')&&
      document.querySelectorAll('[data-inbox-key]').length===count,count)
  }catch(error){
    // 仅保留固定界面状态便于区分空页、刷新及业务计数差异，不输出长正文、原件、编号或路径。
    const state=await page.evaluate(()=>({
      总览:!!document.querySelector('.inboxPage'),核对中:document.querySelector('.inboxResults')?.getAttribute('aria-busy'),
      项目:[...document.querySelectorAll('.inboxItem .pill')].map(el=>el.textContent),
      错误:!!document.querySelector('[role="alert"]'),决定:document.querySelector('dialog[open]')?.getAttribute('aria-label')
    }))
    console.error('总览未达到预期数量',count,state)
    throw error
  }
  const list=page.locator('[data-inbox-key]')
  assert.equal(new Set(await list.evaluateAll(nodes=>nodes.map(el=>el.dataset.inboxKey))).size,count)
  return list
}

/** 项目和 Bot 通过用户可见的选择器限定。读取当前印记仅供本轮核对，不用已有标题反查其他范围。 */
export async function narrow(page,scope,kind,bot){
  const field=label=>page.getByLabel(label,{exact:true})
  await field('工作范围').selectOption({label:scope})
  await field('事项类型').selectOption(kind)
  if(bot)await field('Bot').selectOption({label:bot})
  const line=await rows(page,1)
  assert.ok((await line.innerText()).includes(scope))
  return line
}

/** 从原任务和决定流水读出实际受理状态，沿用 PLAN 的只读脱敏夹具。任何额外启动都视为定位产生了副作用。 */
export async function facts(context){
  const {events,versions,attempts,calls}=await observePlan(context)
  assert.equal(calls,0)
  return {观察时间:new Date().toISOString(),分工版数:versions.length,原尝试总数:attempts,个人调用:calls,
    补充记录:events.filter(e=>e.scope==='B 订单'&&['已记录，等待接收','已纳入计划'].includes(e.label))}
}

/** 使用服务签发的原引用重读两次。无论已完成还是待处理，都不得因重复定位而生成另一个操作。 */
export async function sameLocation(page,ref,state){
  const pair=await page.evaluate(async ref=>{
    /** 每次只提交原印记和独立读取号，不伪造任务目标或版本。 */
    async function read(){
      const requestId=crypto.randomUUID()
      const result=await window.organization({op:'inbox',requestId,command:{kind:'locate',ref}})
      if(result.requestId!==requestId||!result.inbox?.location)throw Error('未核实原通知')
      return result.inbox.location
    }
    return [await read(),await read()]
  },ref)
  assert.deepEqual(pair[0],pair[1])
  assert.equal(pair[0].state,state)
  if(state!=='live')assert.equal('target' in pair[0],false)
  return pair[0]
}

/** 同一待办每次均按当前版本发起查询。只返回由服务定位的草案，不把索引、任务或队列的内部编号写入文件。 */
export async function reference(line){
  return line.evaluate(el=>({key:el.dataset.inboxKey,stamp:el.dataset.inboxStamp}))
}
