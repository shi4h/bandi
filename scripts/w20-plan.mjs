import assert from 'node:assert/strict'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {checkEditor} from './plan-editor-check.mjs'
import {checkContact} from './plan-contact-check.mjs'
import {controls} from './w20-lead-window.mjs'

const names=['A 商城','B 订单','C 报表']
const parts=['A 商城新增登录','B 订单修复翻页','C 报表分析慢查询']
const message=parts.join('，')

/** 在单窗创建三个隔离项目。仅 A 明确选择虚构前端，普通任职只给研发授权，公共总管需单独加入。 */
async function prepare({page,sample,click,field,chooseParent}){
  for(const [index,name] of names.entries()){
    await click('AI 组织')
    await click('新建项目')
    await field('项目名称').fill(name)
    await field('专属 Bot 名称').fill(['小林','小徐','小谭'][index])
    if(!index){
      await field('资料整理').check()
      await chooseParent({page,sample,click:()=>click('选择父目录')})
      await field('前端').check()
      await click('预览目录')
      await page.getByText('已预览 1 个目录').waitFor()
    }
    await click('创建并进入')
    await button(page,'更换负责人').waitFor()
  }
  await click(names[0])
  for(const name of ['研发','小禾','小周','AI 总管']){
    await click('添加任职')
    if(name==='AI 总管'){
      await field('选用公共 Bot').check()
      await field('公共 Bot').selectOption({label:name})
    }else{
      await field('创建专属 Bot').check()
      await field('专属 Bot 名称').fill(name)
    }
    await field('项目跟进').check()
    await click('确认任职')
    await button(page,'联系'+name).waitFor()
  }
  await click('配置研发')
  await field(join(sample,'前端')).check()
  await click('确认保存')
  await page.getByRole('dialog',{name:'配置任职'}).waitFor({state:'hidden'})
  await click('主会话')
  await button(page,'拆分任务').waitFor()
}

/** 通过真实组织协议回放 UI 刚提交的同号批次。只检查原草案三件、异意图拒绝和持久化状态，不复用真实资料。 */
async function replay({page,inspect},original){
  const before=inspect()
  const checked=await page.evaluate(async ({request,ids})=>{
    const same=await window.organization(request)
    const different=await window.organization({...request,command:{...request.command,items:request.command.items.slice(1)}})
    return same.requestId===request.requestId&&JSON.stringify(same.plan?.draftIds)===JSON.stringify(ids)&&
      different.error==='REQUEST_CONFLICT'&&!different.plan
  },original)
  assert.ok(checked)
  assert.deepEqual(inspect(),before)
}

/** 预览不登记，生成后每单只接收所在分句。取消 B 后立即同号重送，不能使它复活或给 A、C 重复建单。 */
async function split(ui){
  const {page,click,field,shot,inspect,open}=ui
  await field('草稿').fill(message)
  await click('拆分任务')
  assert.equal(await field('拆单消息').inputValue(),message)
  await click('预览拆分')
  for(const [i,name] of names.entries())
    assert.ok((await field('第'+(i+1)+'项范围').locator('option:checked').innerText()).includes(name))
  assert.equal(inspect().drafts.length,0)
  await shot('拆单核对')
  await click('生成独立草案')
  await page.getByText('3 份待确认',{exact:true}).waitFor()
  const original=inspect('batch')
  assert.deepEqual(inspect().drafts.map(row=>row.scope),names)
  assert.equal(await field('草稿').inputValue(),message)
  await field('草稿').fill('')
  await shot('三份独立草案')
  await open(parts[1])
  assert.equal(await field('步骤1输入').inputValue(),parts[1])
  await click('取消草案')
  await field('取消原因').fill('订单改期')
  await click('确认取消')
  await page.getByText('2 份待确认',{exact:true}).waitFor()
  await replay(ui,original)
  assert.deepEqual(inspect().drafts.map(row=>row.status),['open','cancelled','open'])
  // 回查原批时已取消的子项不能被重送复活。确认用户从此处只能继续 A 或 C，无须重输混合原文。
  const last=page.locator('.planBatch')
  await last.locator('summary').click()
  await last.getByText(/第2项.*B 订单.*已取消/).waitFor()
  assert.equal(await last.getByRole('button').count(),2)
  await shot('回查拆单结果')
  await last.locator('summary').click()
  await field('草稿').fill(message)
  await click('拆分任务')
  await click('预览拆分')
  await button(page,'另建独立草案').waitFor()
  await page.getByText(/已在相同范围拆过/).waitFor()
  await shot('重复原文提示另建')
  await click('取消')
  await field('草稿').fill('')
  assert.deepEqual(inspect().drafts.map(row=>row.status),['open','cancelled','open'])
}

/** 把无效交付数量交给原主进程协议验证。页面组件只能单选，因此需要单独验证绕过普通控件也不能保存或核对。 */
async function invalid({page,inspect}){
  const before=inspect()
  const result=await page.evaluate(async()=>{
    const submit=command=>window.organization({op:'plan',requestId:crypto.randomUUID(),command})
    const list=(await submit({kind:'list'})).plan.list
    const {scopeId,draftId}=list.drafts.find(d=>d.goal==='A 商城新增登录')
    const {form,sessionId,revision,baseVersion,context}= (await submit({kind:'open',entry:'hub',scopeId,draftId})).plan.model
    const valid={...form,acceptance:'仅供核对'}
    const outcomes=[]
    // 双交付人必须是两名不同成员，不能把重复同一编号当作双交付。空交付人同样不能回退到现任。
    for(const deliveryId of ['',context.posts.slice(0,2).map(post=>post.id)]){
      const reply=await submit({kind:'edit',scopeId,sessionId,draftId,revision,baseVersion,
        edit:{kind:'review',form:{...valid,deliveryId}}})
      outcomes.push(reply.error==='INVALID_REQUEST'&&!reply.plan)
    }
    await submit({kind:'close',sessionId})
    return outcomes
  })
  assert.deepEqual(result,[true,true])
  assert.deepEqual(inspect(),before)
}

/** 前两份方案分别由现任和专业成员提议。复用原控件循环反例，在保存和核对时分别核实无工作、无执行。 */
async function first(ui){
  const {page,click,field,dialog,inspect,shot,open}=ui
  await invalid(ui)
  await open(parts[0])
  await checkEditor({page,shot:async label=>{
    if(['首版分工','首版核对'].includes(label)){
      const current=inspect()
      assert.equal(current.plans.length,0)
      assert.equal(current.counts.队列尝试,0)
    }
    await shot(label)
  }})
  await open(parts[2])
  assert.equal(await field('步骤1输入').inputValue(),parts[2])
  assert.equal(await field('步骤1引擎').inputValue(),'')
  await field('提议人').selectOption({label:'专业 Bot · 小谭'})
  await field('验收条件').fill('标明分析范围和未验证项')
  await click('核对分工')
  await click('确认分工')
  await dialog.waitFor({state:'hidden'})
  await page.getByText('0 份待确认',{exact:true}).waitFor()
  await shot('负责人和专业成员')
  const current=inspect()
  assert.deepEqual(current.plans.map(item=>item.版本[0]),[{提议:'小林',交付:'研发'},{提议:'小谭',交付:'小谭'}])
  assert.equal(current.counts.队列尝试,0)
  // 追问没有明确目标，必须先选任务。仅输入不表示已批准派发，原聊天仍可使用。
  await field('草稿').fill('给刚才那个补测试')
  await click('拆分任务')
  await click('预览拆分')
  await button(page,'选择原任务追加').waitFor()
  assert.ok(await button(page,'生成独立草案').isDisabled())
  await click('选择原任务追加')
  assert.equal(await field('选择原任务').inputValue(),'')
  assert.equal(await field('追加草稿').inputValue(),'给刚才那个补测试')
  assert.ok(await button(page,'选择影响步骤').isDisabled())
  await shot('追问先选任务')
  await click('关闭追加要求')
  await field('草稿').fill('')
  assert.deepEqual(inspect(),current)
}

/** 从主会话原任务进入项目，在项目会话登记验证码并查真实冻结范围；未启动的回合只能确认本地新版。 */
async function include(ui){
  const {page,field,card,dialog,shot,click,inspect}=ui
  await button(card,'查看任务').click()
  const before=inspect()
  await checkContact(ui)
  assert.deepEqual(inspect(),before)
  await click(names[0])
  await page.getByRole('region',{name:'项目负责人对话'}).waitFor()
  await button(card,'回复任务').click()
  assert.equal(await field('追加草稿').inputValue(),'')
  await field('追加草稿').fill('仅模拟短信，验证码 5 分钟有效')
  await click('选择影响步骤')
  await field('影响步骤1').check()
  await shot('项目补充前核对')
  assert.deepEqual(inspect(),before)
  await click('记录补充')
  await dialog.getByText(/补充已在本机登记/).waitFor()
  const [a,c]=inspect().plans
  assert.deepEqual(a.步骤.map(step=>step.state),['paused','paused','waiting'])
  assert.equal(a.回执.at(-1),'已记录，等待接收')
  assert.deepEqual(c,before.plans[1])
  await click('核对分工')
  await dialog.getByText(/影响范围.*开发登录.*独立复核/).waitFor()
  assert.doesNotMatch(await dialog.getByText(/影响范围/).first().innerText(),/整理说明/)
  await shot('仅冻结相关分支')
  await click('确认变更')
  await dialog.waitFor({state:'hidden'})
  const after=inspect()
  assert.equal(after.plans[0].回执.at(-1),'已纳入计划')
  assert.deepEqual(after.plans[0].版本.map(v=>v.交付),['研发','研发'])
  const progress=card.locator('.planProgress')
  await progress.filter({hasText:/项目会话.*原 v1.*已记录.*已纳入计划 v2.*尚未验证/}).waitFor()
  const current=await progress.innerText()
  assert.doesNotMatch(current,/已接收|已验证/)
  await click('主会话')
  await page.locator('main .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await progress.waitFor()
  assert.equal(await progress.innerText(),current)
  await progress.scrollIntoViewIfNeeded()
  await shot('主会话追加进度')
  await button(card,'查看任务').click()
  await page.locator('main .taskSteps').waitFor()
  assert.equal(await progress.innerText(),current)
  await button(card,'查看分工').click()
  await dialog.getByText(/项目会话 · 仅模拟短信，验证码 5 分钟有效/).first().waitFor()
  await shot('详情回查项目补充')
  await click('关闭任务分工')
}

/** 主动增加新任职，再由本项目有任职的总管提议新版本。核对中不改变原执行者，只有确认后才采用新分工。 */
async function expand({click,field,card,dialog,inspect,shot,page}){
  await click(names[0])
  await click('添加任职')
  await field('创建专属 Bot').check()
  await field('专属 Bot 名称').fill('小舟')
  await field('项目跟进').check()
  await click('确认任职')
  await button(page,'联系小舟').waitFor()
  const before=inspect()
  await button(card,'查看分工').click()
  await click('提出变更')
  await field('提议人').selectOption({label:'总管 · AI 总管'})
  await field('步骤2执行者').selectOption({label:'小舟'})
  await click('核对分工')
  await button(dialog,'确认变更').waitFor()
  const text=await dialog.innerText()
  assert.match(text,/提议人.*总管 · AI 总管/)
  assert.match(text,/小禾.*小舟/)
  assert.deepEqual(inspect().plans,before.plans)
  await shot('加入新成员核对')
  await click('确认变更')
  await dialog.waitFor({state:'hidden'})
  // 原任务卡固定首版署名，不能把第三版的改动提议人当作最初的项目负责人。另查本版原快照。
  await card.getByText(/原提议人.*小林.*已确认分工 v3/).waitFor()
  const after=inspect()
  assert.equal(after.plans[0].版本.at(-1).提议,'AI 总管')
  assert.deepEqual(after.plans[0].执行.map(row=>row[1]),['小禾','小禾','小舟'])
  assert.deepEqual(after.plans[1],before.plans[1])
  assert.equal(after.counts.队列尝试,0)
  await shot('新版本与署名')
  return after
}

/** 在一份全新库中复跑拆单与分工变更。原生执行、审批和未明回执单列，不以本地登记或手动测试冒充外部回执。 */
export async function run(input){
  const ui=await controls(input,'plan'),{page,size}=ui
  const work={...ui,card:page.locator('[data-task-id]').filter({hasText:parts[0]}),
    dialog:page.getByRole('dialog',{name:'任务分工',exact:true}),
    open:text=>page.locator('[data-plan-draft]').filter({hasText:text}).getByText('打开草案').click()}
  await prepare(work)
  await split(work)
  await first(work)
  await size(1280)
  await include(work)
  await size(1024)
  const after=await expand(work)
  return {场景:'T04、T05',独立草案:3,取消:'B 订单',同号重送新增:0,拦截:['零交付人','双交付人','循环依赖'],
    提议:['项目负责人','专业成员','有任职的总管'],确认前未执行:true,冻结:['开发登录','独立复核'],保留:'整理说明',
    分工:after.plans.map(item=>({项目:item.项目,版本:item.版本,执行:item.执行})),计数:after.counts,
    说明:'仅登记本地方案，队列执行、真实审批、旧版迟到回执另核。',截图:ui.files}
}
