import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {choose,generate,order,row} from './brief-actions.mjs'
import {projects,unchanged} from './w20-brief-desk-setup.mjs'

const [a,b,c]=projects,pair=[a,b]
const fields=['待决定数','阻塞原因','最近截止时间','等待方','影响级别','等待时长']

/** 由主会话主动进入总览再开简报。检查普通入口没有预选，重新进入也不得沿用上次已撤下的查询。 */
async function enter(page){
  await button(page,'去总览选择项目和字段').click()
  await page.locator('.inboxResults[aria-busy=false] [data-inbox-key]').first().waitFor()
  await button(page,'项目简报').click()
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  assert.equal(await page.locator('.briefSelection input:checked').count(),0)
  assert.ok(await button(page,'生成简报').isDisabled())
  const names=await page.locator('.briefProjects label b').allTextContents()
  assert.deepEqual(names.slice().sort(),projects.slice().sort())
  return names.filter(name=>pair.includes(name))
}

/** 选择后先检查没有读取，再由按钮发起。比对简报行、队列任务的项目身份，拒绝同名替换和未选项目。 */
async function query(work,selected,expected){
  const {page,ids,count}=work
  await choose(page,pair,selected)
  await count(false)
  const text=await generate(page,expected)
  assert.ok(!text.includes(c)&&!text.includes('核对虚构')&&!text.includes('资料 Bot')&&!text.includes('小林'))
  for(const [i,name] of pair.entries())assert.ok(await row(page,name).getAttribute('data-brief-scope')===ids[i])
  await count(true)
  return text
}

/** 在 work 所在原窗按 initial 顺序查两个项目，先取消再确认。只有明确确认才重算建议，返回前核验原队列未被调度。 */
async function impact(work,initial){
  const {page,count}=work,card=row(page,a)
  const title=a+' · 任务 #1 · v1'
  const text=await query(work,['影响级别'],initial)
  assert.doesNotMatch(text,/截止时间|等我|等待时长|等待额度|待决定/)
  assert.equal(await card.locator('p').first().textContent(),'代表事项 · 任务 #1 v1　影响未设置')
  for(const commit of [false,true]){
    await button(card,'调整影响').click()
    const modal=page.getByRole('dialog',{name:'调整任务影响',exact:true})
    await modal.getByText(title,{exact:true}).waitFor()
    await modal.getByText('当前影响　影响未设置',{exact:true}).waitFor()
    // 上次取消不能带入已选值，更不能已经改变原任务或触发一次暗查。
    assert.ok(await button(modal,'确认影响').isDisabled())
    // 内嵌选择器把选项文本也计入标签全文，逐字查标签会超时。按原弹窗的无障碍角色和确切名称定位唯一控件。
    const level=modal.getByRole('combobox',{name:'任务影响级别',exact:true})
    assert.equal(await level.inputValue(),'')
    assert.deepEqual(await level.selectOption('blocker'),['blocker'])
    await button(modal,commit?'确认影响':'取消').click()
    await modal.waitFor({state:'hidden'})
    if(!commit){
      assert.equal(await card.locator('p').first().textContent(),'代表事项 · 任务 #1 v1　影响未设置')
      await count(false)
    }
  }
  await page.getByText('已确认原任务的影响，已重新计算建议顺序。',{exact:true}).waitFor()
  assert.deepEqual(await order(page),pair)
  assert.equal(await card.locator('p').first().textContent(),'代表事项 · 任务 #1 v1　阻塞上线（用户指定）')
  await count(true)
  await unchanged(work)
}

/** 项目甲已设置阻塞影响，改为仅选择期限时必须撤下该字段及调整按钮。前一轮影响不能改变本轮的项目或代表次序。 */
async function onlyDue(work){
  const {page,plans,shot}=work
  const text=await query(work,['最近截止时间'],[b,a])
  assert.doesNotMatch(text,/任务 #|阻塞上线|影响|等我|等待|待决定|已等|刚开始/)
  for(const [name,entry] of [[a,plans[1]],[b,plans[2]]]){
    const card=row(page,name)
    assert.equal(await button(card,'调整影响').count(),0)
    assert.deepEqual(await card.locator('p').allTextContents(),['代表事项　最近截止时间 '+entry.due,'建议依据　截止从早到晚'])
  }
  await shot(2)
  return (await order(page)).map(name=>name[0])
}

/** 按原卡片编号、同项字段和时区核对汇总与代表。仅在整行一致时返回可归档的数量、等待方、时长及影响。 */
export function fullFacts(lines,plans,index){
  const [first,second,third]=plans,entry=index?third:first,nearest=index?third:second
  const influence=index?'影响未设置':'阻塞上线（用户指定）',total=index?1:2
  const heading=total+' 项待决定（等待额度 '+total+'）'+(index?'':' · 项目最近截止时间 '+nearest.due)
  const reason='建议依据　等我优先 · '+(index?'':'按已确认影响 · ')+'截止从早到晚'
  // 期限相同的单项只出现一次。甲的代表和最近截止分属两项，不能调换、合并或借用排队时间。
  const prefix='代表事项 · 任务 #'+entry.number+' v1　等待额度 · 等我 · '+influence
  assert.deepEqual(lines,[heading,prefix+' · '+(index?'最近':'')+'截止时间 '+entry.due+' · 等待时长未知',reason])
  return {total,wait:'等我',duration:'未知',influence,task:entry.number,nearest:nearest.number}
}

/** 比对重排中的每张原卡。手调不能只保持标题正确而把上一行依据、任务或原请求换到相邻项目。 */
async function checkCards({page,plans,ids}){
  const facts=[]
  for(const [i,name] of pair.entries()){
    const card=row(page,name)
    assert.ok(await card.getAttribute('data-brief-scope')===ids[i])
    assert.equal(await card.locator('.pill').innerText(),'完整可见')
    assert.equal(await button(card,'查看原请求').count(),1)
    facts.push(fullFacts(await card.locator('p').allTextContents(),plans,i))
  }
  return facts
}

/** 手调前、调后、恢复后都对照原三项队列和读取次数。读取同一快照中的顺序，避免用预期顺序伪装卡片实际位置。 */
async function ranking(work){
  const {page,shot,count}=work
  await query(work,fields,pair)
  const facts=await checkCards(work)
  const suggested=await order(page)
  await unchanged(work)
  await shot(3)
  await button(page,b+'上移').click()
  await page.locator('.briefOrder').getByText('手动顺序',{exact:true}).waitFor()
  const manual=await order(page)
  assert.deepEqual(manual,[b,a])
  await checkCards(work)
  await unchanged(work)
  await count(false)
  await shot(4)
  // 还原建议应基于同一轮已授权字段，不能另发查询或把手调写回到队列位置。
  await button(page,'恢复建议顺序').click()
  await page.locator('.briefOrder').getByText('建议顺序',{exact:true}).waitFor()
  const restored=await order(page)
  assert.deepEqual(restored,suggested)
  await checkCards(work)
  await unchanged(work)
  await count(false)
  return {全字段顺序:suggested.map(n=>n[0]),甲代表任务:facts[0].task,甲最近截止任务:facts[0].nearest,
    待决定数:facts.map(f=>f.total),等待方:facts.map(f=>f.wait),时长:facts.map(f=>f.duration),影响:facts.map(f=>f.influence),
    手调顺序:manual.map(n=>n[0]),恢复顺序:restored.map(n=>n[0]),手调无调度:true}
}

/** 先撤甲本次查看资格，乙原卡只验证不重查；再清空，离开简报后单独撤乙任职。两种撤销不得混用。 */
async function remove(work){
  const {page,shot,plans,count}=work
  await button(row(page,a),'移除本次授权').click()
  await page.getByText('已移除本次授权。',{exact:true}).waitFor()
  assert.deepEqual(await order(page),[b])
  assert.equal(await row(page,a).count(),0)
  assert.ok(!await page.locator('.briefProjects').getByLabel(a,{exact:true}).isChecked())
  fullFacts(await row(page,b).locator('p').allTextContents(),plans,1)
  await unchanged(work)
  await count(false)
  await shot(5)
  await button(page,'清空').click()
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  // 乙仅有一位公共身份的项目任职。确认范围只包含该项，保留公共身份和任务原署名。
  await button(page,b).click()
  await button(page,'撤销资料 Bot的任职').click()
  const dialog=page.getByRole('dialog',{name:'撤销任职',exact:true})
  await dialog.getByText(b+' · 资料 Bot',{exact:true}).waitFor()
  await dialog.getByText('确认后受影响的步骤 · 1',{exact:true}).waitFor()
  assert.match(await dialog.innerText(),/保留公共身份。/)
  await button(dialog,'确认撤销').click()
  await button(page,'补任负责人').waitFor()
  await button(page,'主会话').click()
}

/** 重新明确勾选甲乙，核实已失效任职不再产生旧卡、旧计数及操作。未知不能用零项或首任的待办替代。 */
async function vacant(work){
  const {page,plans,shot,count}=work
  await enter(page)
  await query(work,fields,pair)
  fullFacts(await row(page,a).locator('p').allTextContents(),plans,0)
  const card=row(page,b),state=await card.locator('.pill').innerText()
  assert.equal(state,'未知')
  assert.equal(await card.locator('p').count(),0)
  assert.doesNotMatch(await card.innerText(),/待决定|截止时间|等待额度|等我|任务 #/)
  for(const label of ['查看原请求','调整影响','进入项目'])assert.equal(await button(card,label).count(),0)
  await shot(6)
  await unchanged(work,true)
  await count(false)
  return state
}

/** 五轮简报使用同一普通工作区和原项目。每轮均按用户真实可见操作发起，不造卡、暂缓响应或借专用角色改写权限。 */
export async function compare(work){
  await impact(work,await enter(work.page))
  const due=await onlyDue(work),ranked=await ranking(work)
  await remove(work)
  const state=await vacant(work)
  return {取消影响无查询:true,未选字段隐藏:true,仅期限顺序:due,...ranked,撤权后甲隐藏:true,乙空缺:state}
}
