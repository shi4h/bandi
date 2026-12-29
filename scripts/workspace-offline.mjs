import assert from 'node:assert/strict'
import {offlineWorkbench} from './workspace-offline-app.mjs'
import {checkWorkspaceIsolation} from './workspace-isolation-check.mjs'
import {checkWorkspaceChat,restoredChat} from './workspace-chat-check.mjs'
import {checkSeries,restoredSeries,checkLoss,checkChange} from './workspace-series-check.mjs'
import {checkWorkspaceLoad,checkOfflineComposition} from './workspace-load-check.mjs'
import {prepareDevelopment,checkDevelopment,checkUndo,restoredDevelopment,resumeReview,verifyRecheck} from './workspace-development-check.mjs'
import {screen,chooseEngine} from './workspace-check-common.mjs'
import {checkWorkspaceDocument,checkWorkspaceDocumentRestored} from './workspace-document-check.mjs'
import {checkWorkspaceMemory,checkWorkspaceMemoryRestored} from './workspace-memory-check.mjs'
import {seedWorkspaceContext,checkWorkspaceContext,checkWorkspaceContextRestored} from './workspace-context-check.mjs'

/** 用同一实窗驱动跑离线客户端。版本与实装标志任一不符都不允许走模拟回执，不能触发真实客户端。 */
async function checkPersonal(w,name) {
  const count=name==='context'?10:0
  if(count){
    await w.run(async()=>{})
    await seedWorkspaceContext({root:w.root,count})
  }
  const audit=count?checkWorkspaceContext:name==='memory'?checkWorkspaceMemory:checkWorkspaceDocument
  const restore=count?checkWorkspaceContextRestored:name==='memory'?checkWorkspaceMemoryRestored:checkWorkspaceDocumentRestored
  await w.run(async ui=>{
    await chooseEngine(ui)
    assert.ok(!ui.report.原件&&ui.report.客户端.Codex==='1.0.0'&&!ui.report.允许真实发送)
    try{
      ui.report.首轮=await audit(ui.page,ui.app,{...ui,count,send:true,offlineQuick:name==='quick'})
    }catch(error){
      console.log(await screen(ui.page))
      if(/^[A-Z_]+$/.test(error.message))console.log('离线检查分类',error.message)
      throw error
    }
  })
  await w.run(async ui=>{ui.report.冷启=await restore(ui.page,ui.app,{...ui,count})})
}

/** 独立开发版本只走协议替身。与安装版脚本分开，省却实际用量，不能作为真实客户端的验收材料。 */
async function check(name){
  const recheck=name==='resume-review'
  const w=await offlineWorkbench({failSecondReview:recheck})
  w.report.检查项=name
  w.report.允许真实发送=false
  try{
    if(['document','memory','context','quick'].includes(name))await checkPersonal(w,name)
    else if(name==='isolation')await checkWorkspaceIsolation(w,true)
    else if(name==='composition')await checkOfflineComposition(w)
    else if(name.startsWith('load-')){
      const run=w.run
      w.run=work=>run(async ui=>{
        try{return await work(ui)}
        catch(error){console.log(await screen(ui.page));throw error}
      })
      await checkWorkspaceLoad(w,Number(name.at(-1)),{offline:true})
    }
    else if(name.startsWith('series-')||name==='loss'){
      const row=await w.run(async ui=>{
        try{return await (name==='loss'?checkLoss(ui):checkSeries(ui,Number(name.at(-1))))}
        catch(error){
          console.log(await screen(ui.page))
          console.log('可见状态',await ui.page.locator('[data-state]').evaluateAll(rows=>rows.map(row=>row.dataset.state).filter(s=>/^[\p{Script=Han}]+$/u.test(s))))
          throw error
        }
      })
      await w.run(ui=>name==='loss'?checkLoss(ui,row):restoredSeries(ui))
    }
    else if(name==='change'){
      const item=await w.run(async ui=>{
        try{return await checkChange(ui)}
        catch(error){console.log(await screen(ui.page));throw error}
      })
      await w.run(ui=>checkChange(ui,item))
    }
    else if(name==='chat'){
      const item=await w.run(ui=>checkWorkspaceChat(ui,{offline:true}))
      await w.run(ui=>restoredChat(ui,item))
    }
    else if(recheck||['development','undo'].includes(name)){
      const undo=name==='undo'
      const request=await w.run(async ui=>{
        ui.page.setDefaultTimeout(6500)
        try{
          const request=await prepareDevelopment(ui,{undo})
          await (undo?checkUndo:checkDevelopment)(ui,request,{offline:true,failOnce:recheck})
          return request
        }catch(error){
          console.log(await screen(ui.page))
          const alert=await ui.page.locator('.queueDetails [role="alert"]').first().textContent({timeout:400}).catch(()=>'')
          if(alert&&/^[\p{Script=Han}a-zA-Z0-9 ，。、《》「」·（）：“”！-]{1,200}$/u.test(alert))console.log('离线核对提示',alert)
          throw error
        }
      })
      if(recheck){
        await w.run(async ui=>{
          try{await resumeReview(ui,request)}
          catch(error){console.log(await screen(ui.page));throw error}
        })
        await w.run(ui=>verifyRecheck(ui,request))
      }else await w.run(ui=>restoredDevelopment(ui,request,undo))
    }
    w.save()
  }catch(error){
    w.save(error)
    process.exitCode=1
  }
}
const modes=process.argv.slice(2)
assert.ok(modes.length&&modes.every(mode=>['load-0','load-1','load-4','development','resume-review','undo','chat','document','memory','context','series-1','series-2','loss','change','isolation','composition','quick'].includes(mode)))
for(const name of modes)await check(name)
