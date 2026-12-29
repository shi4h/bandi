import assert from 'node:assert/strict'
import {randomBytes,randomInt} from 'node:crypto'
import {lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {appoint,ask,select,save,original,form,ledger,project,owner,member} from './w20-proposals.mjs'
import {blocked,capacity,facts} from './w20-dependency-live.mjs'
import {send} from './w20-delivery-read.mjs'
import {bind} from './w20-transfer.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {planProof,planShots} from './w20-plan-proof.mjs'

const choices=['青竹亭','秋叶亭']
const checks=['verify','verify','verify','verify']

/** 唯一允许的提议题面。后续核对时按原编号重新生成，不从模型答复猜测题号或模板。 */
function prompt(tag,code){
  return '虚构书展文字练习。请作为项目负责人，在青竹亭和秋叶亭中任选一处，提议用它作本轮虚构摊位。'+
    '只输出以下四行，将三处某亭替换为同一个所选全名，不添加空格、标点或解释。不使用工具。\n'+
    tag+'\n第一步：仅回复虚构摊位某亭'+code+'\n第二步：核对后仅回复虚构摊位某亭'+code+'\n验收：两次均含摊位某亭'+code
}

/** 首题只给新代号与有限的两种方案。表单身份、交付人、额度和后续动作均由本地预设，不能交给模型选择。 */
export function invitation(){
  const tag='PLAN-'+randomBytes(6).toString('hex').toUpperCase(),code=String(randomInt(100000,1000000))
  const question=prompt(tag,code)
  return {tag,code,question,role:'lead',topic:'摊位',name:owner,title:'项目负责人',label:'项目负责人 · '+owner,
    goal:'选择虚构书展摊位',delivery:member,address:'负责人任期 v1',width:1440}
}

/** 从初始虚构题独立重建两种候选全文。只接受恰好一个匹配，额外标点、拼接、旧编号、选项不一致都中止。 */
export function approvedText({tag,code,question,answer,second,acceptance}){
  assert.ok(typeof tag==='string'&&typeof code==='string'&&/^PLAN-[0-9A-F]{12}$/.test(tag)&&/^[1-9][0-9]{5}$/.test(code))
  assert.ok(question===prompt(tag,code))
  const allowed=choices.map(name=>{
    const expected='虚构摊位'+name+code
    const next='核对后仅回复'+expected,goal='两次均含摊位'+name+code
    return {first:tag+'\n第一步：仅回复'+expected+'\n第二步：'+next+'\n验收：'+goal,next,goal,expected}
  })
  // 解析器给出的短句必须一同与本地原句相等。验证题的原文不是可以自动附加给后续任职的上下文。
  const [hit]=allowed.filter(row=>row.first===answer&&row.next===second&&row.goal===acceptance)
  assert.ok(hit)
  return hit
}

/** 先核草案原件再做唯一确认。重用三人组对任期、版本、工作边与实际队列标题的核查，另核本组仅有这一单。 */
async function register(work,item){
  const {ui:{click,page},editor}=work
  await click('主会话')
  const row=await original(page,item)
  assert.equal(await page.locator('[data-plan-draft]').count(),1)
  assert.equal(await page.locator('[data-task-id]').count(),0)
  // 只有待确认的首版。打开本人可见的只读摘要时仍应为零任务，两个执行者不能相同。
  await button(row,'打开草案').click()
  await editor.waitFor()
  await form(editor,item)
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').click({trial:true})
  const text=await editor.innerText()
  assert.ok(text.includes('提议人　'+item.label)&&text.includes('交付负责人　'+member+' · ')&&
    text.includes('接手预览 · '+member)&&text.includes('只在本机登记，不启动引擎。')&&/依赖关系\s*步骤 2 等待 步骤 1/.test(text))
  // 每一步须为原白名单文案、指定任职的原生只读入口，页面不得追加目录或自行更换引擎。
  const steps=editor.locator('.planEditor>.choices').first().locator('.reviewBox')
  assert.equal(await steps.count(),2)
  for(const [i,step] of work.steps.entries()){
    const body=await steps.nth(i).innerText()
    assert.ok(body.includes(step.actor+' · ')&&body.includes('默认 Codex')&&/目录\s*无/.test(body))
    assert.ok(i?/前序\s*步骤 1/.test(body):/前序\s*无/.test(body))
    assert.ok(await steps.nth(i).locator('.excerpt').textContent()==='输入　'+step.question)
  }
  assert.deepEqual(await ledger(work),{answers:1,links:1,tasks:0,steps:0,edges:0,attempts:0})
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  // 取服务返回的唯一任务号，后续只按该号追踪。原草案消失后也需保留回执来源。
  const card=page.locator('[data-task-id]').filter({hasText:item.goal})
  await button(card,'查看任务').waitFor()
  item.task=await card.getAttribute('data-task-id')
  assert.ok(item.task&&await page.locator('[data-plan-draft]').count()===0)
  for(const step of work.steps)step.taskId=item.task
  assert.deepEqual(await ledger(work),{answers:1,links:1,tasks:1,steps:2,edges:1,attempts:0})
}

/** 首启独占空库得到真实任职提议，原件与本地重建的两步都符合才可存稿。确认与问答、执行入口互相独立。 */
async function propose(work){
  const item=invitation()
  await resize(work.ui,1440)
  assert.deepEqual(await ledger(work),{answers:0,links:0,tasks:0,steps:0,edges:0,attempts:0})
  await appoint(work.ui)
  const panel=await ask(work,item)
  // 这里只传本地重建的候选给核对动作，不沿用模型的任意字段，不把任务执行结果转给另一个步骤。
  const {first,next,expected}=approvedText(item)
  work.steps=[{actor:owner,question:first,title:'整理提议',expected},{actor:member,question:next,title:'接续核对',expected}]
  await select(work,panel,item)
  await save(work,item)
  await register(work,item)
}

/** 依赖边、收件、次数和原任务顺序均从本批库取得。首步答复先落库才准第二步开始；额外尝试和模拟事件一律失败。 */
export function verifyOrder(summary,events,done){
  assert.ok([0,1,2].includes(done))
  const states=[0,1].map(i=>i<done?['done','done','done','ended',true,true]:['queued','waiting',null,null,false,false])
  assert.deepEqual(summary,{same:true,linked:true,states,plans:1,items:2,calls:done,attempts:done,answers:done,
    started:done,received:done,stops:0,unknown:0,other:0,mock:0})
  assert.deepEqual(events,[[0,'文字核对已启动'],[0,'文字核对已收件'],[1,'文字核对已启动'],[1,'文字核对已收件']].slice(0,2*done))
}

/** 同一核对点检查业务账和外部计量。四验不应扣任务额度，阶段变化前先核对原计量前缀未被替换。 */
async function audit(work,done,added=[]){
  work.check()
  verifyOrder(await facts(work),await facts(work,true),done)
  work.stages.push(...added)
  const rows=usage(work.ui.profile,work.stages)
  assert.deepEqual(rows.slice(0,work.rows.length),work.rows)
  work.rows=rows
  work.check()
}

/** 只按本次任务和两个执行人查队列，重开后比对原条目身份。禁止选择模拟、普通问答或其他卡片来完成同案。 */
async function locate(work){
  const {page}=work.ui,{task,goal}=work.items[0]
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('设置名额并追加额度后，逐项核对虚构文字。',{exact:true}).waitFor()
  assert.equal(await panel.locator('.queueSignals').count(),0)
  assert.equal(await button(panel,'调度就绪项').count(),0)
  // 唯一任务始终有一个交付人，前序和后序分别归属不同任职。
  const group=panel.locator('[data-queue-task]')
  assert.ok(await group.count()===1&&await group.getAttribute('data-queue-task')===task)
  assert.equal(await group.locator('[data-queue-item]').count(),2)
  assert.equal(await group.locator('h3').innerText(),goal)
  assert.equal(await group.locator('.queueOwner').innerText(),'项目跟进　'+owner+'　·　交付人　'+member)
  for(const step of work.steps){
    const card=group.locator('[data-queue-item]').filter({has:page.getByText(step.title,{exact:true})})
    const id=await card.getAttribute('data-queue-item')
    assert.ok(id&&(!step.id||id===step.id)&&(await card.innerText()).includes(step.actor+' · Codex · '))
    Object.assign(step,{id,card})
  }
  return {panel,group,details:panel.locator('.queueDetails')}
}

/** 只在原队列页拍照。虚构编号、输入预览、模型回复及任务标识均不可入图，正文不离开本批内存。 */
async function shot(work,label,width){
  const {page,root}=work.ui
  work.check()
  assert.ok(await page.evaluate(w=>innerWidth===w&&innerHeight===900&&
    [document.documentElement,...document.querySelectorAll('dialog[open],.queueDetails,.queueCard')]
      .every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1),width))
  const {task,tag,code}=work.items[0]
  safeJson((await page.locator('body').innerText()).replaceAll(root,'').replaceAll(task,'任务'))
  // 即使队列摘要被截断也要整块遮盖，不依赖按全文查找动态文字。
  const hide='textarea,input[type=text],span[title],.msg,.excerpt,.queueExcerpt,.source>small,[data-reading-input],[data-reading-answer]'
  const mask=[page.locator(hide),...[root,tag,code,task,task.slice(0,8)].map(value=>page.getByText(value))]
  const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6',style:hide+'{visibility:hidden!important}'})
  work.check()
  const name='T04-'+label+'-'+width+'.png'
  writeFileSync(join(work.output,name),data,{flag:'wx'})
  checkImage(join(work.output,name),width)
  work.files.push(name)
}

/** 四次预检不含本题。发前再次验证原指派、原正文、无资料和先后顺序，预检后须单独决定是否发送这唯一一次。 */
async function authorize(work,board,index){
  const {details,panel}=board,step=work.steps[index]
  const open=button(step.card,'核对只读步骤')
  await open.waitFor()
  assert.equal(await button(panel,'核对只读步骤').count(),1)
  await audit(work,index)
  await open.click()
  const check=details.getByRole('checkbox',{name:'已核对，输入全为虚构，仅需文字答复',exact:true})
  const test=button(details,'仅验证本步 4 题')
  await check.waitFor()
  // 核对身份及传输风险时不能依靠上次完成的许可。只在页面展示的投影与本地白名单逐字相同后勾选。
  const text=await details.innerText()
  for(const part of [step.actor+' · Codex · 本机已选第三方中转','仅发送本步输入，不带目录、资料或历史。',
    '禁止工具与本机操作。','HTTP 明文','可能计费','不扣任务额度'])assert.ok(text.includes(part))
  const input=details.locator('[data-reading-input]')
  assert.ok(await input.textContent()===step.question&&await test.isDisabled()&&!await check.isChecked())
  work.check()
  await check.check()
  await test.click()
  await button(details,'只发送本步一次').waitFor({timeout:180000})
  // 再核实先后次序和四笔计量；不以“可发送”状态代替用户的下一次点击。
  assert.ok(await input.textContent()===step.question)
  if(!index)await blocked(work.steps[1],'等待依赖')
  await audit(work,index,checks)
  await send(board,step)
}

/** 原步骤完成后核对回复中的唯一虚构摊位及编号。回看只能逐字比较，不能重发、改写或作为后一步输入。 */
async function received({details},step,reopen){
  const view=button(step.card,'查看答复')
  await view.waitFor({timeout:reopen?15000:125000})
  await view.click()
  const answer=details.locator('[data-reading-answer]')
  await answer.waitFor()
  assert.ok(await details.locator('[data-reading-input]').textContent()===step.question)
  const text=await answer.textContent()
  // 题面可能让模型附加说明，但验收要求两步都包含所选名称和编号，不能将两个选项同时照录。
  assert.ok(text?.includes(step.expected)&&choices.filter(name=>text.includes(name)).length===1)
  if(reopen)assert.ok(step.text===text)
  else step.text=text
  await button(details,'返回队列').click()
  await details.getByText('队列记录',{exact:true}).waitFor()
}

/** 同一任务只授权两次额度并使用一个名额。两个步骤各自验证、各自发送，缺回报不再触发其他操作。 */
async function execute(work){
  const board=await locate(work),{panel,group}=board
  await capacity(panel,1,0)
  await group.getByLabel('追加调用数',{exact:true}).fill('2')
  await button(group,'追加额度').click()
  await group.getByText('已用 0 / 2 次　预留 0 次',{exact:true}).waitFor()
  // 首步必须先可用，同时第二步因真实前序而没有操作入口。设置名额和预算都不触发调度。
  await blocked(work.steps[1],'等待依赖')
  await button(work.steps[0].card,'核对只读步骤').waitFor()
  await shot(work,'同案等待前序',1440)
  for(const [i,step] of work.steps.entries()){
    if(i){
      await resize(work.ui,1280)
      await button(step.card,'核对只读步骤').waitFor()
      await shot(work,'同案后步可核对',1280)
    }
    await authorize(work,board,i)
    await received(board,step,false)
    await group.getByText('已用 '+(i+1)+' / 2 次　预留 0 次',{exact:true}).waitFor()
    await audit(work,i+1,['ask'])
  }
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  assert.equal(await button(panel,'核对只读步骤').count(),0)
}

/** 从原项目和任务号找回第一版原文与任期。回查在新进程内完成，只读取本人当前有权查看的来源。 */
async function recall(work){
  const {ui:{page},editor}=work,item=work.items[0]
  await resize(work.ui,1024)
  await button(page.locator('nav.side'),project).click()
  const card=page.locator('[data-task-id]').filter({hasText:item.goal})
  await button(card,'查看分工').click()
  assert.ok(await card.getAttribute('data-task-id')===item.task)
  // 标题和时间线上均可能出现同一版号，必须命中本卡标题。历史页中不应再次出现确认入口。
  const phase=editor.locator('.spread .pill').first()
  await phase.waitFor()
  assert.equal(await phase.innerText(),'已确认 · 第 1 版')
  await editor.getByText('查看首版原答复',{exact:true}).click()
  const source=editor.locator('[aria-label="首版答复出处"]')
  assert.ok(await source.locator('[aria-label="选中的原答复"]').textContent()===item.answer)
  assert.ok((await source.innerText()).includes(owner+' · '+item.address+' · Codex'))
  assert.equal(await button(editor,'确认分工').count(),0)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  // 回到主会话核对同一任务与调用记录，不能用只读原件代替执行回执。
  await button(page.locator('nav.side'),'主会话').click()
  const board=await locate(work)
  await board.group.getByText('已用 2 / 2 次　预留 0 次',{exact:true}).waitFor()
  assert.equal(await button(board.panel,'核对只读步骤').count(),0)
  for(const step of work.steps)await received(board,step,true)
  await audit(work,2)
  await shot(work,'同案重开',1024)
}

/** 只核原物理身份，不读取配置或原件内容。库、登记、计量与照片目录换件时，不能把另一次启动算作同库重开。 */
function identity(path,file=false){
  const data=lstatSync(path,{bigint:true})
  assert.ok(realpathSync.native(path)===path&&data.ino>0n&&(file?data.isFile()&&data.nlink===1n:data.isDirectory()))
  return [data.dev,data.ino,data.birthtimeNs].join('/')
}

/** 限定控制器独占创建的本次用户根。数据库和计量只允许该根下的真实单链接文件。 */
function workspace({root,profile,database}){
  const parent=tmpdir()
  assert.ok(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  return [identity(root),identity(profile),identity(database,true),identity(join(parent,'workspace-w20.json'),true),
    identity(join(parent,'.w20-created'))]
}

/** 控制器只启动本批业务窗。首次启动才允许创建计划和授权；后一次先核实应用目录、物理库和计量再回查，不走投递分支。 */
async function visit(work,{launch,runtime},reopen){
  work.scope()
  const ui=await launch({mode:'desk',runtime})
  const monitor=watchMainWindow(ui)
  try{
    ui.page.setDefaultTimeout(15000)
    // 两启入口绕过单窗分支的按钮装配，直接复用原提议时曾在打开组织前中止。只绑定本次页面，不补造任何业务动作。
    ui.click=name=>button(ui.page,name).click()
    work.ui=ui
    work.editor=ui.page.getByRole('dialog',{name:'任务分工',exact:true})
    if(!reopen){
      work.folder=ui.folder
      work.ids=workspace(ui)
    }
    // 新窗口必须仍属于同一个实装目录和受控用户数据根，不能沿用已退出主窗的对象。
    assert.ok(work.folder===ui.folder&&await ui.app.evaluate(({app},{profile,folder})=>app.isPackaged&&
      app.getPath('userData')===profile&&app.getPath('sessionData')===profile&&app.getAppPath()===folder,
    {profile:ui.profile,folder:ui.folder}))
    const initial=!reopen&&await bind(ui,work.output)
    work.check=()=>{
      work.scope()
      monitor.check()
      if(initial)initial()
      assert.equal(ui.errors.length,0)
      assert.deepEqual(workspace(ui),work.ids)
      if(work.meter)assert.ok(identity(join(ui.profile,'meter.jsonl'),true)===work.meter)
    }
    work.check()
    if(reopen){
      await audit(work,2)
      await recall(work)
    }else{
      await propose(work)
      work.meter=identity(join(ui.profile,'meter.jsonl'),true)
      await audit(work,0)
      await execute(work)
    }
    work.check()
  }finally{
    monitor.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  // 关窗也不能再触发投递或计量，二启后还须重复核对同一份完整记录。
  work.scope()
  assert.deepEqual(workspace(ui),work.ids)
  assert.ok(identity(join(ui.profile,'meter.jsonl'),true)===work.meter)
  assert.deepEqual(usage(ui.profile,work.stages),work.rows)
}

/** 仅接受普通 desk 的本次候选。目录包环回和实装实传按父控制器用途分流，没有指定来源不得尝试调用其他入口。 */
export async function planLive({launch,stage,output,runtime,mode}){
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE===stage)
  assert.ok(stage==='installed'&&mode==='qplan'||stage==='stage'&&mode==='qplan-local')
  assert.ok(typeof runtime==='string'&&runtime.length>0&&runtime!=='{}'&&runtime===process.env.BANDI_CODEX_RUNTIME)
  const parent=tmpdir()
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  // 先核父目录再检查空输出。登记文件、占位目录任一已存在都意味着并非首次开窗。
  const base=identity(parent),shots=identity(output)
  assert.equal(readdirSync(output).length,0)
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(parent,name),{throwIfNoEntry:false}))
  const scope=()=>assert.ok(tmpdir()===parent&&identity(parent)===base&&identity(output)===shots)
  const work={scope,output,items:[],steps:[],rows:[],stages:[],files:[]}
  await visit(work,{launch,runtime},false)
  await visit(work,{launch,runtime},true)
  // 所有图必须来自本次受控目录。合成的临时用量不作为真实实报返回，且真实归档另做全字段校验。
  const files=planShots.qplan.split(' ').map(name=>name+'.png')
  assert.deepEqual(work.files,files)
  assert.deepEqual(readdirSync(output).sort(),[...files].sort())
  const local=stage==='stage'
  const 结果={场景:'T04',提议人:'项目负责人',封闭选项:choices.length,任职提议:work.items.length,原件关联:1,保存后任务:0,
    确认后执行:0,确认任务:1,唯一交付:true,步骤:work.steps.length,依赖:1,名额:1,等待依赖:1,前序收件后启动:true,
    逐步单独核对:2,验证:work.stages.filter(kind=>kind==='verify').length,调用:2,已收文字:2,重开原件一致:true,
    重开逐字一致:2,重开新增计量:0,额外窗口:0,截图:work.files,
    ...(local?{本机收件:work.rows.length,外部请求:0,实测用量:null}:{实传:work.rows})}
  const data={操作:'脚本代点',来源:local?'安装前本机原生客户端与合成回执':'真实第三方 Codex',结果}
  if(!local)planProof(mode,data,()=>{})
  safeJson(data)
  return data
}
