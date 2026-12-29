import assert from 'node:assert/strict'
import {randomBytes,randomInt} from 'node:crypto'
import {existsSync,lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {resize} from './win-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {remember,recovered} from './w20-context-reopen.mjs'

// 双工作树实测复用相同问题、主动验证与跨任职拒绝检查，避免桌面入口另写一套较弱的核验。
export {prompt,deliver,checkAccess}

const widths=[1440,1280,1024]
const prompt='只根据本次引用的虚构站点规则，写出站点编号和进场名额，用阿拉伯数字并引用片段。'

/** 只在父控制器已核准的专用新窗口中建立任职。通过产品选用同一公共身份，不导入个人或旧项目的资料。 */
async function enter({page,click,field},item,index) {
  await click('AI 组织')
  if (index<2) {
    await click('新建项目')
    await field('项目名称').fill(item.name)
    await field('选用公共 Bot').check()
  } else {
    await click('新建团队')
    await field('团队名称').fill(item.name)
    await click('确认创建团队')
    await click('添加任职')
  }
  const choices=field('公共 Bot')
  assert.ok(!(await choices.innerText()).includes('专属核验员'))
  await choices.selectOption({label:'资料 Bot'})
  await field('默认引擎').selectOption('Codex')
  await click(index<2?'创建并进入':'确认任职')
  if (index>=2) await click('联系资料 Bot')
  // 专属成员只在甲项目新增。乙项目及团队的公共候选既不能出现它，也不能带入甲的规则。
  if (!index) {
    await click('添加任职')
    await field('创建专属 Bot').check()
    await field('专属 Bot 名称').fill('专属核验员')
    await click('确认任职')
    await page.getByText('专属核验员',{exact:true}).first().waitFor()
  }
  const panel=page.getByRole('region',{name:index<2?'项目负责人对话':'成员对话',exact:true})
  await panel.getByRole('heading',{name:'资料 Bot · '+item.name,exact:true}).waitFor()
  assert.ok(await field('消息草稿').inputValue()===''&&await field('规则内容').inputValue()==='')
  return panel
}

/** 由本人操作链保存两条不同规则。后续只选第一条，第二条和其他任职的标记均不可出现在答复中。 */
async function prepare({page,field},panel,item) {
  for(const body of [item.rule,item.excluded]){
    await field('规则内容').fill(body)
    await button(panel,'确认记忆').click()
    await panel.getByText(body,{exact:true}).waitFor()
  }
  await field('消息草稿').fill(prompt)
  await button(panel,'保存草稿').click()
  await button(panel,'核对本地输入').click()
  const local=page.getByRole('dialog',{name:'本地输入核对'})
  assert.ok((await local.innerText()).includes('已确认的任职规则 · 2'))
  assert.ok((await local.innerText()).includes('已授权的目录索引 · 0'))
  await button(local,'关闭本地输入核对').click()
  // 任职问答与本地输入核对是两项操作。缺证时不能出现直接发送，选取规则也不能触发验证。
  await button(panel,'核对任职问答').click()
  const modal=page.getByRole('dialog',{name:'任职问答'})
  await modal.waitFor()
  const content=await modal.innerText()
  for(const label of [item.name+' · 资料 Bot · Codex','4 道虚构题','HTTP 明文','未验证系统级','不含历史','仅限虚构文字'])
    assert.ok(content.includes(label))
  assert.ok(await modal.getByRole('checkbox').count()===2&&await modal.locator('input:checked').count()===0)
  assert.ok(await button(modal,'确认发送本题').count()===0)
  await modal.getByRole('checkbox',{name:item.rule,exact:true}).check()
  assert.equal(await modal.locator('input:checked').count(),1)
  return modal
}

/** 在首个已核对面板连续检查三档布局，截取的只是虚构输入和权限说明，答复正文从不进入归档。 */
async function capture(ui,modal,output) {
  const files=[]
  for(const width of widths) {
    await resize(ui,width)
    assert.ok(await ui.page.evaluate(w=>innerWidth===w&&document.documentElement.scrollWidth<=w&&
      [...document.querySelectorAll('dialog[open],dialog[open] .choices')].every(node=>node.scrollWidth<=node.clientWidth),width))
    assert.ok(await button(modal,'确认发送本题').isDisabled())
    const file='任职问答核对-'+width+'.png'
    const png=await ui.page.screenshot({scale:'css',mask:[ui.page.getByText(ui.root)],maskColor:'#d9dbe6'})
    writeFileSync(join(output,file),png,{flag:'wx'})
    checkImage(join(output,file),width)
    files.push(file)
  }
  return files
}

/** 每个独立任职只做一批四证和一次确认。仅返回脱敏计时与事实命中，不转存原生答复或模型信息。 */
async function deliver({ui,modal,item,markers,shot}) {
  const verify=button(modal,'验证本次任职')
  await verify.click()
  const confirm=button(modal,'确认发送本题')
  await confirm.or(modal.getByText(/未通过验证|原请求待核实|当前入口不可用/)).first().waitFor({timeout:165000})
  assert.ok(await confirm.isVisible()&&await confirm.isDisabled())
  const preview=await modal.innerText()
  assert.ok(preview.includes(prompt)&&preview.includes(item.rule)&&preview.includes('本次资料 · 1'))
  assert.ok(!markers.some(marker=>preview.includes(marker)))
  if (shot) await shot()
  // 最终确认必须单独勾选。遇到超时、失联或核对撤回直接停止本批，不重验也不重发。
  await modal.getByRole('checkbox',{name:'我已核对接收方、问题和资料，内容均为虚构',exact:true}).check()
  const start=performance.now()
  await confirm.click()
  const answer=modal.locator('[aria-label="本次答复"]')
  await answer.or(modal.getByText(/未通过验证|原请求待核实|当前入口不可用/)).first().waitFor({timeout:115000})
  const elapsed=Math.round(performance.now()-start)
  assert.ok(await answer.isVisible())
  const text=await answer.innerText()
  assert.ok(text.includes(item.code)&&new RegExp('(?:^|[^0-9])'+item.seats+'(?:[^0-9]|$)').test(text.replaceAll(item.code,'')))
  assert.ok(!markers.some(marker=>text.includes(marker)))
  assert.ok((await modal.innerText()).includes('答复引用 · 1'))
  assert.ok((await modal.innerText()).includes('片段 1　'+item.rule))
  // 正文只在本轮内存逐字比对，最终报告不返回现场属性。
  item.received=await answer.textContent()
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
  assert.ok(await ui.field('消息草稿').inputValue()===prompt)
  return {任职:item.name,已选规则:1,排除未选:true,跨范围标记:0,事实命中:true,确认到答复毫秒:elapsed}
}

/** 在同窗主进程依次建立四个范围并核验原生任职问答。只由父端建立全新专用角色、读取本轮计量及关闭窗口。 */
export async function run({ui,output}) {
  const {page,app,profile,root}=ui
  const field=name=>page.getByLabel(name,{exact:true}),click=name=>button(page,name).click()
  const work={...ui,field,click}
  assert.ok(output===realpathSync.native(output)&&lstatSync(output).isDirectory()&&!readdirSync(output).length)
  assert.ok(profile===join(root,'profile')&&!existsSync(join(profile,'meter.jsonl')))
  assert.ok(await app.evaluate(({app},profile)=>app.isPackaged&&app.getPath('userData')===profile&&
    app.getPath('sessionData')===profile,profile))
  assert.ok(await page.evaluate(()=>typeof window.bandi.organizationQuestion==='function'))
  const cases=['灯会甲','灯会乙','甲组','乙组'].map((name,index)=>{
    const code='L'+randomBytes(5).toString('hex').toUpperCase(),seats=randomInt(20,38)+20*index
    const other='X'+randomBytes(5).toString('hex').toUpperCase()
    return {name,code,seats,other,rule:'虚构站点 '+code+' 的进场名额为 '+seats+' 人。',
      excluded:'未选虚构站点 '+other+' ，预约暂停。'}
  })
  const results=[],files=[]
  await resize(work,1440)
  for(const [i,item] of cases.entries()) {
    const panel=await enter(work,item,i)
    const markers=cases.flatMap(row=>row===item?[row.other]:[row.code,row.other])
    const shown=await panel.innerText()
    assert.ok(!markers.some(marker=>shown.includes(marker)))
    const modal=await prepare(work,panel,item)
    const shot=i===0?async()=>{files.push(...await capture(work,modal,output))}:undefined
    results.push(await deliver({ui:work,modal,item,markers,shot}))
    // 撤销第一条已用规则后再次打开本地清单，旧片段不再出现。不会由撤销动作发起新题。
    const row=panel.locator('.orgStep').filter({hasText:item.rule})
    await button(row,'撤销记忆').click()
    await button(row,'确认撤销记忆').click()
    await row.waitFor({state:'detached'})
    await button(panel,'核对本地输入').click()
    const local=page.getByRole('dialog',{name:'本地输入核对'})
    const latest=await local.innerText()
    assert.ok(latest.includes('已确认的任职规则 · 1')&&latest.includes(item.excluded)&&!latest.includes(item.rule))
    await button(local,'关闭本地输入核对').click()
  }
  // 重载后按项目重新核对本人原任期，已撤销规则仍是原答复的历史依据，但不再是可选输入。
  await page.reload()
  await button(page.locator('nav.side'),cases[0].name).click()
  const original=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await original.getByRole('heading',{name:'资料 Bot · '+cases[0].name,exact:true}).waitFor()
  await button(original,'任职问答记录').click()
  const history=page.getByRole('dialog',{name:'任职问答',exact:true})
  assert.ok(await history.locator('[aria-label="原答复"]').textContent()===cases[0].received)
  assert.ok((await history.innerText()).includes(cases[0].rule))
  assert.equal(await button(history,'确认发送本题').count(),0)
  await button(history,'返回对话').click()
  assert.ok(!ui.errors.length)
  const result={场景:'T02',项目:2,团队:2,同一公共身份:true,排除甲专属:true,任职问答:results,
    撤销后本地排除:4,原答复与引用重载:true,目录授权:0,宽度:widths,截图:files}
  safeJson(result)
  remember(ui,'org',cases)
  return result
}

/** 只在本次已核实身份的原库内定位四条已回答的任职。地址仅供只读跨范围反例，正文和地址都不写入报告。 */
async function addresses(app,database) {
  const rows=await app.evaluate(({app},database)=>{
    if(!app.isPackaged)throw Error('INVALID_WINDOW')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(database,{readOnly:true})
    try{
      db.exec('BEGIN')
      if(db.prepare('SELECT count(*) n FROM organization_answers').get().n!==4)throw Error('INVALID_HISTORY')
      // 读取当前仍有效的任职及其原任期。主持人换任、撤权或被调离时不能用旧编号取得原有信息。
      const rows=db.prepare('SELECT a.scope scopeId,a.postId,a.termId,s.revision,s.name,t.leadRevision '+
        'FROM organization_answers a JOIN org_scopes s ON s.id=a.scope '+
        'JOIN org_posts p ON p.scope=a.scope AND p.id=a.postId AND p.active=1 AND p.permission=a.permission '+
        'LEFT JOIN org_lead_terms t ON t.termId=a.termId AND t.postId=a.postId AND t.endedAt IS NULL '+
        'WHERE a.answer IS NOT NULL AND a.botId=p.botId AND p.botId=? ORDER BY a.cursor').all('research')
      return rows.map(({scopeId,postId,termId,revision,name,leadRevision})=>
        ({name,address:{scopeId,postId,revision,...(termId?{termId,leadRevision}:{})}}))
    }finally{db.close()}
  },database)
  assert.ok(rows.length===4&&new Set(rows.map(row=>row.address.scopeId)).size===4)
  assert.ok(rows.every(({address},i)=>i<2?address.termId&&address.leadRevision:!address.termId))
  return rows
}

/** 仅发出状态和历史查询。原地址先证明有效，其他范围、拼接任职及同一负责人的普通私聊不能读到这份答复。 */
async function checkAccess(page,rows,index) {
  const result=await page.evaluate(async({rows,index})=>{
    const query=window.bandi.organizationQuestion,address=rows[index].address
    const status=await query({op:'status',address})
    if(status.state!=='completed')return false
    for(const row of rows.filter((_,i)=>i!==index)){
      const other=await query({op:'history',address:row.address})
      const mixed=await query({op:'history',address:{...address,postId:row.address.postId}})
      if(other.state!=='blocked'||mixed.state!=='blocked')return false
    }
    // 同一人的私聊允许查询其本人历史，但不能借本人身份拿到任期中的回答。
    if(address.termId){
      const {scopeId,postId,revision}=address
      const member=await query({op:'history',address:{scopeId,postId,revision}})
      if(member.state!=='history'||member.items.length!==0)return false
    }
    return true
  },{rows,index})
  assert.equal(result,true)
}

/** 恢复后仍由本人逐个打开四个任职。仅切换至重新核对页，不验证、不选材、不发送，也不调用自动恢复。 */
export async function afterReopen(context) {
  return recovered(context,'org',async({page,app,database,items})=>{
    const rows=await addresses(app,database)
    for(const [i,item] of items.entries()){
      assert.ok(rows[i].name===item.name)
      await button(page.locator('nav.side'),item.name).click()
      await page.locator('main .top .tag').filter({hasText:item.name}).first().waitFor()
      if(i>=2)await button(page,'联系资料 Bot').click()
      const panel=page.getByRole('region',{name:i<2?'项目负责人对话':'成员对话',exact:true})
      await panel.getByRole('heading',{name:'资料 Bot · '+item.name,exact:true}).waitFor()
      await checkAccess(page,rows,i)
      // 旧答复重显不代表核对仍有效。本人选择重新核对后，只应出现未选中的剩余规则与独立验证按钮。
      await button(panel,'核对任职问答').click()
      const modal=page.getByRole('dialog',{name:'任职问答',exact:true})
      assert.ok(await modal.locator('[aria-label="本次答复"]').textContent()===item.received)
      await button(modal,'重新核对本题').click()
      await button(modal,'验证本次任职').waitFor()
      assert.equal(await modal.locator('input:checked').count(),0)
      assert.equal(await button(modal,'确认发送本题').count(),0)
      assert.ok((await modal.innerText()).includes(item.excluded)&&!(await modal.innerText()).includes(item.rule))
      await button(modal,'返回对话').click()
      await modal.waitFor({state:'hidden'})
      // 历史引用必须来自原回答的快照，撤销规则后既不能丢失出处，也不能显示其他任职的原件。
      await button(panel,'任职问答记录').click()
      const answer=modal.locator('[aria-label="原答复"]')
      assert.ok(await answer.textContent()===item.received)
      assert.ok(await modal.locator('.excerpt').textContent()==='片段 1　'+item.rule)
      const text=await modal.innerText()
      assert.ok(!items.some(other=>text.includes(other.other)||other!==item&&text.includes(other.code)))
      assert.equal(await button(modal,'确认发送本题').count(),0)
      await button(modal,'返回对话').click()
      await modal.waitFor({state:'hidden'})
    }
    return {原答复与引用一致:4,跨范围查询拒绝:12,拼接任职拒绝:12,负责人私聊不含任期记录:2,
      已选规则:0,可直接发送:0,需独立重验:4}
  })
}
