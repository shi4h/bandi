import assert from 'node:assert/strict'
import {windowEvidence} from './window-evidence.mjs'
import {fixture} from './org-fixture.mjs'
import {button} from './home-check.mjs'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {checkExit} from './recovery-exit.mjs'
import {checkQueueRecovery} from './recovery-queue.mjs'
import {checkLocation} from './recovery-location.mjs'
import {checkDocument} from './recovery-document.mjs'
import {checkTerminals} from './recovery-terminals.mjs'
import {checkCommandRecovery} from './recovery-command.mjs'

const widths=[1440,1280,1024]
const checks=[
  ['退出与取消',checkExit],['手动终端',checkTerminals],['个人文档',checkDocument],
  ['额度与迟到回报',checkQueueRecovery],['窗口与权限',checkLocation],['命令中断',checkCommandRecovery]
]

/** 预览只生成本次虚构申请。指定 --reopen 时等原进程完全退出后重开一次，绝不接受外部库路径或自动批准。 */
async function preview(){
  const data=await fixture({approval:true,recovery:true,noGit:true})
  const reopen=process.argv.includes('--reopen')
  for(let round=0;round<=(reopen?1:0);round++){
    // 只有本轮夹具能重开自己创建的测试目录，不允许命令行指定任意资料位置。
    const app=round?await data.reopen():data.app
    try{
      const ui=await attach({...data,app},1280)
      await button(ui.page.locator('nav.side'),'导出服务').waitFor()
      // 首次由明确的演练入口选择项目。第二次保留真实恢复结果，不能代替用户重选项目或调度。
      if(!round)await button(ui.page.locator('nav.side'),'导出服务').click()
      if(process.argv.includes('--check-preview')){
        await ui.page.getByRole('region',{name:'项目负责人对话'}).waitFor()
        assert.equal(app.windows().length,1)
        assert.deepEqual(ui.errors,[])
      }else{
        // 手工体验没有自动关窗或超时同意，只有本人真正退出后才继续。
        console.log('REC-01 本机演练。所有操作仅限本次虚构样本。'+(reopen&&!round?'本次退出后将重开一次。':''))
        await app.waitForEvent('close',{timeout:0})
      }
    }finally{await finishFiles({app,profile:data.profile})}
  }
}

/** 将所有成功重开的窗口记录交给本次核验目录。各档必须都有图片，历史记录不参与本轮计数。 */
function finishRecovery(trial,record){
  const rows=checks.flatMap(([key])=>{
    assert.deepEqual(record[key].map(row=>row.宽度),widths)
    for(const row of record[key])assert.ok(row.高度===900&&row.截图.length)
    return record[key]
  })
  // 只在所有核对和清理都完成后汇总，避免将不完整的一轮列为通过。
  const count=rows.reduce((total,row)=>total+row.截图.length,0)
  assert.equal(trial.finish({...record,截图数:count},rows),count)
  console.log('REC-01 完成 '+rows.length+' 组隔离窗口核查，核对 '+count+' 张截图。')
}

/** 按窗口顺序核验以免键盘和焦点相互干扰。每个入口独立建包，只有该轮可重开自己的服务或进程。 */
async function exercise(){
  const trial=windowEvidence('退出与恢复'),stage=trial.output
  const record={开始:new Date().toISOString(),平台:process.platform,架构:process.arch,
    观察范围:'本机独立库与虚构资料。窗口替代系统确认框的用户选择，计数来自实际提示参数。任务回合均在本地模拟，未恢复真实客户端。'}
  // 场景运行器按档建立自己的隔离包，上一档的申请、草稿和终端不能成为下一档的前置。
  for(const [key,run] of checks){
    record[key]=[]
    for(const width of widths){
      const row=await run(width,stage)
      record[key].push(row)
      // 只有包括重开后的断言和进程清理都完成，才向运行者报告该档通过。
      console.log('REC-01',key,width,'通过')
    }
  }
  record.结束=new Date().toISOString()
  finishRecovery(trial,record)
}

if(process.argv.includes('--preview'))await preview()
else await exercise()
