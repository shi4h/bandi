import assert from 'node:assert/strict'
import {lstatSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {identity} from './w20-project-originals.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {briefDeskProof,briefDeskShots} from './w20-brief-desk-proof.mjs'
import {setup} from './w20-brief-desk-setup.mjs'
import {compare} from './w20-brief-desk-compare.mjs'
import {button} from './home-check.mjs'

const names=briefDeskShots['brief-desk'].split(' ')

/** 只绑定本次新签发的普通工作区，使用控制器目录和登记文件的物理身份，不打开工作数据库或读取登记原文。 */
function fresh({mode,stage,output}){
  const parent=tmpdir()
  assert.ok(mode==='brief-desk'&&['stage','installed'].includes(stage)&&stage===process.env.BANDI_WIN_ACCEPTANCE&&
    process.env.BANDI_W20_CANDIDATE==='1'&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  const dirs=()=>[identity(parent),identity(output)],initial=dirs()
  assert.ok(!readdirSync(output).length&&!readdirSync(parent).some(name=>/^bandi-org-/i.test(name)))
  for(const entry of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(parent,entry),{throwIfNoEntry:false}))
  // 实装与预检都走同一普通角色，不接收模拟、双仓执行通道和已存在的手动目录。
  return ui=>{
    const {root,profile}=ui
    assert.ok(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile')&&
      ui.acceptance==='desk'&&ui.git===true&&!ui.project&&ui.projectDelivery===false)
    const anchors=()=>[identity(root),identity(profile),identity(join(parent,'workspace-w20.json'),true),identity(join(parent,'.w20-created'))]
    const before=anchors()
    // 每次采样和退出后都不应创建计量文件，连没有记录的空文件也拒绝。
    return ()=>{
      assert.ok(tmpdir()===parent&&same(dirs(),initial)&&same(anchors(),before))
      assert.ok(!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
    }
  }
}

/** 仅对本普通主进程启用已有数字探针，绝不碰应答。返回甲乙和未选范围的总次数，不向页面暴露任何表或项目编号。 */
async function meter(ui,op,ids=[]){
  return ui.app.evaluate(({app},{profile,op,ids})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile||'briefProbe' in globalThis)throw Error('BRIEF_DESK_ROLE')
    if(op==='begin'){
      if('__T15_READS__' in globalThis)throw Error('BRIEF_DESK_EXTRA')
      Object.defineProperty(globalThis,'__T15_READS__',{value:new Map(),configurable:true})
      return true
    }
    const values=globalThis.__T15_READS__
    if(!(values instanceof Map))throw Error('BRIEF_DESK_METER')
    if(op==='end'){
      values.clear()
      return delete globalThis.__T15_READS__
    }
    // 未选择的项目即使不显示在简报，实际读取也必须计入反例。不得用项目总数抵销多查或漏查。
    if(op!=='read'||ids.length!==2||new Set(ids).size!==2)throw Error('BRIEF_DESK_PAIR')
    let other=0
    for(const [key,value] of values)if(!ids.includes(key))other+=value
    return [values.get(ids[0])??0,values.get(ids[1])??0,other]
  },{profile:ui.profile,op,ids})
}

/** 仅允许读数在已明确生成或确认影响后同步递增一次。取消、手调、撤销、显示和复核都不能代替生成。 */
export function checkReads(seen,values,increase){
  const n=seen.length+Number(increase)
  assert.ok(n<=5&&same(values,[n,n,0]))
  if(increase)seen.push(values)
}

/** 使用固定宽度的原窗留图。校验可读区域并遮挡编辑内容和统计时间，仅留虚构项目名、相对任务编号与比较依据。 */
async function picture(work,index){
  const {ui,page,guard,output,files,resize}=work
  guard()
  assert.ok(index===files.length&&index<names.length)
  const width=Number(names[index].split('-').at(-1))
  await resize(ui,width)
  const focus=page.locator(index<2?'.orgCreateSummary':'section[aria-label="简报结果"]')
  await focus.scrollIntoViewIfNeeded()
  assert.ok(await focus.evaluate((el,width)=>{
    const areas='.feed,.side,.top,dialog[open],dialog[open] .choices,.briefSelection,.briefFields,.briefRow,.briefTools,.briefProjects'
    const nodes=[document.documentElement,...document.querySelectorAll(areas)]
    const rect=el.getBoundingClientRect()
    return innerWidth===width&&innerHeight===900&&rect.top>=-1&&rect.bottom<=innerHeight+1&&
      nodes.every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
  },width))
  // 置顶创建对话框可能覆盖截图遮罩，同时使用只作用于截图的样式。未识别的路径或完整身份直接拒绝留图。
  safeJson(await page.locator('body').innerText())
  const hidden='textarea,input[type=text],span[title],.source>small,.orgPick .small,.briefRow small'
  const style=hidden+'{color:transparent!important;background:#d9dbe6!important;text-shadow:none!important}'
  const bytes=await page.screenshot({scale:'css',mask:[page.locator(hidden)],maskColor:'#d9dbe6',style})
  const name=names[index]+'.png',file=join(output,name)
  guard()
  writeFileSync(file,bytes,{flag:'wx'})
  checkImage(file,width)
  files.push(name)
}

/** 在本次普通主窗建立三项目并核查实际读数。探针只活在本轮，失败也释放，不增加任何应用桥或记录原文。 */
async function exercise(work){
  const {ui,page,resize,guard}=work,reads=[]
  page.setDefaultTimeout(16000)
  await resize(ui,1440)
  await button(page,'AI 组织').waitFor()
  assert.equal(await meter(ui,'begin'),true)
  try{
    const shot=index=>picture(work,index)
    const {roles,plans,before,ids}=await setup({page,shot})
    // 每轮计数均绑定实际队列对应的项目，不能借卡面上的未知编号解释额外查询。
    const count=async increase=>{
      guard()
      checkReads(reads,await meter(ui,'read',ids),increase)
    }
    await count(false)
    const seen=await compare({page,shot,plans,before,ids,count})
    const {capacity,tasks}=before
    return {项目:roles.length,首任:roles.slice(0,2),已确认任务:plans.length,按次查询:reads,...seen,并发名额:capacity,
      额度:tasks.reduce((n,t)=>n+t.budget.limit,0),尝试:tasks.reduce((n,t)=>n+t.attempts,0),
      预留:tasks.reduce((n,t)=>n+t.budget.held,0),已用:tasks.reduce((n,t)=>n+t.budget.used,0)}
  }finally{assert.equal(await meter(ui,'end'),true)}
}

/** 只启一次本批普通桌面，固定空运行时。窗口退出并核实原目录和图片后才允许生成脱敏证明，不补跑、不查库。 */
export async function briefDesk({mode,stage,launch,output}){
  const bind=fresh({mode,stage,output}),files=[]
  const {watchMainWindow,resize,confirmTrialExit}=await import('./win-window.mjs')
  const ui=await launch({mode:'desk',runtime:'{}'})
  let watch,guard,opened,observed
  try{
    watch=watchMainWindow(ui)
    guard=bind(ui)
    guard()
    observed=await exercise({ui,page:ui.page,resize,guard,output,files})
    opened=watch.check()
    assert.equal(ui.errors.length,0)
  }finally{
    watch?.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  // 原件不变、未启动问答计量、无额外主窗和无清单外文件同时成立才能报告零外发。
  guard()
  assert.ok(same(readdirSync(output).sort(),files.slice().sort()))
  const report={操作:'脚本代点',来源:'本机业务核对',主窗新增:opened,结果:{
    原生角色:ui.acceptance,有Git:ui.git,双仓绑定:Number(ui.projectDelivery),...observed,外发:0,截图:files}}
  briefDeskProof(mode,report)
  safeJson(report)
  return report
}
