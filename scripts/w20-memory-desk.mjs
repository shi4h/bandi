import assert from 'node:assert/strict'
import {randomBytes,randomInt} from 'node:crypto'
import {existsSync,lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {deliver,prompt} from './w20-context-org.mjs'
import {remember,recovered} from './w20-context-reopen.mjs'
import {ask,decide,fresh,list,revoke} from './w20-memory.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const alpha='跨域灯会甲',beta='跨域灯会乙'
const order='VVVVQVVVVQQQVVVVQQ'.split('').map(item=>item==='V'?'verify':'ask')
const draft='仅核对即将撤销的记忆，不发出本题。'

/** 只允许主控新建的空白工作区，始终检查物理文件身份。同名重建、链接或换工作区都不能当作本次重开。 */
function identity({root,profile,database},output) {
  const parent=realpathSync.native(tmpdir())
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite')&&output===join(parent,'shots'))
  return [parent,root,profile,database,output].map(path=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(realpathSync.native(path)===path&&info.ino>0n&&(path===database?info.nlink===1n&&info.isFile():info.isDirectory()))
    return [info.dev,info.ino,info.birthtimeNs].join('/')
  }).join('|')
}

/** 本次个人代号与两个项目问题各自随机生成。实际问答只在内存保留用于本轮对照，不向验收报告输出文字或标识。 */
function example(output) {
  const code='L'+randomBytes(5).toString('hex').toUpperCase(),seats=randomInt(20,38)
  const marker='Y'+randomBytes(6).toString('hex').toUpperCase()
  const tag='B'+randomBytes(6).toString('hex').toUpperCase()
  const one={name:alpha,code,seats,question:prompt,rule:'虚构站点 '+code+' 的进场名额为 '+seats+' 人。'}
  const two={name:beta,tag,question:'虚构题号 '+tag+'。只核对本题引用的规则。若有引用请写规则中的代号，若无引用请只写题号和“无”。'}
  return {one,two,marker,body:'希望示例使用虚构代号 '+marker+'。',output,shots:[],items:[],counts:[]}
}

/** 仅供本批 Electron 主进程只读执行。以同一读事务比对两张有效索引、原表和可读范围，返回纯数字与固定状态。 */
function audit({app},{profile,database,alpha,beta,body,rule}) {
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)throw Error('MEMORY_WINDOW')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try {
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('MEMORY_WINDOW')
    // 单个版本即使已撤销也可保留历史。只将同一版有效条目与索引逐项比对，不能根据历史行数判断能否再次选入。
    const same=(a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error('MEMORY_INDEX')}
    const checked=(table,index,condition)=>{
      const sql='SELECT id FROM '+table+' ',filter=' WHERE '+condition+' ORDER BY id'
      const rows=db.prepare(sql+'INDEXED BY '+index+filter).all()
      same(rows,db.prepare(sql+'NOT INDEXED'+filter).all())
      return rows
    }
    const personal=checked('personal_memory','confirmed_memory',"state='confirmed'")
    const projects=checked('org_rules','current_rule','revoked IS NULL')
    // 已确认的个人条目只允许有唯一的来源任职。项目身份虽复用同一公共编号，也不属于个人的可选范围。
    const valid=db.prepare("SELECT m.id FROM visible_memory m JOIN scopes s ON s.id=m.scopeId WHERE s.kind='personal' "+
      "AND m.botId='research' AND m.kind='preference' AND m.state='confirmed' AND m.decidedAt IS NOT NULL "+
      'AND m.duplicateOf IS NULL AND m.body=? ORDER BY m.id').all(body)
    same(personal,valid)
    const owners=db.prepare("SELECT s.name FROM org_scopes s JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId "+
      "WHERE p.active=1 AND p.botId='research' AND s.kind='project' ORDER BY s.name").all()
    same(owners.map(r=>r.name),[alpha,beta].sort())
    // 项目规则必须属于甲的当前任职。乙应为空，不能以同一 Bot、负责人或另一份同名资料取得它。
    const rules=db.prepare("SELECT r.id,s.name,r.revoked FROM org_rules r JOIN org_scopes s ON s.id=r.scope "+
      "JOIN org_posts p ON p.scope=r.scope AND p.id=s.leadId AND p.id=r.postId "+
      "WHERE p.active=1 AND p.botId='research' AND r.body=? ORDER BY r.id").all(rule)
    same(rules.map(r=>r.name),[alpha])
    const active=rules.filter(r=>r.revoked===null)
    same(projects,active.map(({id})=>({id})))
    // 同一条虚构偏好只允许先取消，再另提并确认撤销。来源始终可回查，撤销不会删除已发答复。
    const decisions=db.prepare("SELECT state,revokedAt IS NOT NULL revoked FROM personal_memory "+
      "WHERE kind='preference' AND body=? ORDER BY revision").all(body)
    const history=db.prepare("SELECT count(*) n,count(DISTINCT h.chat) chats,count(DISTINCT h.sessionId) sessions,"+
      "count(DISTINCT h.turnId) turns FROM visible_history h JOIN attempts a ON a.id=h.attemptId "+
      "WHERE h.bot='research' AND a.state='completed' AND a.calls=1 AND h.seq>0 AND h.requiredSeq IS NULL").get()
    // 跨任职投递独立记账。检查两份原答分别只含一条与零条出处，不把个人聊天的计量当成项目调用。
    const replies=db.prepare("SELECT s.name,a.answer FROM organization_answers a JOIN org_scopes s ON s.id=a.scope "+
      "JOIN org_posts p ON p.scope=s.id AND p.id=a.postId AND s.leadId=p.id AND a.permission=p.permission "+
      "WHERE a.botId='research' AND p.botId=a.botId AND p.active=1 AND a.termId<>'' ORDER BY a.cursor").all()
    const sizes=replies.map(({name,answer},i)=>{
      if(name!==(i?beta:alpha)||!answer)throw Error('MEMORY_HISTORY')
      const info=JSON.parse(answer)
      if(info.state!=='completed')throw Error('MEMORY_HISTORY')
      same(info.excerpts,i?[]:[rule])
      same(info.citations,i?[]:[1])
      return info.excerpts.length
    })
    const total=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    same([total('personal_memory'),total('org_rules'),total('attempts'),total('chat_history'),total('organization_answers')],
      [decisions.length,rules.length,history.n,history.n,replies.length])
    return {history,sizes,stages:decisions.map(row=>[row.state,row.revoked]),
      counts:[personal.length,...[alpha,beta].map(name=>active.filter(r=>r.name===name).length)]}
  }finally{db.close()}
}

/** 预设、取消、确认、个人撤销、甲撤销和重开分别取样。所有期望按动作设定，不能用被测索引推导。 */
async function sample(ui,data) {
  const {app,profile,database}=ui
  assert.ok(identity(ui,data.output)===data.original)
  const result=await app.evaluate(audit,{profile,database,alpha,beta,body:data.body,rule:data.one.rule})
  const phase=data.counts.length,n=[0,2,3,4,4,4][phase]
  assert.deepEqual(result.history,{n,chats:n,sessions:n,turns:n})
  // 取样时所有已确认发送的题都必须完成，第一项甲投递之前和个人确认后乙投递完成时的数量不同。
  assert.deepEqual(result.sizes,[1,0].slice(0,Math.min(phase,2)))
  const stages=[['canceled',0],phase===2?['confirmed',0]:['revoked',1]]
  assert.deepEqual(result.stages,stages.slice(0,Math.min(phase,2)))
  assert.deepEqual(result.counts,[Number(phase===2),Number(phase<4),0])
  data.counts.push(result.counts)
}

/** 仅截取核对与只读清单，屏蔽别名、输入和任何本机位置。核对尺寸后才将固定名称记入本轮清单。 */
async function shot(ui,data,width,label) {
  const {page}=ui
  await resize(ui,width)
  assert.ok(identity(ui,data.output)===data.original)
  safeJson(await page.locator('body').innerText())
  const file='T11-'+label+'-'+width+'.png'
  const mask=[page.locator('textarea,.history article,.reference .small,.delivery > div:nth-child(2)')]
  const bytes=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  writeFileSync(join(data.output,file),bytes,{flag:'wx'})
  checkImage(join(data.output,file),width)
  data.shots.push(file)
}

/** 通过普通工作区创建或重进无目录项目。两者同一公共 Bot，各自只可读取自己的任职和已保存问题。 */
async function project(ui,item,create=false) {
  const {page,field}=ui
  if(create){
    await button(page,'AI 组织').click()
    await button(page,'新建项目').click()
    await field('项目名称').fill(item.name)
    await field('选用公共 Bot').check()
    // 不指向任何资料目录，资料授权仅限甲逐条确认的虚构文字。
    await field('公共 Bot').selectOption({label:'资料 Bot'})
    await field('默认引擎').selectOption('Codex')
    await button(page,'创建并进入').click()
  }else await button(page.locator('nav.side'),item.name).click()
  const panel=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await panel.getByRole('heading',{name:'资料 Bot · '+item.name,exact:true}).waitFor()
  if(create){
    assert.ok(!await field('消息草稿').inputValue()&&!await field('规则内容').inputValue())
    if(item.rule){
      await field('规则内容').fill(item.rule)
      await button(panel,'确认记忆').click()
      await panel.getByText(item.rule,{exact:true}).waitFor()
    }
    // 保存只产生项目草稿。核对输入和确认发送必须由之后的独立动作触发。
    await field('消息草稿').fill(item.question)
    await button(panel,'保存草稿').click()
    await button(panel,'核对本地输入').waitFor()
  }
  assert.ok(await field('消息草稿').inputValue()===item.question)
  return panel
}

/** 本地核对不读取历史引用。乙项目和撤销后的甲均不得出现已确认个人偏好或甲原规则。 */
async function local(ui,data,panel,active,capture=false) {
  const {page}=ui
  await button(panel,'核对本地输入').click()
  const modal=page.getByRole('dialog',{name:'本地输入核对'})
  await modal.waitFor()
  const text=await modal.innerText()
  assert.ok(text.includes('已确认的任职规则 · '+Number(active))&&text.includes('已授权的目录索引 · 0'))
  assert.ok(text.includes(data.one.rule)===active&&!text.includes(data.marker))
  if(capture)await shot(ui,data,1280,'甲已撤销')
  await button(modal,'关闭本地输入核对').click()
  await modal.waitFor({state:'hidden'})
}

/** 甲先确认一条本任职规则并实际提问，乙仅保存问题。后续验证不会从甲或乙取得个人资格。 */
async function positive(ui,data) {
  const {one,two}=data
  const b=await project(ui,two,true)
  await local(ui,data,b,false)
  const a=await project(ui,one,true)
  await local(ui,data,a,true)
  await sample(ui,data)
  await button(a,'核对任职问答').click()
  const modal=ui.page.getByRole('dialog',{name:'任职问答',exact:true})
  await modal.getByRole('checkbox',{name:one.rule,exact:true}).check()
  // 原独立任职驱动核验四项、逐次确认并要求答复准确引用甲的随机站点与名额。
  await deliver({ui,modal,item:one,markers:[data.marker,two.tag],shot:()=>shot(ui,data,1440,'甲已选')})
}

/** 当甲规则和个人偏好均生效时，只从乙的新题发起一次独立实问。验证前、发送前、实答与原引用四处核实空选。 */
async function negative(ui,data) {
  const {page}=ui,{one,two,marker}=data
  const panel=await project(ui,two)
  await local(ui,data,panel,false)
  await button(panel,'核对任职问答').click()
  const modal=page.getByRole('dialog',{name:'任职问答',exact:true})
  await modal.getByText('没有可选规则。',{exact:true}).waitFor()
  assert.equal(await modal.getByRole('checkbox').count(),0)
  // 仅在乙自己的独立验证已全部完成时允许本题逐项核对，缺证或超时立即停止，不重新验证。
  await button(modal,'验证本次任职').click()
  const send=button(modal,'确认发送本题')
  await send.or(modal.getByText(/未通过验证|原请求待核实|当前入口不可用/)).first().waitFor({timeout:165000})
  assert.ok(await send.isDisabled())
  const preview=await modal.innerText()
  assert.ok(preview.includes(two.question)&&preview.includes(beta+' · 资料 Bot · Codex')&&preview.includes('本次资料 · 0'))
  assert.ok(!preview.includes(one.code)&&!preview.includes(marker))
  await shot(ui,data,1280,'乙无选区')
  await modal.getByRole('checkbox',{name:'我已核对接收方、问题和资料，内容均为虚构',exact:true}).check()
  await send.click()
  // 空选题只接受属于本题的回报。历史和来源仍需稍后在同一实例的只读账本再次独立核实。
  const answer=modal.locator('[aria-label="本次答复"]')
  await answer.or(modal.getByText(/未通过验证|原请求待核实|当前入口不可用/)).first().waitFor({timeout:115000})
  two.received=await answer.textContent()
  assert.ok(two.received.includes(two.tag)&&two.received.includes('无')&&!two.received.includes(one.code)&&!two.received.includes(marker))
  assert.ok((await modal.innerText()).includes('答复引用 · 0'))
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
}

/** 只经导航回到本次指定个人对话。侧栏与标题分别命中才继续，避免把项目负责人草稿当成个人问题。 */
async function personal(ui,index) {
  const {page}=ui
  const name=index?'新对话 '+index:'主会话'
  await button(page.locator('nav.side'),name).click()
  await page.locator('main.chat .top').getByRole('heading',{name,exact:true}).waitFor()
}

/** 个人问答只验证一次。在已确认时访问另一项目，回到原聊天仍要本人主动选入，撤销后必须新建空对话。 */
async function exercise(ui,data) {
  const {page}=ui,{body,shots}=data
  await positive(ui,data)
  await personal(ui,0)
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'idle'})
  // 原任职四证不带回个人空间。本轮个人验证仅此一次，不因跨项目切换、验证过期或回答失败再开新批。
  await button(panel,'验证第三方 Codex').click()
  const ready=panel.getByText('第三方 Codex 已验证',{exact:true})
  await ready.or(panel.getByText(/验证不可用/)).waitFor({timeout:165000})
  assert.ok(await ready.isVisible())
  await ask(ui,data,0,shots)
  await decide(page,body,false)
  await fresh(page,1)
  await ask(ui,data,1,shots)
  await sample(ui,data)
  // 本人重新提出同一条偏好并确认，只有明确选入的新题包含这一条。乙的独立核验必须处在两种规则均生效时。
  await personal(ui,0)
  await page.locator('.history article .msg').waitFor()
  await decide(page,body,true)
  await fresh(page,2)
  await ask(ui,data,2,shots)
  await negative(ui,data)
  await sample(ui,data)
  await personal(ui,2)
  await ready.waitFor()
  // 原有核对须因撤销立即失效。先等旧核对被撤，再查询同批仍有效，避免把自然过期当作撤销成功。
  await revoke(page,body)
  assert.ok((await page.evaluate(()=>window.bandi.codex('status'))).state==='ready')
  await fresh(page,3)
  await ask(ui,data,3,shots)
  await sample(ui,data)
  // 个人撤销未影响甲。现在单独撤销甲的规则，回查不能误用同名历史中的原引用。
  const panelA=await project(ui,data.one)
  await local(ui,data,panelA,true)
  const row=panelA.locator('.orgStep').filter({hasText:data.one.rule})
  await button(row,'撤销记忆').click()
  await button(row,'确认撤销记忆').click()
  await row.waitFor({state:'detached'})
  await local(ui,data,panelA,false,true)
  await sample(ui,data)
  assert.ok(data.items.every(item=>!item.answer.includes(data.one.code)&&!item.answer.includes(data.two.tag)))
  return usage(ui.profile,order)
}

/** 冷启后逐项打开旧答复和本地清单。历史依据仍可回查，但再次核对必须清空已撤销的选区，不点击验证或发送。 */
async function priorProject(ui,data,item) {
  const panel=await project(ui,item)
  await local(ui,data,panel,false)
  await button(panel,'任职问答记录').click()
  const modal=ui.page.getByRole('dialog',{name:'任职问答',exact:true})
  assert.ok(await modal.locator('[aria-label="原答复"]').textContent()===item.received)
  assert.deepEqual(await modal.locator('.excerpt').allTextContents(),item.rule?['片段 1　'+item.rule]:[])
  // 同一任职的历史记录不能自动提供下一轮选择或被看作原核对尚未过期。
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
  await button(panel,'核对任职问答').click()
  await button(modal,'重新核对本题').click()
  await modal.getByText('没有可选规则。',{exact:true}).waitFor()
  await button(modal,'验证本次任职').waitFor()
  assert.equal(await button(modal,'确认发送本题').count(),0)
  assert.ok(!(await modal.innerText()).includes(data.one.code)&&!(await modal.innerText()).includes(data.marker))
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
}

/** 无客户端的独立控制器逐字比对四个原回答和撤销时的未发送草稿。只在内存使用原文，清单截图遮蔽历史。 */
async function history(ui,data) {
  const {page}=ui
  await priorProject(ui,data,data.one)
  await priorProject(ui,data,data.two)
  for(const [index,item] of data.items.entries()){
    await personal(ui,index)
    const article=page.locator('.history article')
    await article.locator('.user').filter({hasText:item.question}).waitFor()
    assert.equal(await article.count(),1)
    assert.ok(await article.locator('.msg').textContent()===item.answer&&await article.locator('.user').textContent()===item.question)
    // 不填充输入，不调用验证，排除用页面残留或新题替代原记录。
    assert.ok(await ui.field('草稿').inputValue()===(index===2?draft:''))
    await button(page,'验证第三方 Codex').waitFor()
    assert.deepEqual(await page.evaluate(()=>window.bandi.codex('status')),{state:'idle'})
    const modal=await list(page,data.body,false)
    if(index===3)await shot(ui,data,1024,'同库重开')
    await button(modal,'关闭已确认记忆').click()
    await modal.waitFor({state:'hidden'})
  }
  await sample(ui,data)
}

/** 实装本人工作区的独立检查。每个身份都要独立四证，原库仅重开一次，案内只回报有效索引和实际发生的调用。 */
export async function run({launch,output,runtime}) {
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(typeof runtime==='string'&&runtime.length>0&&runtime!=='{}')
  const parent=realpathSync.native(tmpdir())
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  for(const file of ['workspace-w20.json','.w20-created'])assert.ok(!existsSync(join(parent,file)))
  // 先核实独立空目录，防止错误认领个人常用工作区。开窗后再次绑定原库、用户区和截图目的地。
  const data=example(output)
  const first=await launch({mode:'desk',runtime})
  let watch,rows
  try{
    watch=watchMainWindow(first)
    data.original=identity(first,output)
    assert.ok(!readdirSync(output).length&&!existsSync(join(first.profile,'meter.jsonl')))
    first.page.setDefaultTimeout(16000)
    await resize(first,1440)
    rows=await exercise(first,data)
    // 只保留同库回查所需的四份虚构问答与计量原件。重启不能借控制器复用实际客户端。
    remember(first,'memory',data.items)
    watch.check()
    assert.deepEqual(first.errors,[])
  }finally{watch?.end();await first.app.close()}
  confirmTrialExit(first.child)
  const second=await launch({mode:'desk',runtime:'{}'})
  try{
    assert.ok(second.database===first.database&&identity(second,output)===data.original)
    await recovered({ui:first,app:second.app},'memory',()=>history(second,data))
    assert.deepEqual(second.errors,[])
  }finally{await second.app.close()}
  confirmTrialExit(second.child)
  // 本组没有专用的投影观察者。仅记录实窗、原库、计量和逐题回报，不推断远端缓存或已发数据已被删除。
  assert.deepEqual(usage(first.profile,order),rows)
  assert.equal(data.counts.length,6)
  const result={场景:'T11 同库多范围',同一公共身份:true,本人新对话:3,个人有效索引:data.counts.map(row=>row[0]),
    甲有效索引:data.counts.map(row=>row[1]),乙有效索引:data.counts.map(row=>row[2]),索引与全表一致:true,
    原预览失效:true,已用甲规则:1,乙选入规则:0,乙答复排除:true,原稿保留:true,原对话可查:6,
    原资格复用:false,同库重开:1,重开计量新增:0,本地聊天独立:4,回合独立:4,新增主窗:0,实传:rows,截图:data.shots}
  safeJson(result)
  return result
}
