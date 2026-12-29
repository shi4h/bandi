import assert from 'node:assert/strict'
import {lstatSync,readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {validRuntime} from './w20-cross-context.mjs'
import {identity} from './w20-project-originals.mjs'
import {bind} from './w20-qualification.mjs'
import {usage} from './w20-window.mjs'
import {safeJson,checkImage} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {directCapacity,directChatShots,directStages} from './w20-direct-chat-proof.mjs'

/** 只由实装控制器创建一个独占空批，拒绝环回、重用工作区和另一批次的凭据、截图或失败记录。 */
export function newBatch({mode,stage,output,runtime}){
  const capacity=directCapacity(mode),root=tmpdir()
  if(stage!=='installed'||process.env.BANDI_WIN_ACCEPTANCE!==stage||
    process.env.BANDI_W20_CANDIDATE!=='1'||process.env.BANDI_CODEX_RUNTIME!==runtime||
    !validRuntime(stage,runtime))throw Error('DIRECT_CHAT_RUNTIME')
  if(!/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))||output!==join(root,'shots'))throw Error('DIRECT_CHAT_ROOT')
  const initial=[identity(root),identity(output)]
  const used=/^(?:workspace-w20\.json$|\.w20-created$|bandi-org-|.*-proof\.json$|result\.json$|failed\.json$|failure\.json$)/i
  if(readdirSync(root).some(name=>used.test(name))||readdirSync(output).length)throw Error('DIRECT_CHAT_USED')
  return {mode,stage,output,runtime,capacity,root,initial,files:[],answers:[],personal:''}
}

/** 从初次启动起按原目录和启动凭证锁定同一库。只用登记的物理身份，不读登记内容，不复用上次的页面。 */
function lock(work,ui){
  const {root,initial,output}=work
  if(tmpdir()!==root||dirname(ui.root)!==root||!/^bandi-org-[a-zA-Z0-9]{6}$/.test(basename(ui.root))||
    ui.git!==true||ui.project||ui.projectDelivery!==false||ui.acceptance!=='desk')throw Error('DIRECT_CHAT_DESK')
  const ids=()=>[identity(root),identity(output),identity(join(root,'workspace-w20.json'),true),identity(join(root,'.w20-created'))]
  if(!work.bound){
    const original=bind(ui,output,false),prior=ids()
    assert.ok(same(initial,prior.slice(0,2)))
    work.bound=current=>{
      original(current)
      if(tmpdir()!==root||!same(ids(),prior))throw Error('DIRECT_CHAT_CHANGED')
    }
  }
  work.bound(ui)
}

/** 按原控制器启动或重开。第二次进入前先核实旧进程已经退出且计量原件未变，失败批不得自动补发。 */
export async function withinDesk(work,launch,inspect){
  if(work.bound){
    work.bound(work.ui)
    checkMeter(work)
  }
  const ui=await launch({mode:'desk',runtime:work.runtime})
  let watch
  try{
    lock(work,ui)
    watch=watchMainWindow(ui)
    work.ui=ui
    work.check=()=>{
      work.bound(ui)
      watch.check()
      assert.ok(ui.errors.length===0)
    }
    ui.page.setDefaultTimeout(15000)
    work.check()
    await inspect(work)
    work.check()
  }finally{
    watch?.end()
    await ui.app.close()
  }
  confirmTrialExit(ui.child)
  work.bound(ui)
  checkMeter(work)
}

/** 从队列到个人问答只允许同一计量文件追加，任何重开或核对时的未知请求和文件替换都立即中止。 */
export function checkMeter(work,count=20){
  const {ui:{profile},mode,meter}=work
  const path=join(profile,'meter.jsonl')
  if(count===0){
    if(meter||lstatSync(path,{throwIfNoEntry:false}))throw Error('DIRECT_CHAT_EARLY')
    return
  }
  const stages=directStages(mode)
  if(!Number.isSafeInteger(count)||count<1||count>stages.length)throw Error('DIRECT_CHAT_METER')
  const rows=usage(profile,stages.slice(0,count)),id=identity(path,true),bytes=readFileSync(path)
  // 完整回执未变也要核对原始字节，防止重开时重写相同数字或在另一文件重复收件。
  if(meter&&(!same(id,meter.id)||!meter.bytes.equals(bytes.subarray(0,meter.bytes.length))||
    !same(rows.slice(0,meter.rows.length),meter.rows)||count===meter.rows.length&&!bytes.equals(meter.bytes)))
    throw Error('DIRECT_CHAT_CHANGED')
  work.meter={id,bytes,rows}
}

/** 只截取本次主窗的固定档位，遮挡题面、原答复和任务长短号。主聊历史与队列明细都禁止输出模型正文。 */
export async function shot(work,index){
  const {ui:{page},tasks,files,mode,output}=work
  work.check()
  const width=[1440,1280,1024,1024][index],name=directChatShots[mode].split(' ')[index]+'.png'
  assert.equal(index,files.length)
  assert.ok(await page.evaluate(w=>{
    const regions='.feed,.top,.side,.review,dialog[open],.queueDetails,.queueCard'
    return innerWidth===w&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(regions)]
      .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1)
  },width))
  const privateFields='textarea,input[type=text],span[title],.source>small,.history .msg,.history .user,.questionBody p,.queueExcerpt,[data-reading-input],[data-reading-answer]'
  const mask=[page.locator(privateFields)]
  let text=await page.locator('body').innerText()
  for(const item of tasks){
    for(const value of item.id?[item.id,item.id.slice(0,8),item.tag]:[item.tag]){
      mask.push(page.getByText(value))
      text=text.replaceAll(value,'虚构')
    }
  }
  safeJson(text)
  const png=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6',
    style:privateFields+'{color:transparent!important;background:#d9dbe6!important;text-shadow:none!important}'})
  work.check()
  writeFileSync(join(output,name),png,{flag:'wx'})
  checkImage(join(output,name),width)
  files.push(name)
}
