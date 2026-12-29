import assert from 'node:assert/strict'
import {orgSample} from './org-sample.mjs'
import {prepareFileSample} from './file-sample.mjs'
import {stamp} from './native-project-check.mjs'
import {choose,order,row} from './brief-actions.mjs'
import {chooseProjectDirectories,isolatedProfile} from './workspace-project-check.mjs'
import {button,resize,runAudit} from './workspace-check-common.mjs'

const names=['虚构商城','虚构候车站','未选工坊']
const dialog=(page,name)=>page.getByRole('dialog',{name,exact:true})
const lead=page=>page.getByRole('region',{name:'项目负责人对话',exact:true})
const chief='AI 总管'

/** 采用现成的父目录与同仓检出样本，仅允许本轮系统选框选中这一个物理父目录。 */
async function parentScope({page,app,profile,git,stage}){
  stage('父目录只选前端和服务')
  assert.equal(await isolatedProfile(page,app),profile)
  const {root,sample}=orgSample()
  const {front,service,review,external}=prepareFileSample({root,sample,git})
  const paths=[root,sample,front,service,review,external],initial=paths.map(path=>stamp(path))
  const verify=()=>assert.deepEqual(paths.map(path=>stamp(path)),initial)
  await button(page,'添加项目').click()
  const form=dialog(page,'新建项目')
  await form.getByLabel('项目名称').fill(names[0])
  await chooseProjectDirectories({app,panel:form,sample:{profile,verify},paths:[sample],children:['前端','服务']})
  // 使用不同层次的授权。本人关联两份，仅给负责人一份，未选的小程序和检出不应出现。
  for(const path of [front,service])assert.ok(!await form.getByLabel('授权访问 '+path,{exact:true}).isChecked())
  await form.getByLabel('授权访问 '+front,{exact:true}).check()
  await button(form,'创建并进入').click()
  await lead(page).getByText(/可见资料 1 份目录索引/).waitFor()
  const labels=await page.locator('.orgResourceActions b').allTextContents()
  assert.deepEqual(labels.sort(),['前端','服务'].sort())
  await button(lead(page),'核对本地输入').click()
  const check=dialog(page,'本地输入核对')
  const text=await check.innerText()
  assert.ok(text.includes(front)&&text.includes('package.json')&&![service,review,'小程序','.env','node_modules'].some(tag=>text.includes(tag)))
  await check.press('Escape')
  await check.waitFor({state:'hidden'})
  return verify
}

/** 使用同一真实表单构造无效闭环，确认循环被拒后只去掉反向依赖。先存草案，再单独确认创建原卡。 */
async function dependency({page,stage}){
  stage('形成循环并解除一条依赖')
  await button(page,'拟定分工').click()
  const form=dialog(page,'任务分工')
  const title='核对虚构商城节日时间'
  await form.getByLabel('任务目标',{exact:true}).fill(title)
  await form.getByLabel('验收条件',{exact:true}).fill('分开标记两段营业时间')
  const name=names[0]+'负责人'
  await form.getByLabel('交付负责人').selectOption({label:name})
  await button(form,'添加步骤').click()
  for(const index of [1,2]){
    const prefix='步骤'+index
    await form.getByLabel(prefix+'执行者').selectOption({label:name})
    await form.getByLabel(prefix+'名称').fill('核对第'+index+'段时间')
    await form.getByLabel(prefix+'输入').fill('整理第'+index+'段开放时间')
    await form.getByLabel(prefix+'依赖步骤'+(3-index)).check()
  }
  await form.getByText(/循环依赖/).waitFor()
  assert.ok(await button(form,'核对分工').isDisabled())
  await form.getByLabel('步骤1依赖步骤2').uncheck()
  await button(form,'保存草案').click()
  await form.getByText('草案已保存',{exact:true}).waitFor()
  assert.equal(await page.locator('main [data-task-id]').count(),0)
  await button(form,'核对分工').click()
  await button(form,'确认分工').click()
  await form.waitFor({state:'hidden'})
  const card=page.locator('main [data-task-id]').filter({hasText:title})
  await card.getByText(/已确认分工 v1/).waitFor()
  assert.equal(await card.locator('[data-work-id]').count(),2)
  return card.getAttribute('data-task-id')
}

/** 新建两个无目录范围。乙使用公共身份首任，再由本人明确撤销。丙保持有负责人但不选择简报。 */
async function comparisonProjects({page,stage}){
  stage('公共 Bot 首任后撤任保留空缺')
  for(const name of names.slice(1)){
    await button(page,'添加项目').click()
    const form=dialog(page,'新建项目')
    await form.getByLabel('项目名称').fill(name)
    if(name===names[1]){
      await form.getByLabel('选用公共 Bot').check()
      await form.getByLabel('公共 Bot',{exact:true}).selectOption({label:chief})
    }
    await button(form,'创建并进入').click()
    await form.waitFor({state:'hidden'})
    await lead(page).getByRole('heading').filter({hasText:name}).waitFor()
    if(name!==names[1])continue
    // 先看现任能做什么，再撤任。无有效负责人时不能用个人默认总管自动补任。
    assert.ok((await lead(page).innerText()).includes(chief))
    await button(page,'撤销'+chief+'的任职').click()
    await button(dialog(page,'撤销任职'),'确认撤销').click()
    await button(page,'补任负责人').waitFor()
    assert.equal(await lead(page).count(),0)
  }
}

/** 以真实简报卡片核对建议顺序和手调。移除授权后不再使用原甲的定位，乙仍应保持缺位。 */
async function brief({page,stage,shot}){
  stage('简报未知和手调不改变调度')
  await button(page,'快捷进入总览').click()
  await button(page,'项目简报').click()
  await page.locator('.briefSelection').waitFor()
  const [a,b,c]=names
  await choose(page,[a,b],['待决定数','最近截止时间','等待方','影响级别','等待时长'])
  await button(page,'生成简报').click()
  const first=row(page,a),vacant=row(page,b)
  await vacant.getByText('未知',{exact:true}).waitFor()
  assert.ok(!/0 项|待派发/.test(await vacant.innerText())&&!await button(vacant,'进入项目').count())
  assert.ok(!await row(page,c).count()&&/未设置/.test(await first.innerText()))
  assert.deepEqual(await order(page),[a,b])
  await button(vacant,b+'上移').click()
  assert.deepEqual(await order(page),[b,a])
  await shot(1280,'缺任未知与仅调整展示顺序')
  await button(page,'恢复建议顺序').click()
  assert.deepEqual(await order(page),[a,b])
  await button(first,'移除本次授权').click()
  await first.waitFor({state:'hidden'})
  assert.deepEqual(await order(page),[b])
  await vacant.getByText('未知',{exact:true}).waitFor()
}

/** 不检测、启动或模拟客户端。首轮与重开都验证实际的两步任务、原号、空缺和零次预留。 */
export async function checkWorkspaceBoundary(w){
  const sample=await w.run(async ui=>{
    const {page,report}=ui
    assert.equal(report.允许真实发送,false)
    await resize(ui,1440)
    const verify=await parentScope(ui)
    const id=await dependency(ui)
    assert.ok(/^[a-zA-Z0-9_-]+$/.test(id))
    await comparisonProjects(ui)
    await brief(ui)
    verify()
    report.回执=await runAudit(ui)
    assert.equal(report.回执.预留数,0)
    report.边界={父目录选择:2,负责人授权:1,排除未选:true,拦截循环:true,保存未建任务:true,
      确认步骤:2,公共首任:true,撤后空缺为未知:true,未选项目不可见:true,手调恢复:true,撤回甲保留乙:true}
    return {verify,id}
  })
  await w.run(async ui=>{
    ui.stage('冷启仍待派发和待补任')
    const {page,report}=ui
    await resize(ui,1440)
    await button(page,names[1]).click()
    await button(page,'补任负责人').waitFor()
    await button(page,names[0]).click()
    const task=page.locator('main [data-task-id="'+sample.id+'"]')
    await task.getByText(/已确认分工 v1/).waitFor()
    assert.equal(await task.locator('[data-work-id]').count(),2)
    assert.deepEqual(report.回执,await runAudit(ui))
    sample.verify()
    report.边界.原版原号重开=true
  })
}
