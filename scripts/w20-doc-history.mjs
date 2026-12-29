import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {safeJson} from './win-report.mjs'
import {docsStages} from './w20-docdesk-proof.mjs'
import {guardCount,observeStatus,refuseExport} from './w20-doc-history-frame.mjs'
import {historyDigest,historyProof} from './w20-doc-history-proof.mjs'
import {usage} from './w20-window.mjs'

const name='doc-history-proof.json'
const reasons={
  engine:'仅保存本地草案。文档生成仅支持 Codex，不会自动更换引擎。',
  sources:'仅保存本地草案。未选引用原文，不能生成文档。'
}
const goal='撰写本周上线周报，列出计划和建议及准备进展。'
const fixed='引用全部选中片段，列出冲突和需要谁确认的事项。'
const hash=text=>createHash('sha256').update(text,'utf8').digest('hex')

/** 将不可信数据留在内存，异常仅用固定阶段标识。不得将聊天、任务号或内部文件位置放入脚本回执。 */
function check(ok,reason){
  if(!ok)throw Error('DOC_HISTORY_'+reason)
}

/** 只接外层核过候选的两种完整草案模式。首窗之前检查专属旁证不存在，旧场景与其他文档路径不写入。 */
export function historySlot(mode,stage){
  check((mode==='docdesk-full'&&stage==='installed')||(mode==='docdesk-full-local'&&stage==='stage'),'MODE')
  check(!lstatSync(join(tmpdir(),name),{throwIfNoEntry:false}),'EXISTS')
}

/** 在当前主窗随用户主动回查捕获一次 task.status 归属，直至响应使目标出现才读地址，不用旧视图补发。 */
async function open(ui,target){
  const {page,app,profile}=ui
  await button(page,'转为任务').waitFor()
  const listener=await app.evaluateHandle(observeStatus,profile)
  try{
    await button(page,'转为任务').click()
    await target.waitFor()
    return await listener.evaluate(state=>state.read())
  }finally{
    try{await listener.evaluate(state=>state.dispose())}finally{await listener.dispose()}
  }
}

/** 按实际界面的绑定查询，不提交路径、旧确认票或写命令。version 只在冷启查询历史版本时提供。 */
async function read(ui,binding,edition){
  const {attemptId,...view}=binding,requestId=randomUUID()
  const command=edition?{op:'task.version',...view,requestId,confirmationId:edition.confirmationId,version:edition.version}:
    {op:'task.status',...view,requestId,attemptId}
  const reply=await ui.page.evaluate(action=>window.bandi.request(action),command)
  check(reply?.requestId===requestId&&reply.viewId===view.viewId&&reply.status&&!reply.error&&!reply.preview,'READ')
  return reply.status
}

/** 比对失去生成资格的已保存草案。仅核验当前引擎、三处选段或明确的空选段及其对应原因，不发生成请求。 */
export function localDraft(status,{kind,attemptId,summary}){
  const {draft,revision,localOnly,work,offer}=status??{},other=kind==='engine'
  check((other||kind==='sources')&&draft&&!work&&!offer&&localOnly===kind&&revision===(other?1:2)&&
    draft.revision===revision&&draft.attemptId===attemptId&&draft.owner==='research'&&draft.goal===goal,'DRAFT')
  check(draft.engine===(other?'Antigravity':'Codex')&&draft.engine===summary.engine&&draft.criteria===summary.criteria&&
    draft.message===summary.message&&draft.message?.trim()&&same(draft.indices,other?[0,1,2]:[]),'DRAFT_FIELDS')
  // 不选段只影响本次任务，不能替换定稿或自动检回三条原件。选了其他引擎也不得把引用暗中清空。
  check(Array.isArray(draft.sources)&&draft.sources.length===(other?3:0)&&
    same(draft.sources.map(s=>s.name+' · '+s.location),summary.refs)&&
    same(draft.sources.map(s=>s.version.slice(0,10)),summary.versions),'DRAFT_REFS')
}

/** 从面板读取已保存的目标、条件、答复和三件引用，明确区分无引用与引擎不支持，保留原文仅供本批比较。 */
async function summary(draft,kind,criteria){
  const other=kind==='engine',engine=other?'Antigravity':'Codex'
  await draft.getByText(reasons[kind],{exact:true}).waitFor()
  const box=draft.getByRole('region',{name:'任务摘要'})
  check(await draft.getByText('草案 v'+(other?1:2)+' · 未派发',{exact:true}).isVisible()&&
    await button(draft,'确认并生成初稿').isDisabled()&&!await draft.locator('.taskOffer').count(),'LOCAL')
  const [condition,message]=await box.locator('.pair .excerpt').allTextContents()
  const refs=await box.locator('.pair .flex').allTextContents(),versions=await box.locator('.pair small').allTextContents()
  check(await box.locator('h3').textContent()===goal&&condition===criteria&&message?.trim()&&
    (await box.locator('.pair').first().innerText()).endsWith(' · '+engine)&&refs.length===(other?3:0)&&
    refs.length===versions.length&&versions.every(v=>/^[0-9a-f]{10}$/.test(v)),'SUMMARY')
  return {engine,criteria,message,refs,versions}
}

/** 仅在完整草案编辑区调整三项引用。每项必须与第一次的名称、段号和版本一致，禁止从其他回答拼接。 */
async function choose(draft,prior,selected){
  const rows=draft.locator('fieldset .source label.part')
  check(await rows.count()===3&&await draft.getByLabel('任务引擎').inputValue()==='Codex'&&
    await draft.getByLabel('任务目标').inputValue()===goal,'EDIT')
  for(const [i,ref] of prior.refs.entries()){
    const row=rows.nth(i),box=row.getByRole('checkbox')
    check((await row.textContent()).trim()===ref+' · '+prior.versions[i]&&await box.isChecked()===!selected,'SELECTION')
    await box.setChecked(selected)
    check(await box.isChecked()===selected,'SELECTION')
  }
}

/** 核实服务端显示的文档、意见状态和不可导出的实际业务原因，返回只含当前所见版本身份的导出前置参数。 */
export function deniedEdition(work,{version,pending,latest}){
  const {document:doc,history,review,confirmationId}=work??{}
  check(work?.live===true&&work.state==='submitted'&&history?.latest===3&&!work.lastExport&&
    review?.accepted===false&&review.canAccept===false&&doc?.version===version&&doc.parentVersion===(version-1||null),'EDITION')
  check(doc.digest===hash(doc.body)&&doc.sources.length===3&&doc.paragraphs.length>=3&&
    (doc.author==='user')===(version===2),'DIGEST')
  if(version===3){
    check((pending===2||pending===1)&&review.reason==='请先逐条核对意见及本版依据。'&&
      !history.returned&&history.items.length===2,'PENDING')
    const [a,b]=history.items
    // 一条在当前首段具备明确依据，另一条没有姓名的依据，不能把模型已答复当成人工已解决。
    check(a.id===1&&a.required===true&&a.paragraph===1&&a.evidenceVersion===3&&b.id===2&&b.required===false&&
      b.paragraph===null&&b.evidenceVersion===undefined&&b.needsReview===true&&!b.decision,'EVIDENCE')
    check([a,b].every(item=>item.replyVersion===3&&item.reply?.trim()&&item.raised===2)&&
      (pending===2?a.needsReview===true&&!a.decision:
        a.needsReview===false&&a.decision==='resolved'&&a.decisionVersion===3),'DECISION')
  }else{
    // 只认同一任务的真实旧稿。不能用第三版摘要配一个旧版号去触发无意义的版本冲突。
    check([1,2].includes(version)&&review.reason==='请打开最新版本重新核对。'&&
      latest?.confirmationId===confirmationId&&latest.document.deliveryId===doc.deliveryId&&
      latest.document.taskId===doc.taskId&&latest.document.digest!==doc.digest&&
      same(latest.document.sources,doc.sources),'HISTORY')
  }
  return {confirmationId,version,deliveryId:doc.deliveryId,digest:doc.digest}
}

/** 将页面逐段正文和引用号同实际服务工作对象对应。前置动作不得来自未选中的历史版本。 */
async function displayed(modal,doc){
  const paragraphs=await modal.getByLabel('文档正文').locator('p').evaluateAll(nodes=>nodes.map(node=>({
    text:node.querySelector('.excerpt')?.textContent,note:node.querySelector('.docNote')?.textContent??null,
    manual:!!node.querySelector('.manual')
  })))
  const expected=doc.paragraphs.map(p=>({text:p.text,note:p.source===null?null:'['+p.source+']',manual:p.manual===true}))
  check(same(paragraphs,expected)&&!await button(modal,'导出 Markdown').count()&&
    await modal.getByLabel('文档版本',{exact:true}).inputValue()===String(doc.version),'VISIBLE')
}

/** 以实际绑定发起单次无路径前置核对。导出框保护只在本次反例内，之后重新读取同版本并复查磁盘与计量。 */
async function refusal({ui,desk,binding,modal,version,pending,latest}){
  const edition=latest?{version,confirmationId:latest.confirmationId}:undefined
  const count=latest?6:3
  desk.ledger(count)
  const {work}=await read(ui,binding,edition)
  const fields=deniedEdition(work,{version,pending,latest})
  await displayed(modal,work.document)
  const {scopeId,chatId,viewId,revision}=binding
  const action={op:'task.exportPrepare',scopeId,chatId,viewId,revision,...fields,requestId:randomUUID()}
  const result=await ui.app.evaluate(refuseExport,{profile:ui.profile,action})
  check(same(result,{conflict:true,released:true,picker:false}),'GUARD')
  // 确认拒绝没有改变原决定或任务状态。原件、成品与外部计量由普通工作区共享的冻结原件核对。
  const again=await read(ui,binding,edition)
  check(same(again.work,work),'CHANGED')
  await displayed(modal,work.document)
  desk.ledger(count)
  return work
}

/** 限定同一初次进程的两个保稿反例，再接两次未决检查与本库冷启。任何步骤失败都不补发或改走原始短路。 */
export async function historyChecks({ui,desk,mode,stage}){
  historySlot(mode,stage)
  check(ui.git===true&&ui.acceptance==='desk'&&ui.projectDelivery===false&&!ui.project,'ROLE')
  // 此前要求保存函数可写，与实装要求的四锁相反。首窗、重开只认受控的 desk 入口，并验证各自独立计数。
  check(await ui.app.evaluate(guardCount,ui.profile)===0,'SENTINEL')
  let anti,binding,early,current,latest,normalCount,coldCount,finished=false
  const saved=[],pending=[],older=[]
  /** 两处保稿时只有个人四证一答和文档四证，不能多出生成、另一次验证或额外使用量。 */
  function localMeter(){
    desk.check()
    const rows=usage(ui.profile,docsStages.slice(0,9))
    if(!early)early=rows
    check(same(early,rows),'LOCAL_METER')
  }
  /** 在冷启首次打开最新交付时重获实际订阅，只在同一任务、第三版已验收且导出成功时检查两个历史版本。 */
  function cold(next){
    check(current&&!latest&&normalCount===3&&same(pending,[2,1])&&next.app!==ui.app&&next.database===ui.database&&
      next.profile===ui.profile&&next.git===true&&next.acceptance==='desk'&&next.projectDelivery===false&&!next.project,'COLD')
    let active
    return {
      /** 实际读取原任务后，以全新查看号关联，不能携带初次控制器的原视图身份或任何许可。 */
      async open(){
        check(!active&&!latest,'REPEAT')
        check(await next.app.evaluate(guardCount,next.profile)===0,'SENTINEL')
        const modal=next.page.getByRole('dialog',{name:'文档预览'})
        active=await open(next,modal.getByText('文档 v3 · 已验收',{exact:true}))
        check(active.viewId!==binding.viewId&&same({...active,viewId:binding.viewId},binding),'REBIND')
        const {work}=await read(next,active)
        // 只有最新一次真实成功导出的版本可以作为对照。内容与归属来自原工作区业务状态，不能手填。
        check(work?.live===true&&work.confirmationId===current.confirmationId&&same(work.document,current.document)&&
          work.review?.accepted===true&&work.lastExport?.state==='succeeded'&&work.lastExport.version===3&&
          !work.lastExport.canReveal&&work.document.body===desk.content(),'ACCEPTED')
        latest=work
      },
      /** 历史稿按本人看到的版本逐项核对，再确认唯一成品仍为第三版，禁止代选覆盖目标。 */
      async previous(modal,version){
        check(!!latest&&version===older.length+1&&version<=2,'ORDER')
        const work=await refusal({ui:next,desk,binding:active,modal,version,latest})
        check(same((await read(next,active)).work,latest)&&desk.content()===latest.document.body,'LATEST')
        older.push(work.document.version)
      }
    }
  }
  return {
    /** 第一次仅保存不支持的引擎；重载前先核清原因，重载后再比对全部本地内容。 */
    async beforeReload(draft){
      check(!anti,'ORDER')
      localMeter()
      anti=await summary(draft,'engine',fixed)
    },
    /** 用原任务入口重新查看，确认当前服务返回明确的引擎限制，界面没有自动换回 Codex。 */
    async afterReload(draft){
      check(anti&&!binding,'ORDER')
      binding=await open(ui,draft)
      const after=await summary(draft,'engine',fixed)
      check(same(anti,after),'LOST')
      localDraft(await read(ui,binding),{kind:'engine',attemptId:binding.attemptId,summary:after})
      localMeter()
      saved.push('引擎不支持')
    },
    /** 明确选择 Codex 后取消所有引用。仅关闭而不取消本次草案，回查本版保留回答和条件后，再逐项恢复原选段。 */
    async withoutSources(draft,criteria){
      check(same(saved,['引擎不支持']),'ORDER')
      await choose(draft,anti,false)
      await button(draft,'核对草案').click()
      const local=await summary(draft,'sources',criteria)
      check(local.message===anti.message,'ANSWER')
      await button(draft,'关闭单步任务草案').click()
      await draft.waitFor({state:'hidden'})
      const reopened=await open(ui,draft)
      check(same(reopened,binding)&&same(await summary(draft,'sources',criteria),local),'RESTORE')
      localDraft(await read(ui,binding),{kind:'sources',attemptId:binding.attemptId,summary:local})
      // 保稿不能把原件勾选复原；只经本人编辑入口重新勾选，这里没有确认或重选文件的特权。
      await button(draft,'修改草案').click()
      check(await draft.getByLabel('验收条件').inputValue()===criteria,'CRITERIA')
      await choose(draft,anti,true)
      localMeter()
      saved.push('未选引用')
    },
    /** 未决意见数应严格由二变一，二次检查必须同一确认、同一正文、同一交付，不沿用第一次拒绝结果。 */
    async pending(modal,count){
      check(saved.length===2&&count===2-pending.length&&count>0,'ORDER')
      const work=await refusal({ui,desk,binding,modal,version:3,pending:count})
      if(current)check(current.confirmationId===work.confirmationId&&same(current.document,work.document),'REVISION')
      current=work
      pending.push(count)
    },
    cold,
    /** 原操作结束后再查选址次数。首窗的取消、覆盖被拒、重选覆盖恰好三次，冷启只允许回看历史与原件。 */
    async completed(currentUI,first){
      const observed=await currentUI.app.evaluate(guardCount,currentUI.profile)
      if(first){
        check(currentUI.app===ui.app&&same(pending,[2,1])&&normalCount===undefined&&observed===3,'NORMAL_COUNT')
        normalCount=observed
      }else{
        check(currentUI.app!==ui.app&&same(older,[1,2])&&coldCount===undefined&&observed===0,'COLD_COUNT')
        coldCount=observed
      }
    },
    /** 正常交付、两次启动、选址和原证据均已核实后才独占写一份脱敏旁证，原报告不加字段。 */
    finish(report){
      check(!finished&&latest&&same(older,[1,2])&&same(pending,[2,1])&&saved.length===2,'INCOMPLETE')
      const rows=desk.ledger(9)
      check(same(rows.slice(0,9),early),'METER')
      // 新签发只面向第八候选。原候选仅允许独立核对历史旁证。
      const edition=8
      const data={候选:edition,场景:mode,操作:report.操作,来源:report.来源,计量摘要:historyDigest(rows),
        保稿:saved,明确原因:saved.length,原草案回查:saved.length,自动切换引擎:0,保稿新增计量:0,
        三版未决数:pending,重开历史版:older,当前目标与正文一致:pending.length+older.length,服务拒绝:4,拒绝原因:'REVISION_CONFLICT',
        仅反例阻断保存框:true,临时拒绝已解除:4,反例保存框:0,反例写入:0,反例新增计量:0,正常导出版本:latest.document.version,
        正常导出选址计数:normalCount,重开选址计数:coldCount}
      // 批次互斥且绑定本次工作区最终计量。原件发生变化、旧文件占名或回执不足均原地停止。
      historyProof(mode,data,report,edition)
      finished=true
      desk.check()
      writeFileSync(join(tmpdir(),name),safeJson(data),{flag:'wx'})
    }
  }
}
