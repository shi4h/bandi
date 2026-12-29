import assert from 'node:assert/strict'
import {pickParent} from './w20-picker.mjs'
import {randomBytes,randomInt} from 'node:crypto'
import {existsSync,lstatSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {checkAccess,deliver,prompt} from './w20-context-org.mjs'
import {rootsSample} from './w20-roots-sample.mjs'
import {nativeParents} from './w20-roots-native.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

/** 只从本批已核准的 Electron 主窗取得句柄，系统选框返回后再逐项检查真实目录。任何失败都停在新项目确认前。 */
async function choose(ui,item){
  const {page,sample}=ui
  const panel=page.getByRole('dialog',{name:'新建项目',exact:true})
  const allow=nativeParents(ui)
  assert.ok(allow(sample))
  await pickParent(ui,()=>button(panel,'选择父目录').click())
  await panel.getByLabel(item.folder,{exact:true}).waitFor()
  for(const name of ['前端','服务','复核','小程序']){
    const entry=panel.getByLabel(name,{exact:true})
    assert.ok(!await entry.isChecked())
    assert.ok(await entry.evaluate((node,path)=>node.closest('label')?.querySelector('.small')?.textContent===path,join(sample,name)))
  }
  // 原生选择只取得父目录候选。每个项目仍只勾一个工作树，成员资料权限还需另行配置。
  assert.ok(allow(join(sample,item.folder)))
  await panel.getByLabel(item.folder,{exact:true}).check()
  await button(panel,'预览目录').click()
  await panel.getByText('已预览 1 个目录',{exact:true}).waitFor()
  await button(panel,'创建并进入').click()
}

/** 只读本轮预置虚构目录和普通原件的物理身份。输出仅用于内存比对，同名重建和文件重定向一律停止。 */
function identity(path,file=false){
  const info=lstatSync(path,{bigint:true})
  assert.ok(info.ino>0n&&realpathSync.native(path)===path&&(file?info.isFile()&&info.nlink===1n:info.isDirectory()))
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 只认本批新控制器的空登记与同仓两个独立检出。沿用目录组原件核验，不启动 Git，也不跟随外来指针。 */
function begin(ui,output){
  const {root,profile,sample,database}=ui
  assert.ok(output===join(tmpdir(),'shots')&&readdirSync(output).length===0)
  assert.ok(database===join(profile,'bandi-p3-review.sqlite')&&!existsSync(join(profile,'meter.jsonl')))
  const original=identity(output),{unchanged}=rootsSample(ui)
  const link=join(sample,'复核','.git')
  const actual=join(sample,'前端','.git','worktrees','复核')
  // 检查三方登记关系，不能把两个普通目录或不同仓库上的相同名字当作一棵工作树的两份检出。
  identity(link,true)
  identity(actual)
  const back=join(actual,'gitdir')
  identity(back,true)
  assert.ok(readFileSync(link,'utf8').trim().replaceAll('/','\\')==='gitdir: '+actual)
  assert.ok(readFileSync(back,'utf8').trim().replaceAll('/','\\')===link)
  return ()=>{unchanged();assert.ok(identity(output)===original)}
}

/** 依次使用两个随机虚构站点。沿用任职问答环回的题面和分段，保证后台能对收到的唯一片段逐字核对。 */
function cases(){
  const token=()=>randomBytes(5).toString('hex').toUpperCase()
  return ['前端','复核'].map((folder,i)=>{
    const code='L'+token(),other='X'+token(),seats=randomInt(20,38)+20*i
    return {folder,name:['灯会甲','灯会乙'][i],label:i?'乙':'甲',code,other,seats,member:'本地私聊 P'+token(),
      rule:'虚构站点 '+code+' 的进场名额为 '+seats+' 人。',excluded:'未选虚构站点 '+other+' ，预约暂停。'}
  })
}

/** 仅截取主动确认前的本地索引和实际投影。弹窗顶层用原节点遮挡路径，隐藏后台路径、未选规则与随机标识。 */
async function capture(work,label,width){
  const {ui,watch,files,output,check}=work
  const {page}=ui
  await resize(ui,width)
  check()
  watch.check()
  const modal=page.locator('dialog[open]')
  assert.equal(await modal.count(),1)
  assert.ok(await page.evaluate(w=>innerWidth===w&&innerHeight===900&&document.documentElement.scrollWidth<=w&&
    [...document.querySelectorAll('dialog[open],dialog[open] .choices')].every(node=>node.scrollWidth<=node.clientWidth+1),width))
  // 原生目录已关闭，遮罩仅用于截图。窗口尺寸、资料命中及选择内容均在隐藏敏感原文之前由调用方核实。
  const style='dialog .source .small,dialog .excerpt,dialog .choices>p:not([class]){color:transparent!important;background:#d9dbe6!important}'
  const mask=[page.getByText(ui.root),page.locator('.orgStep .excerpt,.orgFolders .small,.orgPick .small'),
    page.getByText(/[LX][A-F0-9]{10}|本地私聊 P/)]
  const bytes=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6',style})
  check()
  const name='T02-'+label+'-'+width+'.png'
  writeFileSync(join(output,name),bytes,{flag:'wx'})
  checkImage(join(output,name),width)
  files.push(name)
}

/** 定位已进入的任期窗口，按项目与公共身份双重定位。不允许把同一成员私聊的稿件作为任期草稿。 */
async function panel(page,item){
  const area=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await area.getByRole('heading',{name:'资料 Bot · '+item.name,exact:true}).waitFor()
  return area
}

/** 从主窗创建新项目并单独授予本项目唯一目录。为同一负责人同时保存一条不同的成员私聊，供后续跨入口反查。 */
async function create(ui,item){
  const {page,field,sample}=ui
  const click=name=>button(page,name).click()
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(item.name)
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  await field('默认引擎').selectOption('Codex')
  await choose(ui,item)
  await panel(page,item)
  // 项目关联不意味着成员已获权，先查默认未选状态，再只授予所选工作树。
  await click('配置资料 Bot')
  const config=page.getByRole('dialog',{name:'配置任职',exact:true})
  await config.waitFor()
  assert.equal(await config.locator('.orgPick input').count(),1)
  const folder=config.getByLabel(join(sample,item.folder),{exact:true})
  assert.ok(!await folder.isChecked())
  await folder.check()
  await button(config,'确认保存').click()
  await config.waitFor({state:'hidden'})
  // 相同任职的个人联系须和项目负责人任期分账，任期稿与普通私聊必须分别可追溯。
  await click('联系资料 Bot')
  const member=page.getByRole('region',{name:'成员对话',exact:true})
  await member.waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  await field('消息草稿').fill(item.member)
  await button(member,'保存草稿').click()
  await member.getByText('已同步',{exact:true}).waitFor()
  await click('进入负责人对话')
  const contact=await panel(page,item)
  assert.equal(await field('消息草稿').inputValue(),'')
  for(const body of [item.rule,item.excluded]){
    await field('规则内容').fill(body)
    await button(contact,'确认记忆').click()
    await contact.getByText(body,{exact:true}).waitFor()
  }
  await field('消息草稿').fill(prompt)
  await button(contact,'保存草稿').click()
  await contact.getByText('已同步',{exact:true}).waitFor()
}

/** 本地核对必须出现且仅出现当前工作树与两条规则。重开沿用同一断言，不从登记数量猜测实际授权。 */
async function local(ui,item,shot){
  const {page,sample}=ui
  const contact=await panel(page,item)
  await button(contact,'核对本地输入').click()
  const modal=page.getByRole('dialog',{name:'本地输入核对'})
  await modal.waitFor()
  const text=await modal.innerText()
  for(const value of [item.name,item.rule,item.excluded,prompt,'已确认的任职规则 · 2','已授权的目录索引 · 1'])
    assert.ok(text.includes(value))
  // 唯一资源的真实位置和索引清单同时核对，不能用显示别名代替工作树。
  const source=modal.locator('.source')
  assert.equal(await source.count(),1)
  assert.ok(await source.locator('.small').textContent()===join(sample,item.folder))
  assert.ok((await source.innerText()).includes('package.json')&&!text.includes(item.member))
  if(shot)await shot()
  await button(modal,'关闭本地输入核对').click()
  await modal.waitFor({state:'hidden'})
  return contact
}

/** 分开核对授权目录和发送资料。真实问答预览只准含当前问题及勾中的一条规则，四题验证和本题确认仍是两次不同动作。 */
async function ask(work,item,i){
  const {ui,items,check}=work
  await create(ui,item)
  const contact=await local(ui,item,()=>capture(work,item.label+'目录',i?1280:1440))
  await button(contact,'核对任职问答').click()
  const modal=ui.page.getByRole('dialog',{name:'任职问答'})
  await button(modal,'验证本次任职').waitFor()
  const text=await modal.innerText()
  for(const label of [item.name+' · 资料 Bot · Codex','4 道虚构题','HTTP 明文','不含历史、目录或文件','仅限虚构文字'])
    assert.ok(text.includes(label))
  assert.equal(await modal.getByRole('checkbox').count(),2)
  assert.equal(await modal.locator('input:checked').count(),0)
  await modal.getByRole('checkbox',{name:item.rule,exact:true}).check()
  assert.equal(await modal.locator('input:checked').count(),1)
  const markers=items.flatMap(row=>row===item?[row.member,row.other]:[row.member,row.code,row.other])
  markers.push('字段说明.md','前端甲原文','复核丙原文','导出模板.csv','周一例会.md','package.json',ui.root)
  check()
  // 沿用原任职问答的验证、计时、答案与引用核对。截图回调在确认可用且勾选之前，逐字比对真正待发的投影。
  return deliver({ui,modal,item,markers,shot:async()=>{
    assert.ok(await modal.locator('.msg').textContent()===prompt)
    assert.ok(await modal.locator('.excerpt').textContent()==='片段 1　'+item.rule)
    await capture(work,item.label+'核对',i?1024:1280)
    check()
  }})
}

/** 使用本轮审批外的组织问答账本独立核对任职、规则、唯一目录与原答复归属。只取本次比对所需的状态与地址。 */
async function addresses({app,database,profile},items){
  const rows=await app.evaluate(({app},{database,profile,prompt,items})=>{
    const {join}=process.getBuiltinModule('node:path')
    if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
      throw Error('WINDOW')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('SCOPE_DENIED')
      // 全新库不得借用历史回答或队列执行，不将多条重复投递按最终状态合并。
      const counts=db.prepare(`SELECT (SELECT count(*) FROM organization_answers) n,
        (SELECT count(*) FROM attempts)+(SELECT count(*) FROM queue_calls)+(SELECT count(*) FROM plan_versions) other,
        (SELECT count(*) FROM org_scopes WHERE kind='project') projects,(SELECT count(*) FROM org_grants) grants`).get()
      if(counts.n!==items.length||counts.projects!==items.length||counts.grants!==items.length||counts.other)
        throw Error('INVALID_COUNT')
      const result=db.prepare(`SELECT s.id scopeId,s.revision,s.name,s.leadRevision,p.id postId,t.termId,r.alias,
          p.draft privateDraft,t.draft,a.question,a.answer
        FROM organization_answers a JOIN org_scopes s ON s.id=a.scope AND s.kind='project'
        JOIN org_posts p ON p.scope=s.id AND p.id=a.postId AND p.permission=a.permission AND p.botId=a.botId
        JOIN org_lead_terms t ON t.scope=s.id AND t.postId=p.id AND t.termId=a.termId AND t.leadRevision=s.leadRevision
        JOIN org_grants g ON g.scope=p.scope AND g.postId=p.id
        JOIN org_resources r ON r.id=g.resource AND r.scope=g.scope AND r.active=1
        WHERE p.botId='research' AND p.active=1 AND s.leadId=p.id AND t.endedAt IS NULL ORDER BY a.cursor`).all()
      // 逐项对照当时的原问题与唯一选段，原成员私聊仍在本地，不能误认成任期中的已投内容。
      return result.map(({scopeId,postId,termId,leadRevision,revision,name,alias,draft,privateDraft,question,answer},i)=>{
        const row=items[i],reply=JSON.parse(answer)
        if(name!==row.name||alias!==row.folder||draft!==prompt||question!==prompt||privateDraft!==row.member||
          reply.state!=='completed'||reply.text!==row.received||JSON.stringify(reply.excerpts)!==JSON.stringify([row.rule])||
          JSON.stringify(reply.citations)!=='[1]')throw Error('INVALID_RECEIPT')
        return {name,address:{scopeId,postId,termId,leadRevision,revision}}
      })
    }finally{db.close()}
  },{database,profile,prompt,items})
  assert.equal(rows.length,items.length)
  for(const key of ['scopeId','postId','termId'])assert.equal(new Set(rows.map(row=>row.address[key])).size,rows.length)
  return rows
}

/** 在独立控制器重开原登记后逐项回查。旧回答只可读取，未选、换项目、拼接身份和私聊均无重发资格。 */
async function recovered(ui,rows,items){
  const {page,field}=ui
  for(const [i,item] of items.entries()){
    await button(page.locator('nav.side'),item.name).click()
    const contact=await local(ui,item)
    await checkAccess(page,rows,i)
    await button(contact,'任职问答记录').click()
    const modal=page.getByRole('dialog',{name:'任职问答'})
    assert.ok(await modal.locator('[aria-label="原答复"]').textContent()===item.received)
    assert.ok(await modal.locator('.excerpt').textContent()==='片段 1　'+item.rule)
    assert.equal(await button(modal,'确认发送本题').count(),0)
    await button(modal,'返回对话').click()
    await modal.waitFor({state:'hidden'})
    // 仍须亲自重新选规则和验证。仅打开核对页，不执行第三批预检或任何补发。
    await button(contact,'核对任职问答').click()
    await button(modal,'重新核对本题').click()
    await button(modal,'验证本次任职').waitFor()
    assert.equal(await modal.locator('input:checked').count(),0)
    assert.equal(await button(modal,'确认发送本题').count(),0)
    await button(modal,'返回对话').click()
    await modal.waitFor({state:'hidden'})
    // 同一任职的私聊草稿仍单独归属。只读取本批脚本写入的虚构标记。
    await button(page,'联系资料 Bot').click()
    await page.getByRole('region',{name:'成员对话',exact:true}).waitFor()
    assert.ok(await field('消息草稿').inputValue()===item.member)
  }
}

/** 仅使用同版控制器新建的桌面工作区。安装前后均由上层决定运输类型，原生选框失败或身份漂移立即停止，不换入口。 */
export async function run({launch,output,runtime,stage}){
  assert.ok(typeof stage==='boolean'&&process.env.BANDI_WIN_ACCEPTANCE===(stage?'stage':'installed'))
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&typeof runtime==='string'&&runtime!=='{}')
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!existsSync(join(tmpdir(),name)))
  const first=await launch({mode:'desk',runtime}),watch=watchMainWindow(first)
  const files=[],items=cases(),results=[]
  let check,rows,ledger,meter,saved
  try{
    first.page.setDefaultTimeout(16000)
    check=begin(first,output)
    check()
    await addresses(first,[])
    await resize(first,1440)
    // 只按同一公共身份的两个独立范围先后出题。未启动过的另一任职不继承资格，也不重复发送任何已投问题。
    const work={ui:first,items,files,check,watch,output}
    for(const [i,item] of items.entries()){
      results.push(await ask(work,item,i))
      check()
      rows=await addresses(first,items.slice(0,i+1))
    }
    const one=['verify','verify','verify','verify','ask']
    ledger=usage(first.profile,[...one,...one])
    meter=join(first.profile,'meter.jsonl')
    saved={id:identity(meter,true),bytes:readFileSync(meter)}
    assert.deepEqual(first.errors,[])
    watch.check()
  }finally{watch.end();await first.app.close()}
  confirmTrialExit(first.child)
  // 再次从本轮登记签发新号，不能用旧窗口、旧控制器闭包或复制库冒充重开。
  check()
  const second=await launch({mode:'desk',runtime}),observer=watchMainWindow(second)
  try{
    assert.ok(second.database===first.database&&second.app!==first.app&&second.child!==first.child)
    check()
    await resize(second,1024)
    assert.ok(JSON.stringify(await addresses(second,items))===JSON.stringify(rows))
    await recovered(second,rows,items)
    check()
    assert.ok(identity(meter,true)===saved.id&&readFileSync(meter).equals(saved.bytes))
    assert.deepEqual(second.errors,[])
    observer.check()
  }finally{observer.end();await second.app.close()}
  confirmTrialExit(second.child)
  // 计量仅按本轮实际运输分类，重开前后原件逐字一致。原生确认属于自动化，不能记作真人首选。
  assert.ok(identity(meter,true)===saved.id&&readFileSync(meter).equals(saved.bytes))
  const result={场景:'T02 双工作树',操作:'脚本代点',原生父目录:2,同仓不同检出:true,公共身份:1,项目任职:2,本地目录:['前端','复核'],
    各自索引:1,任职问答:results,独立核验次数:8,重开原答复与引用:2,跨范围拒绝:2,拼接任职拒绝:2,私聊隔离:2,
    重开计量新增:0,额外窗口:0,截图:files,[stage?'环回':'实传']:ledger}
  safeJson(result)
  return result
}
