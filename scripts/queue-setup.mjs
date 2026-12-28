import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

const items=[
  {scope:'A 商城',owner:'小林',title:'A 商城新增登录',acceptance:'登录页可提交虚构用户名'},
  {scope:'B 订单',owner:'小谭',title:'B 订单修复分页',acceptance:'翻到第二页时保留筛选条件'},
  {scope:'个人空间',owner:'AI 总管',title:'个人空间列清单',acceptance:'列出三件个人待办'}
]

/** 控件限定到调用方传入的页面或当前决定框，防止误点背景会话的发送或同名操作。 */
function controls(root){
  const button=name=>root.getByRole('button',{name,exact:true})
  const field=name=>root.getByLabel(name,{exact:true})
  return {button,field}
}

/** 通过 page 的可见组织入口建立两个独立空项目，最后回到主会话供同窗切换或拆单复用。不选目录，不创建任务。 */
export async function seedEmptyProjects(page){
  const {button,field}=controls(page)
  await button('AI 组织').click()
  // 个人空间已有默认总管，只为两个项目分别建立专属任职。
  for(const {scope,owner} of items.slice(0,2)){
    await button('新建项目').click()
    await field('项目名称').fill(scope)
    await field('专属 Bot 名称').fill(owner)
    await button('创建并进入').click()
    // 主窗通过统一导航回到组织管理。等进入项目后再切换，新项目不能在另一个项目中创建。
    await button('更换负责人').waitFor()
    await button('AI 组织').click()
    await button('新建项目').waitFor()
  }
  // 项目仅作为拆单去向，后续所有独立提交都从同一主会话发起。
  await button('主会话').click()
  await button('拆分任务').waitFor()
}

/** 每次只提交一条目标到本机拆单入口。观察时间只描述界面操作和回执出现，不推断引擎启动。 */
export async function openTaskDraft(page,{scope,title}){
  const {button,field}=controls(page)
  await field('草稿').fill(title)
  await button('拆分任务').click()
  assert.equal(await field('拆单消息').inputValue(),title)
  await button('预览拆分').click()
  // 生成前确认唯一去向，任何未识别、误投或多余分句都不能交给后续队列。
  const selected=await field('第1项范围').locator('option:checked').innerText()
  assert.ok(selected.startsWith(scope+' · 编号 '),selected)
  assert.equal(await field('选入第2项').count(),0)
  const submitClickedAt=new Date().toISOString()
  // 草案出现仅代表本机已受理，后面还需由用户单独确认本项分工。
  await button('生成独立草案').click()
  const draft=page.locator('[data-plan-draft]').filter({hasText:title})
  await draft.waitFor()
  const draftObservedAt=new Date().toISOString()
  // 本次独立草案已有本地回执，只清空本轮试验文字，绝不点击聊天发送。
  assert.equal(await field('草稿').inputValue(),title)
  await field('草稿').fill('')
  const draftId=await draft.getAttribute('data-plan-draft')
  await controls(draft).button('打开草案').click()
  return {submitClickedAt,draftObservedAt,draftId}
}

/** 核对默认交付、执行与输入后才确认本项。随机标记只放在该项验收条件中，便于按范围独立追溯。 */
async function confirm(page,item,shot){
  const {scope,title,owner,acceptance}=item
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const {button,field}=controls(dialog)
  const marker=randomUUID().slice(0,8)
  for(const name of ['任务目标','步骤1名称','步骤1输入'])assert.equal(await field(name).inputValue(),title)
  for(const name of ['交付负责人','步骤1执行者'])
    assert.equal(await field(name).locator('option:checked').innerText(),owner)
  // 未填验收条件前不能核对或确认。三条独立任务均不追加步骤、目录或本次引擎覆盖。
  assert.ok(await button('核对分工').isDisabled())
  assert.equal(await field('步骤2名称').count(),0)
  assert.equal(await field('步骤1引擎').inputValue(),'')
  await field('验收条件').fill(acceptance+' · 样本 '+marker)
  // 截取未确认阶段，保留用户仍可修改的状态，不能把预览当成已发布方案。
  if(shot)await shot('独立草案')
  await button('核对分工').click()
  await button('确认分工').waitFor()
  // 核对本机返回的确认快照，不能仅根据之前填写的控件推断分工已经生效。
  const preview=await dialog.innerText()
  for(const text of [scope,owner,title,marker])assert.ok(preview.includes(text),text)
  // 依赖总览文案会随布局简化，逐步核对实际前序，避免把文案变动误报为步骤关联。
  assert.match(preview,/前序\s*无/)
  const confirmClickedAt=new Date().toISOString()
  await button('确认分工').click()
  await dialog.waitFor({state:'hidden'})
  // 按任务卡的正式编号记录本次观察，不从标题推测任务编号或把排队当成启动。
  const card=page.locator('[data-task-id]').filter({hasText:title})
  await card.waitFor()
  const cardObservedAt=new Date().toISOString()
  await page.getByText('0 份待确认',{exact:true}).waitFor()
  return {marker,confirmClickedAt,cardObservedAt,taskId:await card.getAttribute('data-task-id')}
}

/** 在新隔离窗口建项目。预览只预填三段示例，projectsOnly 仅确认登录与分页供外层补充独立任务，均不主动调度。 */
export async function seedQueue(page,options={}){
  await seedEmptyProjects(page)
  const {field}=controls(page)
  assert.equal(await field('草稿').inputValue(),'')
  assert.equal(await page.locator('[data-plan-draft],[data-task-id]').count(),0)
  // 预览时交给调用方决定是否拆单，不创建草案或消耗任务额度。
  if(options.preview){
    await field('草稿').fill(items.map(item=>item.title).join('，'))
    return []
  }
  const observations=[]
  const selected=options.projectsOnly?items.slice(0,2):items
  for(const item of selected){
    // 前一项的确认必须已出现在独立任务卡上，才允许提交下一项。普通问答由上层脚本单独办理。
    const draft=await openTaskDraft(page,item)
    assert.equal(await page.locator('[data-task-id]').count(),observations.length)
    const result=await confirm(page,item,observations.length?undefined:options.shot)
    observations.push({...item,...draft,...result})
  }
  assert.equal(new Set(observations.map(row=>row.taskId)).size,selected.length)
  if(options.shot){
    // 主会话上方还有草案工具。在窄窗只截页首会漏掉第一份商城任务，先把工作卡列表滚到可见区。
    await page.locator('[data-task-id]').first().evaluate(node=>node.scrollIntoView({block:'start'}))
    await options.shot('三项已确认')
  }
  return observations
}
