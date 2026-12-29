import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {button} from './home-check.mjs'

/** 只对本机正式分工和占用做只读核查。不传虚构标签以外的正文、不借内部原生接口确认或领取。 */
async function inspect(page,label) {
  const state=await page.evaluate(async label=>{
    const requestId=crypto.randomUUID()
    const response=await window.organization({op:'queue',requestId,command:{kind:'list'}})
    if(response.requestId!==requestId||response.error||!response.queue)throw Error('队列回执不完整')
    const {capacity,occupied,groups,simulated}=response.queue.view
    const [group]=groups
    return {capacity,occupied,simulated,tasks:groups.length,limit:group?.budget.limit??0,
      correct:!!group&&group.goal===label+' · 核对导出列顺序'&&group.rows.length===2&&
        group.rows.every(item=>item.attempts===0)&&group.rows[0].engine==='Codex'&&group.rows[1].engine==='Antigravity'}
  },label)
  assert.deepEqual(state,{capacity:label?1:0,occupied:0,simulated:false,tasks:label?1:0,limit:label?3:0,correct:!!label})
}

/** 仅脚本代点选择当批虚构检出和本地标签。附加样例须显式选择，不改变默认交付的任务条件。 */
export async function chooseProject(page,options={}) {
  const panel=page.getByRole('dialog',{name:'虚构项目核对'})
  const field=name=>panel.getByLabel(name,{exact:true})
  const open=()=>button(page,'核对虚构项目').click()
  const bind=button(panel,'绑定所选双仓')
  await open()
  await field('前端 · 导出模板').check()
  assert.ok(await bind.isDisabled())
  await button(panel,'取消').click()
  await inspect(page,'')
  await open()
  await field('前端 · 导出模板').check()
  await field('服务 · 字段约定').check()
  await bind.click()
  await field('选择双仓任务').waitFor()
  await inspect(page,'')
  // 本地标签只进入本机任务标题，不能混入出站规则。每次重新建立的新任务都可独立追溯。
  const label='样本'+randomBytes(4).toString('hex')
  await field('选择双仓任务').selectOption('header')
  await field('本地任务名').fill(label)
  if(options.originalOrder===true){
    const sample=field('用原列序的虚构空房间号样例检查新表头')
    assert.ok(!await sample.isChecked())
    await sample.check()
    await panel.getByText(/只改首行，不迁移数据/).waitFor()
    await options.inspect?.(panel)
  }
  const confirm=button(panel,'确认本次分工')
  await field('本次由阿宁用 Antigravity 独立复核').check()
  assert.ok(await confirm.isDisabled())
  await field('设 1 个名额、3 次任务额度').check()
  await confirm.click()
  await button(panel,'仅发送本题').waitFor()
  assert.ok((await panel.innerText()).includes(label))
  if(options.originalOrder===true)await panel.getByText(/样例不外发，不迁移数据/).waitFor()
  await inspect(page,label)
  await button(panel,'取消').click()
}
