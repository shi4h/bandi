import assert from 'node:assert/strict'
import {readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,win32} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {isDeepStrictEqual as same} from 'node:util'
import {validRuntime} from './w20-cross-context.mjs'
import {identity} from './w20-project-originals.mjs'
import {bind,measure} from './w20-qualification.mjs'
import {usage} from './w20-window.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {review,verify,status,unchanged,finish} from './w20-org-expire-panel.mjs'
import {orgExpiryShots,orgExpiryProof,orgExpiryObservation} from './w20-org-expire-proof.mjs'

const names=orgExpiryShots['org-expire'].split(' '),proofName='org-expire-proof.json'

/** 实装沿用历史组的真实运行时检查；安装前只接受本轮专用环回主目录。两边都只核对形状，不读取路径或配置。 */
export function orgExpiryRuntime(stage,runtime){
  if(stage==='installed')return validRuntime(stage,runtime)
  if(stage!=='stage'||typeof runtime!=='string'||runtime.length>8192)return false
  try{
    const data=JSON.parse(runtime),keys=['home','python','cli','node','repo','binary','scratch']
    if(!same(Object.keys(data).sort(),keys.sort())||!keys.every(k=>typeof data[k]==='string'&&win32.isAbsolute(data[k])))
      return false
    return /^bandi-w20-loop-[a-z0-9_]{8}$/.test(win32.basename(win32.normalize(data.home)))&&
      /^bandi-questions-[a-z0-9_]{8}$/.test(win32.basename(data.scratch))
  }catch{return false}
}

/** 仅在主控本轮首次打开的空工作区验两次，拒绝上次失败的目录。返回原件复查函数，身份只在内存保存。 */
function guard({mode,stage,runtime,output}){
  if(mode!=='org-expire'||process.env.BANDI_W20_CANDIDATE!=='1'||stage!==process.env.BANDI_WIN_ACCEPTANCE)
    throw Error('ORG_EXPIRE_MODE')
  if(runtime!==process.env.BANDI_CODEX_RUNTIME||!orgExpiryRuntime(stage,runtime))throw Error('ORG_EXPIRE_RUNTIME')
  const root=tmpdir()
  if(!/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))||output!==join(root,'shots'))throw Error('ORG_EXPIRE_ROOT')
  const ids=()=>[identity(root),identity(output)],initial=ids()
  // 失败批有时只有一份旁证或空工作目录，不能再次启动并补发。
  const used=/^(?:workspace-w20\.json$|\.w20-created$|bandi-org-|.*-proof\.json$|result\.json$|failed\.json$|failure\.json$)/i
  if(readdirSync(root).some(name=>used.test(name))||readdirSync(output).length)throw Error('ORG_EXPIRE_USED')
  return ()=>{
    if(tmpdir()!==root||!same(initial,ids()))throw Error('ORG_EXPIRE_IDENTITY')
  }
}

/** 截图时隐藏正文、输入框和身份，只保留固定虚构的甲乙规则及可操作性。未属于本轮原件的图不能写入。 */
async function shot({ui,output,check},index){
  const {page}=ui
  check()
  safeJson(await page.locator('body').innerText())
  const hidden='textarea,input[type=text],span[title],.source>small,.msg'
  const png=await page.screenshot({scale:'css',mask:[page.locator(hidden)],maskColor:'#d9dbe6',
    style:hidden+'{color:transparent!important;background:#d9dbe6!important;text-shadow:none!important}'})
  const file=join(output,names[index]+'.png')
  writeFileSync(file,png,{flag:'wx'})
  checkImage(file,[1440,1280,1024][index])
}

/** 锁定计量原件。第二次只能在同一文件末尾追加完整的四题，回看、取消与退出都不能补发或替换字节。 */
function freeze(profile,count,first){
  const path=join(profile,'meter.jsonl'),id=identity(path,true),bytes=readFileSync(path)
  const rows=usage(profile,Array(count).fill('verify'))
  if(first&&(!same(first.id,id)||!bytes.subarray(0,first.bytes.length).equals(first.bytes)||
    !same(rows.slice(0,4),first.rows)))throw Error('ORG_EXPIRE_PREFIX')
  return {id,bytes,rows,check(){
    if(!same(id,identity(path,true))||!bytes.equals(readFileSync(path)))throw Error('ORG_EXPIRE_EXTRA')
  }}
}

/** 保持原页和原尺寸等验证自然过期，先拍下实际控件状态再从原服务只读复核。不得点旧发送、重开或主动刷新。 */
async function expire(work,panel,first){
  const {action,confirm,modal}=panel
  const remaining=first.at-Date.now(),start=performance.now()
  assert.ok(Number.isSafeInteger(remaining)&&remaining>0&&remaining<=120000)
  await shot(work,0)
  await sleep(Math.max(0,first.at-Date.now()-2400))
  assert.ok(await confirm.isChecked()&&await action.isVisible()&&await action.isEnabled()&&Date.now()<first.at)
  await sleep(Math.max(0,first.at-Date.now()+2100))
  const elapsed=Math.round(performance.now()-start)
  assert.ok(elapsed>=remaining+1500&&elapsed<=remaining+30000&&Date.now()>=first.at)
  assert.ok(Math.abs(elapsed-(Date.now()-first.at+remaining))<=1000)
  // 旧版通用失败提示不能算作到期说明。读完原位表现再换宽度，不允许靠宽度变化重建核对框。
  const stale=await action.isVisible()&&await action.isEnabled()
  const notice=await modal.getByText(/到期|过期/).first().isVisible()
  await unchanged(panel)
  await resize(work.ui,1280)
  await unchanged(panel)
  await shot(work,1)
  assert.ok(['idle','blocked'].includes((await status(panel)).state))
  return {初始剩余毫秒:remaining,实际等待毫秒:elapsed,旧发送可点:stale,原位到期:notice,服务端已失效:true}
}

/** 同一任职只改引用的规则。分别观测两次核对，首轮可确认但不投递，次轮不能代本人重勾，结束后查零问答。 */
async function observe(work){
  const {ui,check}=work,{page,profile}=ui
  const panel=await review(page)
  check()
  const first=await verify(panel,0),meter=measure(profile),prefix=freeze(profile,4)
  const expired=await expire(work,panel,first)
  await resize(ui,1024)
  meter.check()
  prefix.check()
  check()
  // 在第二轮只看原始状态，不能为了验证旧勾选是否生效尝试提交。新核对号和新期限都须有直接依据。
  const second=await verify(panel,1),last=freeze(profile,8,prefix)
  assert.ok(first.ticket!==second.ticket&&second.at>first.at)
  const carried=await panel.confirm.isChecked(),enabled=await panel.action.isEnabled()
  assert.ok(await panel.action.isVisible()&&await panel.confirm.isVisible())
  await shot(work,2)
  assert.ok(Date.now()<second.at)
  await finish(panel)
  check()
  last.check()
  return {last,proof:{项目:1,同一任职:true,同一面板:true,规则:2,先后选段:['甲','乙'],原文一致:true,
    首轮默认未勾选:true,到期前可点:true,...expired,新核对号:true,换规则后仍勾选:carried,换规则后发送可点:enabled,
    验证:8,发送点击:0,本题:0,本任职记录:0,重看计量新增:0,额外窗口:0,截图:names.map(n=>n+'.png')}}
}

/** 仅普通工作区一库一启。两批独立四证之外不得出现任何请求，失败保留独立旁证并抛短码，不能进入成功归档。 */
export async function orgExpire({mode,launch,output,stage,runtime}){
  const locked=guard({mode,stage,runtime,output}),local=stage==='stage'
  const ui=await launch({mode:'desk',runtime})
  let result,watch
  try{
    locked()
    assert.ok(dirname(ui.root)===tmpdir()&&/^bandi-org-[a-zA-Z0-9]{6}$/.test(basename(ui.root)))
    assert.ok(ui.git===true&&ui.acceptance==='desk'&&!ui.project&&ui.projectDelivery===false)
    watch=watchMainWindow(ui)
    const original=bind(ui,output,false)
    const check=()=>{locked();original(ui);watch.check()}
    ui.page.setDefaultTimeout(15000)
    await resize(ui,1440)
    result=await observe({ui,output,check})
    check()
    assert.deepEqual(ui.errors,[])
  }finally{
    watch?.end()
    await ui.app.close()
  }
  confirmTrialExit(ui.child)
  locked()
  const {last,proof}=result
  last.check()
  // 环回的合成用量即使有数字也只记未知，绝不能被后续真实计量汇总接纳。
  const ledger=local?{环回:last.rows.map(row=>({...row,实报Token:null}))}:{实传:last.rows}
  const data={操作:'脚本代点',来源:local?'原生客户端环回合成答复':'真实第三方 Codex',结果:{...proof,...ledger}}
  const failure=orgExpiryObservation(mode,data,stage)
  if(!local&&!failure)orgExpiryProof(mode,data,()=>{})
  writeFileSync(join(tmpdir(),proofName),safeJson(data),{flag:'wx'})
  if(failure)throw Error(failure)
  return data
}
