import assert from 'node:assert/strict'
import {join} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {button,reference,rows,sameLocation} from './home-check.mjs'
import {witness} from './auth-proof.mjs'

/** 每个窗口独立观察页面异常。只在专用实窗设置内容区尺寸并禁止打开电脑中的任何文件选择器。 */
export async function attach(data,width) {
  const {app,profile,folder}=data
  const page=await app.firstWindow(),errors=[]
  page.setDefaultTimeout(8500)
  page.on('pageerror',error=>errors.push(error.name))
  await app.evaluate(({app,dialog,BrowserWindow},{profile,folder,width})=>{
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder) throw Error('隔离包不符')
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    dialog.showSaveDialog=async()=>({canceled:true})
    BrowserWindow.getAllWindows()[0].setContentSize(width,900)
  },{profile,folder,width})
  await page.waitForFunction(width=>innerWidth===width&&innerHeight===900,width)
  assert.equal(await page.evaluate(()=>typeof window.actionApproval),'function')
  return {...data,width,page,errors,files:[]}
}

/** 演练与实测都只使用新建审批包。手动预览不含计数、中断、回执延迟等测试探针。 */
export async function openTrial(width,mode='记录') {
  const data=await fixture({approval:true,plugins:mode==='预览'?[]:[witness(mode)]})
  const ui=await attach(data,width)
  // 两类演练共用授权通道，但原审批包未登记复核任务，不应因此取得交付资格。
  assert.equal(await ui.page.evaluate(()=>typeof window.reviewDelivery),'undefined')
  return ui
}

/** 只从待办列表定位到原步骤，无窗口自动弹出，第一次操作决定必须由本人在原项目进入核对。 */
export async function locate({app,page}) {
  await button(page,'工作总览').click()
  const line=await rows(page,1)
  const ref=await reference(line)
  const {item,target}=await sameLocation(page,ref,'live')
  assert.equal(item.kind,'approval')
  assert.equal(await button(page,'仅允许本次').count(),0)
  await button(line,'查看原项').click()
  // 所选目标必须真正落在原项目的原任务上，不靠项目同名或当前首行推断定位正确。
  const step=page.locator('[data-task-id="'+target.taskId+'"] .taskSteps [data-work-id="'+target.stepId+'"]')
  await button(step,'查看操作').waitFor()
  assert.equal(await step.getAttribute('data-inbox-scope'),item.scopeId)
  assert.equal(await step.getAttribute('data-inbox-revision'),String(item.version))
  assert.equal(await page.locator('dialog[open]').count(),0)
  assert.equal(app.windows().length,1)
  assert.equal(app.windows()[0],page)
  return {ref,key:{scopeId:item.scopeId,taskId:target.taskId,version:item.version,stepId:target.stepId}}
}

/** 当前审批只在原步骤的弹窗内核对。历史记录也有状态标记，必须限制为当前的直接子项。 */
export function panel(page) {
  const dialog=page.getByRole('dialog',{name:'操作核对',exact:true})
  const click=label=>button(dialog,label).click()
  const evidence=dialog.locator('.actionBody > .actionEvidence')
  /** 以实际渲染的状态判断后台执行完成，批准答复和按钮消失不算执行成功。 */
  async function state(kind,value,changed=false) {
    await dialog.locator('.actionBody > .actionEvidence[data-action-kind="'+kind+'"][data-action-state="'+value+'"]').waitFor()
    // 后台替换申请需要提示重新核对，这是唯一预期的提示，其他错误一律不能当作通过。
    assert.deepEqual(await dialog.locator('[role=alert]').allTextContents(),changed?['申请已更新。请重新核对，旧决定不能沿用。']:[])
  }
  /** 明确拒绝并检查原理由，取消、失效和拒绝是三种不同决定。 */
  async function refuse(kind,reason) {
    await click('拒绝')
    await dialog.getByLabel('拒绝原因',{exact:true}).fill(reason)
    await click('确认拒绝')
    await state(kind,'denied')
    await evidence.getByText('拒绝原因　'+reason).waitFor()
  }
  /** 操作核对页必须经可见入口打开，重开可查记录但不自动产生新申请。 */
  async function open(kind='write',value='pending') {
    await button(page,'查看操作').click()
    await state(kind,value)
  }
  return {dialog,evidence,open,click,state,refuse}
}

/** 三档实测共用尺寸、按钮与脱敏目标。默认在顶层遮盖，弹窗取证可用 capture 在来源所在层级遮盖相同内容。 */
export async function shot(ui,output,label,page=ui.page,capture=options=>page.screenshot(options)) {
  const {width,root,errors,files}=ui
  await page.evaluate(()=>document.fonts.ready)
  const problems=await page.evaluate(width=>{
    if (innerWidth!==width||innerHeight!==900) return ['内容区尺寸不符']
    const areas='.feed,.side,dialog[open],.actionPanel,.actionBody,.actionHeader,.actionEvidence,.actionPatch,.actionArgs,.actionReceipt,.actionField,.taskSteps'
    const issues=[document.documentElement,...document.querySelectorAll(areas)]
      .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)
      .map(el=>[el.className,el.clientWidth,el.scrollWidth])
    // 决定区固定可达。正文可以竖向滚动，禁止横向裁掉参数或将确认按钮挤到屏幕之外。
    for (const node of document.querySelectorAll('dialog[open] footer button')) {
      const box=node.getBoundingClientRect()
      if (box.width===0||box.x<0||box.y<0||box.right>innerWidth||box.bottom>innerHeight) issues.push(['按钮不可见'])
    }
    return issues
  },width)
  assert.deepEqual(problems,[],label)
  assert.deepEqual(errors,[])
  const name=label+'-'+width+'.png'
  // 宽窗右栏会同时展示整段虚构任务号。存档遮盖完整标识，保留核对区可读的短号及回执关联。
  const ids=page.getByText(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i)
  await capture({path:join(output,name),scale:'css',animations:'disabled',maskColor:'#d9dbe6',
    mask:[page.locator('.actionLocation:visible'),page.getByText(root),ids]})
  files.push(name)
}

/** 只在当前窗口上读取已知原步骤，不改用户文本、授权或回合状态。窗口得到的核对号只能在该窗口使用。 */
export async function read(page,target) {
  return page.evaluate(async target=>{
    const requestId=crypto.randomUUID()
    const result=await window.actionApproval({op:'read',requestId,target})
    if (requestId!==result.requestId||!result.desk) throw Error('原步骤核对失败')
    const {stamp,entries}=result.desk
    return {stamp,approvalId:entries.at(-1).approvalId}
  },target)
}
