import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {recorder} from './home-check.mjs'
import {evidence,finishBrief,startBrief} from './brief-fixture.mjs'
import {compare,enterBrief,original,priorities} from './brief-actions.mjs'
import {guard,separate} from './brief-guard.mjs'

const preview=process.argv.includes('--preview')
const output=resolve('docs/evidence/p2-brief')

/** 沿用总览实窗录制。新增简报与项目任务的换行检查，表单、滚动区或按钮被挤出均视为未通过。 */
function captures(page,width){
  const original=recorder(page,width,output,'简报')
  /** 截图前等候布局稳定，拒绝固定宽度遮挡、窗口横向溢出与他范围的文字。 */
  async function shot(label){
    const errors=await page.evaluate(()=>{
      const selector='.briefSelection,.briefFields,.briefRow,.briefTools,.briefProjects,.top,.taskDeadline,.briefGuide'
      const nodes=[...document.querySelectorAll(selector)]
      return nodes.filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1).map(el=>el.className)
    })
    assert.deepEqual(errors,[],label)
    await original.shot(label)
  }
  return {files:original.files,shot}
}

/** 三档逐一建立独立临时库。证据仅保留原任务、尝试和影响的数量，以及本机比对结论，不序列化原表。 */
async function run(width){
  const ui=await startBrief(width,preview)
  const {page,app,errors}=ui
  try{
    const {immutable,...before}=await evidence(ui)
    await enterBrief(ui)
    if(preview){
      assert.deepEqual(errors,[])
      console.log('已打开全新项目简报。前六项为评审样本，另有空项目和独立项目。商城仅运行本地模拟。')
      if(!process.argv.includes('--check-preview'))await app.waitForEvent('close',{timeout:0})
      return
    }
    // 先验原业务不受移动和确认影响，再复测撤权及跨项目意图。后者按用户选择明确建立两份新草案。
    Object.assign(ui,captures(page,width))
    const comparison=await compare(ui)
    const impact=await priorities(ui,{immutable,...before})
    const location=await original(ui)
    const access=await guard(ui)
    const {immutable:current,...after}=await evidence(ui)
    assert.ok(current===immutable,'查询、手调、影响、改期或回跳改写了原任务、审批、队列或记忆')
    assert.deepEqual(after,{...before,影响记录:before.影响记录+1,期限记录:before.期限记录+2})
    const drafts=await separate(ui)
    assert.equal(app.windows().length,1)
    assert.equal(app.windows()[0],page)
    assert.deepEqual(errors,[])
    return {宽度:width,高度:900,主窗口数:1,模式:'全新虚构库，实窗自动操作，仅本机模拟',
      比较:comparison,手调与影响:impact,原任务:location,授权:access,开始:before,拆单前:after,
      任务队列审批与任职记忆未变:true,独立草案:drafts,页面异常:errors.length,截图:ui.files}
  }finally{await finishBrief(ui)}
}

if(preview)await run(1280)
else{
  mkdirSync(output,{recursive:true})
  const results=[]
  for(const width of [1440,1280,1024]){
    const result=await run(width)
    results.push(result)
    console.log('BRIEF-01 按次授权、排序、原任务和迟到回执通过',width)
  }
  writeFileSync(join(output,'核验结果.json'),JSON.stringify(results,null,2)+'\n')
}
