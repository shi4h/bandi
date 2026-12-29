import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {button} from './home-check.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {verify,send} from './w20-delivery-read.mjs'
import {identity,prompts,plan,reviewPlan,ledger,facts,capacity,blocked,picture,answer,parallelMeters} from './w20-dependency-live.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {safeJson} from './win-report.mjs'
import {timing as wireTiming} from './w20-wire.mjs'

const change='请在本地追加虚构提示的简体中文说明，暂不发送。'
const report='C 报表'
/** 独立组只改 C1，依赖组只改 A2。排队顺序必须与原确认版的工作编号逐项吻合。 */
const target=work=>work.steps[work.independent?3:1]

/** 仅给独立项目组建立 C。显示一份可核对的普通步骤，未同意核验或发送，不能使用签收或测试入口。 */
async function createReport(work){
  const {page}=work.ui,step=target(work)
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  await page.getByLabel('项目名称',{exact:true}).fill(report)
  await page.getByLabel('专属 Bot 名称',{exact:true}).fill('小徐')
  await button(page,'创建并进入').click()
  await button(page,'更换负责人').waitFor()
  await button(page,'主会话').click()
  await button(page,'拆分任务').waitFor()
  const title=report+'核对虚构查询说明'
  await openTaskDraft(page,{scope:report,title})
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>editor.getByLabel(name,{exact:true})
  // 明确限定上游任务外的独立项目。按原入口核实名额之外的具体收件人、目录及输入。
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),'小徐')
  await field('验收条件').fill('仅核对查询提示，不执行命令，不访问文件')
  await field('步骤1名称').fill(step.title)
  await field('步骤1输入').fill(step.question)
  await field('步骤1引擎').selectOption('Codex')
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').waitFor()
  await reviewPlan(editor,[step],'小徐')
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  step.taskId=await page.locator('[data-task-id]').filter({hasText:title}).getAttribute('data-task-id')
  assert.ok(step.taskId&&!work.steps.slice(0,3).some(other=>other.taskId===step.taskId))
}

/** 每次从主会话定位各张原卡。同名替换、缺换版依据或模拟按钮都直接中止。 */
async function queue(work){
  const {page}=work.ui
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('设置名额并追加额度后，逐项核对虚构文字。',{exact:true}).waitFor()
  assert.equal(await panel.locator('.queueSignals').count(),0)
  assert.equal(await button(panel,'调度就绪项').count(),0)
  assert.equal(await panel.locator('[data-queue-task]').count(),work.steps.length-1)
  assert.equal(await panel.locator('[data-queue-item]').count(),work.steps.length)
  for(const step of work.steps){
    const group=panel.locator('[data-queue-task="'+step.taskId+'"]')
    step.card=group.locator('[data-queue-item]').filter({has:page.getByText(step.title,{exact:true})})
    const id=await step.card.getAttribute('data-queue-item')
    assert.ok(id&&(!step.id||id===step.id))
    step.id=id
    step.group=group
  }
  return {panel,details:panel.locator('.queueDetails')}
}

/** 只用原组织桥查询 C 的预览，不调用核验或发送。补充后同时复查旧印记及当前行，排除名额或换版引起的伪阻断。 */
async function checkPreview(work){
  const {id,taskId,question,token}=target(work)
  const result=await work.ui.page.evaluate(async({id,taskId,question,token})=>{
    /** 每次只发送本地查询并复核原回执，失联和未知结果不能当作明确拒绝。 */
    async function status(command){
      const requestId=crypto.randomUUID(),reply=await window.organization({op:'queue',requestId,command})
      if(reply.requestId!==requestId||reply.error||!reply.queue)throw Error('QUEUE_RESPONSE')
      return reply.queue
    }
    const {view}=await status({kind:'list'}),group=view.groups.find(item=>item.taskId===taskId)
    const row=group?.rows[0]
    // C 原版本、实例、可用名额和额度都未变，补充后只有受影响步骤被冻结。
    if(!view.reading||view.simulated!==false||view.capacity!==2||view.occupied||group?.version!==1||
      group.budget.limit!==1||group.budget.used||group.budget.held||group.rows.length!==1||
      row.itemId!==id||row.attempts||row.engine!=='Codex')throw Error('WRONG_SCOPE')
    const read=async key=>(await status({kind:'reading',itemId:id,token:key,decision:{action:'status'}})).reading
    if(!token){
      const before=await read(row.token)
      if(row.reading!=='preview'||before?.state!=='idle'||before.question!==question)throw Error('PREVIEW')
      return row.token
    }
    // 旧行刻意失配时只证明旧控制权失效。新行也不可进入投递，且不得有任何替代问答。
    if(row.status!=='已暂停'||row.reading||token===row.token||(await read(token))?.state!=='blocked'||
      (await read(row.token))?.state!=='blocked')throw Error('NOT_BLOCKED')
    return true
  },{id,taskId,question,token})
  if(token)assert.equal(result,true)
  else{
    assert.ok(typeof result==='string'&&result)
    target(work).token=result
  }
}

/** 两个实发任务逐项设置额度。独立 C 只准备可预览的一次额度，无四证及投递许可。 */
async function budgets(work,board){
  await capacity(board.panel,2,0)
  for(const {group,key} of work.steps){
    if(key==='A2')continue
    const amount=key==='A1'?2:1
    await group.getByLabel('追加调用数',{exact:true}).fill(String(amount))
    await button(group,'追加额度').click()
    await group.getByText('已用 0 / '+amount+' 次　预留 0 次',{exact:true}).waitFor()
  }
  await blocked(work.steps[1],'等待依赖')
  if(work.independent){
    // 由本人可见入口读回原文。确认框不勾选，不会为这张对照卡启动真实四题。
    const step=target(work)
    await button(step.card,'核对只读步骤').click()
    assert.ok(await board.details.locator('[data-reading-input]').textContent()===step.question)
    assert.ok(await button(board.details,'仅验证本步 4 题').isDisabled())
    await checkPreview(work)
    await button(board.details,'返回队列').click()
    await board.details.getByText('队列记录',{exact:true}).waitFor()
  }
}

/** 严格按同一帧核实两项原步骤的进行中状态。任一题已完成只记未观测，不为补做场景另行启动。 */
async function start(work,board){
  const [a,next,b]=work.steps
  for(const step of [b,a]){
    work.check()
    await verify(board,step)
  }
  for(const step of [b,a]){
    work.check()
    await send(board,step)
  }
  // 逐张卡先等本轮真正启动或终结，再用一次页面读取判断重叠，不能将两个不同时刻拼成并发。
  for(const step of [a,b])await step.card.getByText(/^(执行中|已完成)$/).waitFor({timeout:125000})
  const together=await board.panel.evaluate((panel,ids)=>{
    const rows=[...panel.querySelectorAll('[data-queue-item]')]
    const state=ids.map(id=>rows.find(node=>node.dataset.queueItem===id)?.dataset.state)
    return state[0]==='执行中'&&state[1]==='等待依赖'&&state[2]==='执行中'&&panel.innerText.includes('2 / 2')
  },[a.id,next.id,b.id])
  await button(board.panel,'关闭执行队列').click()
  await board.panel.waitFor({state:'hidden'})
  return together
}

/** 只在 C 原卡或 A 的第二步明确登记补充。确认第一版和目标后执行，不选择签收、核准新版或重新投递。 */
async function record(work){
  const {page}=work.ui,step=target(work)
  const field=name=>page.getByLabel(name,{exact:true})
  await button(page,work.independent?report:'A 商城').click()
  await page.getByRole('region',{name:'项目负责人对话'}).waitFor()
  const card=page.locator('[data-task-id="'+step.taskId+'"]')
  await button(card,'回复任务').click()
  assert.equal(await field('选择原任务').inputValue(),step.taskId)
  assert.equal(await field('追加草稿').inputValue(),'')
  await field('追加草稿').fill(change)
  await button(page,'选择影响步骤').click()
  // 无默认勾选或跨步选择。A2 明确等 A1，补充不能向上游、其他任务或整版传播。
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  const boxes=editor.locator('input[aria-label^="影响步骤"]')
  await boxes.first().waitFor()
  assert.equal(await boxes.count(),work.independent?1:2)
  assert.ok(await button(editor,'记录补充').isDisabled())
  const selected=field(work.independent?'影响步骤1':'影响步骤2')
  assert.ok((await selected.locator('..').innerText()).includes(step.title))
  await selected.check()
  assert.equal(await editor.locator('input[aria-label^="影响步骤"]:checked').count(),1)
  work.check()
  // 两项已有执行状态时可能仍在原生预检。新观测组只等真实写完，不阻塞原生回包，旧组维持原有计时口径。
  await work.wire?.sent()
  await button(editor,'记录补充').click()
  await editor.getByText('补充已在本机登记，暂无执行者接收回执。',{exact:true}).waitFor()
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  // 原卡和主会话须给出同一份未处理状态；不把原执行者的独立问答当成收到新指示。
  const expected='最新补充 · 项目会话 · 原 v1 · 已记录 · 原步骤未启动，等待接收'
  await card.getByText(expected,{exact:true}).waitFor()
  await button(page,'主会话').click()
  await button(page,'拆分任务').waitFor()
  await card.getByText(expected,{exact:true}).waitFor()
}

/** 只在本批已核实的工作区读取原任职、确认版和补充投影。传出的仅有原件摘要和时间，不包含身份或文本。 */
function readOnly({app},{database,profile,items,index,change,final}){
  const {join}=process.getBuiltinModule('node:path')
  const {createHash}=process.getBuiltinModule('node:crypto')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_STORE')
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    // 不接受模拟签收、升版、改派、额外操作或除本次两答之外的问答。
    for(const name of ['auth_actions','attempts','queue_read_receipts','plan_sample_artifacts',
      'organization_answers','task_runs','org_resources'])if(count(name))throw Error('OTHER_WORK')
    // 真实领取也经 allocate 写入分工关联表。把该表当成模拟产物会在两题收件后误拒，须逐笔确认同版、同线程和同回合。
    const attempts=final?2:0
    const linked=db.prepare(`SELECT count(*) n,count(DISTINCT a.threadId) threads FROM plan_sample_attempts p
      JOIN queue_attempts a ON p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId
      JOIN queue_live i ON i.id=a.itemId AND i.attemptId=a.id AND i.taskId=p.taskId AND i.scope=p.scope
        AND i.step=p.step AND p.version=1 AND a.state='done' JOIN queue_read_answers r ON r.attemptId=a.id`).get()
    if(count('plan_sample_attempts')!==attempts||linked.n!==attempts||linked.threads!==attempts)throw Error('WRONG_ATTEMPTS')
    if(count('plan_events')!==items.length-1+Number(final)||count('queue_items')!==items.length||
      count('lead_tasks')!==items.length-1)throw Error('WRONG_COUNT')
    const rows=db.prepare(`SELECT i.id,i.scope,i.taskId,i.step,i.source,p.botId,v.mapping,v.review,
      a.startedAt,a.endedAt,r.stamp FROM queue_live i
      JOIN plan_versions v ON v.scope=i.scope AND v.taskId=i.taskId AND v.version=1
      JOIN org_work w ON w.scope=i.scope AND w.id=i.step AND w.plan=v.workGroup AND w.active=1
      JOIN org_posts p ON p.scope=w.scope AND p.id=w.postId AND p.active=1
        AND p.id=json_extract(i.source,'$.postId') AND p.permission=json_extract(i.source,'$.permission')
      JOIN plan_events e ON e.draftId=v.draftId AND e.taskId=v.taskId AND e.scope=v.scope AND e.kind='initial'
      LEFT JOIN queue_attempts a ON a.id=i.attemptId AND a.itemId=i.id
      LEFT JOIN queue_read_answers r ON r.attemptId=a.id ORDER BY i.ordinal`).all()
    if(rows.length!==items.length||new Set(rows.map(r=>r.scope)).size!==items.length-1)throw Error('WRONG_PLANS')
    const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
    const identities=rows.map((row,i)=>{
      const source=JSON.parse(row.source)
      const [key]=JSON.parse(row.mapping).find(([,id])=>id===row.step)??[]
      // 回执必须属于同一工作、实例和确认版。仅标题、相同输入或另一个步骤的回包都不足以证明。
      if(!key||row.id!==items[i].id||row.taskId!==items[i].taskId||source.engine!=='Codex'||source.version!==1||
        source.step!==row.step||source.taskId!==row.taskId||source.scope!==row.scope||source.paths.length)
        throw Error('WRONG_STEP')
      const actor=hash([source.stamp,row.botId,row.step,row.id])
      if(row.stamp!==(final&&(i===0||i===2)?actor:null))throw Error('WRONG_RECEIPT')
      return hash([actor,row.source,row.mapping,row.review])
    })
    if(!final)return {identities}
    const selected=rows[index]
    const event=db.prepare("SELECT at,proof FROM plan_events WHERE taskId=? AND scope=? AND version=1 AND kind='recorded'")
      .get(selected.taskId,selected.scope)
    if(!event)throw Error('NO_RECORD')
    // 仅一条补充、一个所选步骤，旧版工作映射必须匹配。特别防止把 A2 的冻结误读成整条 A 链的中断。
    const proof=JSON.parse(event.proof)
    if(proof.entry!=='project'||proof.body!==change||proof.started.length||proof.affected.length!==1||
      proof.selected.length!==1||proof.affected[0]!==proof.selected[0]||
      new Map(JSON.parse(selected.mapping)).get(proof.selected[0])!==selected.step)throw Error('WRONG_CHANGE')
    const times=[rows[0],rows[2]].map(r=>[Date.parse(r.startedAt),Date.parse(r.endedAt)])
    return {identities,times,recorded:Date.parse(event.at)}
  }finally{db.close()}
}

/** 实窗及隔离测试共用原只读核对。冻结更新的是原工作卡，不能把队列行的未领取误报成已启动或已停止。 */
export async function audit(work,final){
  work.check()
  const {app,profile,database}=work.ui,index=work.independent?3:1
  const items=work.steps.map(({id,taskId})=>({id,taskId}))
  const shape=items.map((_,i)=>{
    if(final&&(i===0||i===2))return ['done','done','done','ended',true,true]
    return ['queued',final&&i===index?'paused':'waiting',null,null,false,false]
  })
  const n=final?2:0
  assert.deepEqual(await facts(work),{same:true,linked:true,states:shape,plans:items.length-1,items:items.length,
    calls:n,attempts:n,answers:n,started:n,received:n,stops:0,unknown:0,other:0,mock:0})
  // 核实角色与版本前后一致。只读过程不申请视图、模型或本机操作。
  const result=await app.evaluate(readOnly,{profile,database,items,index,change,final})
  if(!final)assert.ok(!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
  else{
    assert.ok(work.origin.every((id,i)=>id===result.identities[i]))
    const order=await facts(work,true)
    for(const i of [0,2])assert.deepEqual(order.filter(row=>row[0]===i).map(row=>row[1]),['文字核对已启动','文字核对已收件'])
  }
  work.check()
  return result
}

/** 只按两条中转计时的最短值推导必经区间。原生守卫在请求前，落账在中转返回后，不能假设两笔计量的返回顺序。
 * 区间含建连和协议解析，无法推断 HTTP 写完至末块时点。返回有符号余量，边界相等或错过均按未观测。 */
export function coverage({times,recorded},charges){
  assert.ok(Number.isSafeInteger(recorded)&&times.length===2&&times.every(pair=>pair.length===2&&
    pair.every(Number.isSafeInteger)&&pair[0]>0&&pair[0]<pair[1]))
  assert.deepEqual(charges.map(row=>row.用途),[...Array(8).fill('verify'),'ask','ask'])
  const lengths=charges.slice(-2).map(row=>row.耗时毫秒).sort((a,b)=>a-b)
  const spans=times.map(([start,end])=>end-start).sort((a,b)=>a-b)
  // 两条实际计时必须能放入两个本地回合。额外留出系统墙钟采样余量，不把毫秒舍入误差计作覆盖。
  const tolerance=32
  assert.ok(lengths.every((ms,i)=>Number.isSafeInteger(ms)&&ms>0&&ms<=spans[i]+tolerance))
  const started=times.map(pair=>pair[0]),ended=times.map(pair=>pair[1])
  const left=Math.max(...ended)-lengths[0]+tolerance,right=Math.min(...started)+lengths[0]-tolerance
  const margin=Math.min(recorded-left,right-recorded)
  // 同一毫秒内两次落库没有严格顺序。不能仅因两张卡都曾显示“执行中”就判定本次变更命中了在途区间。
  const during=Math.max(...started)<recorded&&recorded<Math.min(...ended)
  return {登记时两项执行中:during,中转保守覆盖:during&&margin>0,中转覆盖余量毫秒:margin,HTTP在途:null}
}

/** 等原两题各自收件，复查补充目标、额度和唯一可核对的后续步骤。原文只用于本轮内存比对。 */
async function settled(work,width,label){
  const board=await queue(work),[a,next,b]=work.steps
  const text=[]
  for(const step of [a,b]){
    const reply=await answer(board,step)
    // 既禁止串入其他题号，也禁止把未投递的本地变更夹带到本轮收件。
    assert.ok(!reply.includes(change)&&!work.steps.some(other=>other!==step&&reply.includes(other.tag)))
    text.push(reply)
  }
  await board.panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  await a.group.getByText('已用 1 / 2 次　预留 0 次',{exact:true}).waitFor()
  await b.group.getByText('已用 1 / 1 次　预留 0 次',{exact:true}).waitFor()
  // 此时有空余名额和本任务剩余的一次额度。暂停必须来自补充，不能仅因 A1 在执行或队列已满。
  await blocked(target(work),'已暂停')
  if(work.independent){
    await button(next.card,'核对只读步骤').waitFor()
    await checkPreview(work)
  }
  assert.equal(await button(board.panel,'核对只读步骤').count(),Number(work.independent))
  // 核对事件和原始计量，重开同样读取本次两份原答，不进入签收、核验或发送。
  await picture(work,width,label)
  const facts=await audit(work,true),charges=parallelMeters(work,false)
  const timing={...coverage(facts,charges),...work.wire?.measure(facts,charges)}
  return {text,facts,charges,timing}
}

/** 仅第一窗可走建项和本次双发。两个原任务分别核验四题，依赖项和报表项均不外发。 */
async function firstWindow(work){
  const [a,next,b]=work.steps
  await ledger(work,[])
  await resize(work.ui,1440)
  await seedEmptyProjects(work.ui.page)
  await plan(work,[a,next])
  await plan(work,[b])
  // 独立任务在这里才交给本机预览。另一组严格只保留 A、B 两份计划。
  if(work.independent)await createReport(work)
  const board=await queue(work)
  await budgets(work,board)
  work.origin=(await audit(work,false)).identities
  await picture(work,1440,'补充前核对')
  await resize(work.ui,1280)
  // 不为争取同帧延长中转或阻塞回包。跨进程记录使用系统时间，遇到明显回拨、跳时则拒绝推算。
  const base=Date.now()-performance.now()
  const both=await start(work,board)
  await record(work)
  const result=await settled(work,1280,'补充后核对')
  assert.ok(Math.abs(Date.now()-performance.now()-base)<32)
  return {both,...result}
}

/** 每次只打开一个原窗，重开必须同一物理库。只对照原答、时点及计量，禁止因错过重叠而重投。 */
async function windowRun(work,{launch,runtime},prior){
  const ui=await launch({mode:'desk',runtime}),watch=watchMainWindow(ui)
  try{
    ui.page.setDefaultTimeout(12000)
    if(!prior)work.seal=identity(ui,work.output)
    work.ui=ui
    work.check()
    if(!prior){
      const result=await firstWindow(work)
      assert.deepEqual(ui.errors,[])
      watch.check()
      return result
    }
    // 重开后必须回到原任务本地进度。仍是已记录，不推断原执行者已接收、同意或完成补充。
    await resize(ui,1024)
    const card=ui.page.locator('[data-task-id="'+target(work).taskId+'"]')
    await card.getByText('最新补充 · 项目会话 · 原 v1 · 已记录 · 原步骤未启动，等待接收',{exact:true}).waitFor()
    const after=await settled(work,1024,'补充重开')
    assert.ok(after.text.length===prior.text.length&&after.text.every((text,i)=>text===prior.text[i]))
    // 原件摘要、两次启动和结束时间不变。错误只带静态条件，不让原答复或身份信息进入日志。
    assert.ok(JSON.stringify(after.facts)===JSON.stringify(prior.facts))
    assert.deepEqual(after.charges,prior.charges)
    assert.deepEqual(after.timing,prior.timing)
    assert.deepEqual(ui.errors,[])
    watch.check()
  }finally{
    watch.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
}

/** 仅供安装候选的两个独立场景。每批从零建立同窗工作区，返回固定文案、真实计量和截图清单。 */
export async function amend({mode,launch,output,runtime}){
  assert.ok(['qamend','qamend-next','qwire','qwire-next'].includes(mode))
  const parent=realpathSync.native(tmpdir())
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(typeof runtime==='string'&&runtime.length>0&&runtime!=='{}'&&runtime===process.env.BANDI_CODEX_RUNTIME)
  // 只接受外层刚创建的空批次。已有标记、目录替换或同名文件均不能绕到旧库。
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(parent,name),{throwIfNoEntry:false}))
  assert.ok(realpathSync.native(output)===output&&lstatSync(output).isDirectory()&&!readdirSync(output).length)
  const wire=mode.startsWith('qwire')?wireTiming(runtime):null
  const independent=!mode.endsWith('-next'),steps=prompts(true,true)
  if(independent){
    // 虚构编号仅在本次预览和内存交叉核对中使用，任何实传答复都不能出现 C 的编号。
    const tag='STEP-C1-'+randomBytes(6).toString('hex').toUpperCase()
    steps.push({key:'C1',title:'报表提示核对',question:'虚构报表查询提示，仅在本机预览 '+tag,tag})
  }
  const work={steps,independent,wire,output,files:[],check:()=>assert.ok(identity(work.ui,output)===work.seal)}
  const prior=await windowRun(work,{launch,runtime})
  await windowRun(work,{launch,runtime},prior)
  // 保守时间组沿用原判定，带写完至末块记录的新组必须双重核实原窗和传输，不回填旧组的空值。
  const {both,timing,charges}=prior
  const observed=both&&timing.登记时两项执行中&&(wire?timing.HTTP在途:timing.中转保守覆盖)
  const result={场景:independent?'独立任务补充':'同任务下游补充',项目:steps.length-1,任务:steps.length-1,步骤:steps.length,
    名额:2,依赖:1,启动:2,完成:2,验证:8,实传:charges,双卡同时执行:both,...timing,结论:observed?'已观测':'未观测',
    A1:'已完成',B1:'已完成',A2:independent?'可核对':'已暂停',补充入口:'项目会话',影响步骤:independent?1:2,
    首次核对:Number(independent),旧核对被拒:Number(independent),补充已记录:true,已纳入:0,补充外发:0,原版:1,
    最终占用:0,重开逐字一致:2,重开新增计量:0,自动补发:0,额外窗口:0,截图:work.files}
  safeJson(result)
  return result
}
