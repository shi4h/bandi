import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {safeJson} from './win-report.mjs'

// 仅允许以下具名入口新建普通空白工作区。驱动在选定场景后加载，避免动态路径引入未授权的脚本。
const deskChecks=Object.freeze({
  'desk-order':()=>import('./w20-desk-order.mjs').then(module=>module.deskOrder),
  'desk-inbox':()=>import('./w20-desk-inbox.mjs').then(module=>module.deskInbox),
  'desk-roots':()=>import('./w20-desk-roots.mjs').then(module=>module.deskRoots),
  'desk-split':()=>import('./w20-desk-split.mjs').then(module=>module.deskSplit)
})

/** 读取刚由本批真实宿主写出的固定数字。每次验证四题与普通问题单列，绝不用字符数折算用量。 */
export function usage(profile,stages) {
  const path=join(profile,'meter.jsonl'),stat=lstatSync(path)
  assert.ok(stat.isFile()&&stat.nlink===1&&realpathSync.native(path)===path&&stat.size<65536)
  const rows=readFileSync(path,'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(rows.map(row=>row.stage),stages)
  // 空用量保留未知，请求、响应和接收状态仍须可查。不能通过记录任意正文转存宿主配置。
  return rows.map(({stage,status,elapsedMs,requestBytes,responseBytes,tokens})=>{
    assert.ok(status===200&&Number.isSafeInteger(elapsedMs)&&elapsedMs>=0)
    for(const n of [requestBytes,responseBytes])assert.ok(Number.isSafeInteger(n)&&n>0)
    assert.ok(tokens===null||Number.isSafeInteger(tokens)&&tokens>0)
    return {用途:stage,耗时毫秒:elapsedMs,请求字节:requestBytes,响应字节:responseBytes,实报Token:tokens,费用:null}
  })
}

/** 仅取固定阶段名称和仓内相对行号。底层异常可能包含命名管道、窗口内容及本机资料，不抄录原文。 */
export function failure(error,mode) {
  const label=/^T01 未核实（[\u4e00-\u9fff、与\d ]{1,32}）$|^历史验收未通过，阶段为[\u4e00-\u9fff]{1,10}$/
  const line=/(w20-[a-z-]+)\.mjs:(\d+)/.exec(error.stack??'')
  // 仅记录受控选择框的固定退出种类，拒绝将异常携带的标题、目录或进程信息写到报告。
  const picker=['org-roots','qgate-file','doc-expire','paper-native','qexpand','desk-material','desk-relocate','docdesk-nogit','docdesk-nogit-local','docdesk','docdesk-full','docdesk-local','docdesk-full-local'].includes(mode)&&/^PICKER_(?:2[1-9]|[3-8][0-9]|CLOSED|UNAVAILABLE)$/.test(error.message)
  // 失败交付的旧版号和时间线会出现同名文案。定位时仅记录封闭阶段与错误枚举，绝不保存匹配文字。
  const fail=mode==='w20-preflight-fail'&&/^T05_(?:SELECT|WAIT|APPROVE|OTHER|CHANGE|CHECK)_(?:DUPLICATE|TIMEOUT|ASSERT|UNKNOWN)$/.test(error.message)
  const receipt=['w20-preflight-cold','w20-preflight-return'].includes(mode)&&/^OWNER_PANEL_\d{1,3}_[0-9]$/.test(error.message)
  const material=['desk-material','desk-relocate'].includes(mode)&&/^MATERIAL_[A-Z_]{2,24}$/.test(error.message)
  // 仅收本机过期核对的封闭错误类别，旧页面原文、核对号和中转信息不能进入报告。
  const expiry=(mode==='queue-expire'&&/^QUEUE_EXPIRE_[A-Z_]{2,26}$/.test(error.message))||
    (mode==='doc-expire'&&/^DOC_EXPIRE_[A-Z_]{2,26}$/.test(error.message))||
    (mode==='org-expire'&&/^ORG_EXPIRE_[A-Z_]{2,30}$/.test(error.message))||
    (mode==='export-expire'&&/^EXPORT_EXPIRE_[A-Z_]{2,30}$/.test(error.message))
  const history=['docdesk-full','docdesk-full-local'].includes(mode)&&/^DOC_HISTORY_[A-Z_]{2,26}$/.test(error.message)
  // 普通工作区仅接受与场景同源的阶段码，不能附加原文、选择目录或用户资料。
  const localDesk=Object.hasOwn(deskChecks,mode)&&/^DESK_(?:ORDER|INBOX|ROOTS|SPLIT)_[A-Z_]{2,24}$/.test(error.message)&&
    error.message.startsWith(mode.toUpperCase().replace('-','_')+'_')
  const blocked=mode==='queue-blocked'&&/^QUEUE_BLOCKED_[A-Z_]{2,26}$/.test(error.message)
  // 原工作区在反向预览时曾意外断开，只登记本模块固定短码和位置，保留失效面板的独立旁证。
  const undo=['w20-desk-undo','w20-desk-decline'].includes(mode)&&/^DESK_UNDO_[A-Z_]{2,26}$/.test(error.message)
  // 主聊天只登记固定阶段，拒测试验复用撤销面板的故障位置；异常携带的资料、路径和第三方答复不可落盘。
  const direct=['qchat-one','qchat-two'].includes(mode)&&/^DIRECT_CHAT_[A-Z_]{2,24}$/.test(error.message)
  const refused=['w20-refusal-keep','w20-refusal-undo','w20-refusal-command'].includes(mode)&&
    /^DESK_(?:UNDO|REFUSAL)_[A-Z_]{2,26}$/.test(error.message)
  const stage=label.test(error.message)||picker||fail||receipt||material||expiry||history||blocked||undo||direct||refused||localDesk
    ?error.message:'流程未核实'
  const point=line?line[1]+':'+line[2]:'未知'
  const reason=['AssertionError','TimeoutError'].includes(error.name)?error.name:'中止'
  writeFileSync(join(tmpdir(),'failure.json'),safeJson({场景:mode,阶段:stage,位置:point,原因:reason}),{flag:'wx'})
}

/** 根据宿主传入的模式生成一次性本地握手。项目目录和历史对照无项目投递端，不能接入交付管道。 */
function options(mode) {
  const secret=()=>randomBytes(24).toString('hex')
  const live=/^(?:org|desk|memory|paper|qread|asklost|h10|h100|h1000)$/.test(mode)
  const runtime=live?process.env.BANDI_CODEX_RUNTIME:'{}'
  assert.ok(typeof runtime==='string'&&(!live||runtime!=='{}'))
  return {mode,channel:secret()+'.'+secret(),runtime}
}

/** 每个用例从独立的新库开始。执行回执和图像只交给本轮目录，重载时也核对同一主窗。 */
export async function exercise({input,control,launch,listen,stage}) {
  const {mode}=input
  assert.deepEqual(input,{scenario:'w20',mode})
  if(mode==='qstop-local'){
    // 只给安装前本机收件端一段回报。必须从原窗停止，重开查询同一份待核实本机回执。
    assert.equal(stage,'stage')
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const {localStop}=await import('./w20-stop-desk.mjs')
    try{return await localStop({launch,output,runtime:options('desk').runtime})}
    catch(error){failure(error,mode);throw error}
  }
  if(['qplan','qplan-local','qsuccession','qsuccession-local','docdesk','docdesk-full','docdesk-nogit','docdesk-local','docdesk-full-local','docdesk-nogit-local'].includes(mode)){
    // 同案分工与普通文档都要用原工作区入口。真实和环回地址仅由受控父进程选择，目录预检不能申请实装证据。
    assert.equal(stage,mode.endsWith('-local')?'stage':'installed')
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const scope={mode,launch,output,stage,runtime:options('desk').runtime}
    try{
      // 换任不重新提议或申请执行，须在同一个原工作区冷启核对两版交接。
      if(mode.startsWith('qsuccession'))return await (await import('./w20-succession.mjs')).succession(scope)
      if(mode.startsWith('qplan'))return await (await import('./w20-plan-live.mjs')).planLive(scope)
      // 仅完整草案在同一批回查旧版与未决版，不对其他入口添加操作。
      const history=mode==='docdesk-full'||mode==='docdesk-full-local'
      return await (await import('./w20-docdesk.mjs')).docDesk({...scope,history})
    }catch(error){failure(error,mode);throw error}
  }
  if(mode==='qisolate'||mode==='qisolate-local'){
    // 只有实装原会话可申请真实四证。目录预检在空环境验证受限对话，不能拿来证明普通问答可外发。
    const real=mode==='qisolate',output=join(tmpdir(),'shots')
    assert.equal(stage,real?'installed':'stage')
    mkdirSync(output)
    const {isolation}=await import('./w20-isolation.mjs')
    try{
      const result=await isolation({launch,output,runtime:real?options('desk').runtime:'{}',real})
      return {操作:'脚本代点',来源:real?'真实第三方 Codex':'本机业务核对',结果:result}
    }catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-preflight-brief'||mode==='w20-preflight-fail'){
    // 这两条目录预检都没有真实项目端与复核端。仅验界面状态、回执和文件边界。
    assert.equal(stage,'stage')
    try{
      if(mode==='w20-preflight-brief')return await (await import('./w20-brief-live.mjs')).exerciseBrief({launch,stage})
      return await (await import('./w20-fail-desk.mjs')).failDesk({launch,stage})
    }catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-preflight-visit'){
    // 待批切换检查只能操作合成提议，退出或重开后必须重新查看，不能给出写入许可。
    assert.equal(stage,'stage')
    try{return await (await import('./w20-return-check.mjs')).returnCheck({launch,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-preflight-cold'||mode==='w20-preflight-return'){
    // 只有本机合成题可复现冷启故障。正式入口必须另做双引擎的原始收件和队列归属比对。
    assert.equal(stage,'stage')
    try{return await (await import('./w20-ownership.mjs')).previewReceipt({stage,launch,reselect:mode==='w20-preflight-cold'})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-preflight-desk'){
    assert.equal(stage,'stage')
    const {exerciseDesk}=await import('./w20-desk-exercise.mjs')
    try{return await exerciseDesk({launch,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(['qdenied','qversion','qscope'].includes(mode)){
    // 三组独占监听器和隔离配置，仅允许当前原窗拒绝与失去资格后同库重开。
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const {run}=await import('./w20-denied.mjs')
    try{return await run({mode,launch,output,runtime:process.env.BANDI_CODEX_RUNTIME})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='desk-material'||mode==='desk-relocate'){
    // 两组都无可用引擎。无 Git 组检查原库重开，有 Git 组只移位当批新建的虚构资料，均不得打开双仓宿主。
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const run=mode==='desk-relocate'?(await import('./w20-desk-relocate.mjs')).deskRelocate:
      (await import('./w20-desk-material.mjs')).deskMaterial
    try{return await run({mode,launch,output,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(['h-cross-10','h-cross-100','h-cross-1000'].includes(mode)){
    // 与既有三档独立起批。预检只在原窗保存、回查两项目的本地草稿，实装才按原历史白名单完成四验一答。
    const {crossContext}=await import('./w20-cross-context.mjs')
    try{return await crossContext({mode,stage,launch,options,usage})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='brief-desk'){
    // 普通工作区仅核对本机首任、期限和简报排序，独立空运行时不复用双仓投递角色。
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const {briefDesk}=await import('./w20-brief-desk.mjs')
    try{return await briefDesk({mode,launch,output,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(Object.hasOwn(deskChecks,mode)){
    // 目录与拆单也从普通空白工作区开始。只允许已装候选同库两启，不能借预先绑定的双仓替代手选。
    assert.equal(stage,'installed')
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const run=await deskChecks[mode]()
    try{return await run({mode,launch,output,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='queue-blocked'){
    // 在无引擎的普通工作区并排核实本次覆盖和默认执行者，只核对文字入口，不验四证。
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const {queueBlocked}=await import('./w20-queue-blocked.mjs')
    try{return await queueBlocked({mode,launch,output,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='desk-check'){
    const {checkDesk}=await import('./w20-desk-check.mjs')
    try{return await checkDesk(launch)}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-replay'){
    // 重交确认在另一全新库中检查。只有未装载外发运行时的模拟队列能生成旧签收，不能冒充真实迟到回报。
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const {runReplay}=await import('./w20-plan-receipt.mjs')
    try{return await runReplay({launch,output})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-receipt'){
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const {runReceipt}=await import('./w20-plan-receipt.mjs')
    try{return {操作:'脚本代点',来源:'本机模拟接收',外发:0,结果:await runReceipt({launch,output})}}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-schedule'){
    const output=join(tmpdir(),'shots')
    mkdirSync(output)
    const {runQueue}=await import('./w20-plan-queue.mjs')
    try{return {操作:'脚本代点',来源:'本机模拟队列',外发:0,结果:await runQueue({launch,output})}}
    catch(error){failure(error,mode);throw error}
  }
  if(['w20-login','w20-login-offline'].includes(mode)){
    if(mode==='w20-login')assert.equal(stage,'installed')
    const {login}=await import('./w20-login.mjs')
    try{return await login({input,control,launch,listen,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(['w20-pair','w20-pair-offline'].includes(mode)){
    if(mode==='w20-pair')assert.equal(stage,'installed')
    const {pair}=await import('./w20-delivery-pair.mjs')
    try{return await pair({input,control,launch,listen,stage})}
    catch(error){failure(error,mode);throw error}
  }
  if(['w20-cut-before','w20-cut-during','w20-cut-after'].includes(mode)){
    // 只在同版实装受理当前真实提议，缺少中断或重开证据时终止本批，不从别的回合补证。
    assert.equal(stage,'installed')
    const {cut}=await import('./w20-cut.mjs')
    try{return await cut({mode,control,launch,listen,runtime:process.env.BANDI_CODEX_RUNTIME})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-late'){
    // 仅驱动本地交接顺序，不能把已收齐的原响应说成在服务器运行中停止。
    assert.equal(stage,'installed')
    const {late}=await import('./w20-late.mjs')
    try{return await late({control,launch,runtime:process.env.BANDI_CODEX_RUNTIME})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='w20-changes'){
    // 原申请和反向申请分别复核当前文件身份。任一次失效都不得触发补写或重领外发。
    assert.equal(stage,'installed')
    const {changes}=await import('./w20-changes.mjs')
    try{return await changes({mode,control,launch,listen,runtime:process.env.BANDI_CODEX_RUNTIME})}
    catch(error){failure(error,mode);throw error}
  }
  if(['w20-block-write','w20-block-test','w20-block-undo'].includes(mode)){
    // 真实提议后的拒绝与反向操作由原宿主处理，无额度借用、模拟回退或独立复核授权。
    assert.equal(stage,'installed')
    const {block}=await import('./w20-block.mjs')
    try{return await block({mode,control,launch,listen,runtime:process.env.BANDI_CODEX_RUNTIME})}
    catch(error){failure(error,mode);throw error}
  }
  const offline=['roots','roots-boundary','qexpand','qlead','brief','lead','plan','rules','exit']
  const local=['w20-deny-write','w20-deny-command','w20-drift','w20-undo','w20-recovery','w20-queue',
    'w20-dependency','w20-preflight-accept','w20-preflight-changed','w20-preflight-stale']
  if(local.includes(mode)){
    if(mode.startsWith('w20-preflight-'))assert.equal(stage,'stage')
    const {localProject}=await import('./w20-delivery-local.mjs')
    try{return await localProject({mode,launch,listen,runtime:process.env.BANDI_CODEX_RUNTIME})}
    catch(error){failure(error,mode);throw error}
  }
  // 安装前只准本地项目。真实验证与送题必须在已核准的安装版本。
  const routed=['org','org-roots','org-expire','memory','paper','paper-full','paper-conflict','paper-native','qread','qone','qtwo']
  const mainChat=['qchat-one','qchat-two']
  assert.ok([...offline,'h10','h100','h1000','asklost','qstop','qrule','qchain','qcut','qhold','qhead','qgate','qgate-file','queue-expire','doc-expire','export-expire','qtransfer','qmemory','qreceive','qproposals','qamend','qamend-next','qwire','qwire-next','qquota',...routed,...mainChat].includes(mode))
  const loopback=routed.includes(mode)&&stage==='stage'
  if(!offline.includes(mode)&&!loopback)assert.equal(stage,'installed')
  const output=join(tmpdir(),'shots')
  mkdirSync(output)
  // 原生客户端环回的请求不得写成外部回答。安装版没有任何合成回执的失败回退。
  const role=({'roots-boundary':'roots',qexpand:'desk',qlead:'desk',rules:'plan','paper-full':'paper','paper-conflict':'paper','paper-native':'desk',qtransfer:'desk',qproposals:'desk',qreceive:'desk',exit:'qsim',qrule:'desk',qchain:'desk',qcut:'desk',qhead:'desk'})[mode]??mode
  const source=loopback?'原生客户端环回合成答复':offline.includes(mode)?'本机业务核对':'真实第三方 Codex'
  if(mainChat.includes(mode)){
    // 前三句占用项目队列。第四句独立从普通主聊天发送并重开复查，不能把队列的“普通问题”当作这条证据。
    assert.equal(stage,'installed')
    const {directChat}=await import('./w20-direct-chat.mjs')
    try{return await directChat({mode,launch,output,stage,runtime:options('desk').runtime})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='org-expire'){
    // 外层任职切换不能继承第一轮的确认。保持原窗口两次四证，不点击确认发送，任一异常也不得补题。
    for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!existsSync(join(tmpdir(),name)))
    const {orgExpire}=await import('./w20-org-expire.mjs')
    try{return await orgExpire({mode,stage,launch,output,runtime:options('desk').runtime})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='export-expire'){
    // 保留同一份临时目标，等待原服务的五分钟期限。仅用取消查本次过期，不点失效的覆盖按钮。
    const {exportExpire}=await import('./w20-export-expire.mjs')
    try{return await exportExpire({mode,stage,launch,output,runtime:options('desk').runtime})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='queue-expire'||mode==='doc-expire'){
    // 只在已安装程序的新普通工作区等原资格自然到期。不得代点旧发送、生成、重验或切换引擎。
    for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!existsSync(join(tmpdir(),name)))
    const run=mode==='queue-expire'?(await import('./w20-queue-expire.mjs')).queueExpire:
      (await import('./w20-doc-expire.mjs')).docExpire
    try{return await run({mode,launch,output,stage,runtime:options('desk').runtime})}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='qmemory'){
    const {run}=await import('./w20-memory-desk.mjs')
    try{return {操作:'脚本代点',来源:source,结果:await run({launch,output,runtime:options('desk').runtime})}}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='qstop'){
    // 普通工作区只验证本批一题，不使用停止专用种子。终态抢先到达时不为捕捉增量重发。
    const {run}=await import('./w20-stop-desk.mjs')
    try{return {操作:'脚本代点',来源:source,结果:await run({launch,output,runtime:options('desk').runtime})}}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='qgate'||mode==='qgate-file'){
    // 缺证保稿分纯文字和引用原件。任何选框失败都直接留证，不可把有资料的题目改成纯文字通过。
    const {run}=await import('./w20-qualification.mjs')
    const {pickDocuments}=await import('./w20-picker.mjs')
    const pick=mode==='qgate-file'?ui=>pickDocuments(ui,'one'):undefined
    try{return {操作:'脚本代点',来源:source,结果:await run({launch,output,runtime:options('desk').runtime,pick})}}
    catch(error){failure(error,mode);throw error}
  }
  if(['qhead','qtransfer','qreceive','paper-native','qproposals','qexpand','qlead','qamend','qamend-next','qwire','qwire-next'].includes(mode)){
    // 首版提议与普通提问必须使用刚创建的同一个库。既有登记即使为空，也不能当新题的启动依据。
    for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!existsSync(join(tmpdir(),name)))
  }
  if(mode==='qquota'){
    const {quota}=await import('./w20-quota-live.mjs')
    try{return {操作:'脚本代点',来源:source,结果:await quota({launch,output,runtime:options('desk').runtime})}}
    catch(error){failure(error,mode);throw error}
  }
  if(['qamend','qamend-next','qwire','qwire-next'].includes(mode)){
    // 补充前后检查两路实传的实际时序和旧核对，未观察到重叠时不能判为运行中已覆盖。
    const {amend}=await import('./w20-amend-live.mjs')
    try{return {操作:'脚本代点',来源:source,结果:await amend({mode,launch,output,runtime:options('desk').runtime})}}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='qhold'){
    // 同库双发的时序只能取实装事件和原窗观察，严禁拿安装前合成回报填充未观察到的重叠区间。
    const {hold}=await import('./w20-dependency-live.mjs')
    try{return {操作:'脚本代点',来源:source,结果:await hold({launch,output,runtime:options('desk').runtime})}}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='org-roots'){
    // 仅本轮新建的工作树可作为本地来源。与四任职组分开领证，首次打开和重开均由原驱动控制。
    const {run}=await import('./w20-org-roots.mjs')
    try{return {操作:'脚本代点',来源:source,结果:await run({launch,output,runtime:options('desk').runtime,stage:loopback})}}
    catch(error){failure(error,mode);throw error}
  }
  if(['qone','qtwo'].includes(mode)){
    // 本人工作区也必须能从零建项。运输由宿主钉住，组合一只有名额数不同，四件工作全部重新核对。
    const {sequence}=await import('./w20-sequence.mjs')
    const scope={launch,output,runtime:options('desk').runtime,stage:loopback,capacity:mode==='qone'?1:2}
    try{return {操作:'脚本代点',来源:source,结果:await sequence(scope)}}
    catch(error){failure(error,mode);throw error}
  }
  if(mode==='qread'){
    const {readQueue}=await import('./w20-delivery-read.mjs')
    try{return {操作:'脚本代点',来源:source,结果:await readQueue({launch,output,runtime:options(mode).runtime,stage:loopback})}}
    catch(error){failure(error,mode);throw error}
  }
  // 仅目录组在内存用同一批通道核对两个观察回执，禁止将通道带给页面、报告或其他验收入口。
  // 扩大目录只验证本机变更和确认。与正常工作区使用相同入口，运行时为空，不能借选框启动引擎。
  const spec=['qexpand','qlead'].includes(mode)?{mode:role,runtime:'{}'}:options(role)
  const ui=await launch(spec),watch=watchMainWindow(ui)
  let closed=false
  try {
    const {page}=ui
    page.setDefaultTimeout(12000)
    ui.click=name=>button(page,name).click()
    ui.chooseParent=({click})=>click()
    // 试验驱动只能点选被主进程锁定的本轮虚构资料，逐次审批和用户主动确认另行记录。
    let result
    if(mode==='roots-boundary'){
      // 仍执行原目录组，附加检查会在本轮资料之外的所有位置拒绝加锁，校准成功后才准手选。
      assert.equal(stage,'installed')
      const {run}=await import('./w20-history-boundary.mjs')
      result=await run({ui,output,channel:spec.channel,control,stage})
    }else if(mode==='roots'){
      const {roots}=await import('./w20-roots.mjs')
      const {beforeHistory}=await import('./w20-history.mjs')
      const afterHistory=await beforeHistory(ui,spec.channel)
      result=await roots({ui,output})
      result.外部历史=await afterHistory()
    }else if(role==='paper'||mode==='paper-native'){
      const {run}=await import('./w20-paper.mjs')
      // 与内建三份样本对照时复用原题面规则，原生选框仅能从隔离目录明确选中同一批三份原件。
      const conflict=mode==='paper-conflict'||mode==='paper-native'
      const pick=mode==='paper-native'?(await import('./w20-picker.mjs')).pickDocuments:undefined
      const cases=await run({ui,output,full:mode!=='paper',conflict,pick})
      const checks=Array(4).fill('verify')
      result={...cases,传输:usage(ui.profile,[...checks,'ask',...checks,'ask','ask'])}
    }else if(mode==='asklost'){
      const {run}=await import('./w20-exit-ask.mjs')
      result=await run({ui,output})
    }else if(mode==='memory'){
      const {run}=await import('./w20-memory.mjs')
      const cases=await run({ui,output})
      result={...cases,实传:usage(ui.profile,[...Array(4).fill('verify'),...Array(4).fill('ask')])}
    }else if(mode==='org'){
      const {run}=await import('./w20-context-org.mjs')
      const cases=await run({ui,output})
      // 任职独立，不能把一个范围的四证复用给另一任职。每次按实际收件记五笔。
      result={...cases,实传:usage(ui.profile,Array(4).fill(['verify','verify','verify','verify','ask']).flat())}
    }else if(['qchain','qcut'].includes(mode)){
      // 只有实际安装工作区有资格运行真实三步。打断和正常交付分别起库，绝不接续上一批未决调用。
      const {run,interrupt}=await import('./w20-dependency-live.mjs')
      result=await (mode==='qcut'?interrupt:run)({ui,output})
    }else if(mode==='qreceive'){
      // 原版签收和新版规则交付分两回合计量，只核验文字原件，不能作为研发变更或测试依据。
      const {run}=await import('./w20-receive-desk.mjs')
      const receipt=await run({ui,output})
      result={...receipt,实传:usage(ui.profile,Array(2).fill(['verify','verify','verify','verify','ask']).flat())}
    }else if(mode==='qproposals'){
      // 三种提议均须从原始任职答复发起，表单的人工补充、确认及执行分账。
      const {run}=await import('./w20-proposals.mjs')
      result=await run({ui,output})
    }else if(mode==='qtransfer'){
      const {run}=await import('./w20-transfer.mjs')
      result=await run({ui,output})
    }else if(mode==='qhead'){
      const {run}=await import('./w20-head-plan.mjs')
      result=await run({ui,output})
    }else if(mode==='qrule'){
      const {deliverRules}=await import('./w20-memory-project.mjs')
      result=await deliverRules({ui,output})
    }else if(mode==='rules'){
      const {run}=await import('./w20-memory-project.mjs')
      result=await run({ui,output})
    }else if(offline.includes(mode)){
      // 本机任职两组使用普通工作区，动态拼接模式名会指向不存在的文件。按已登记目的选择对应驱动。
      const local={qexpand:'expand',qlead:'lead-chain'}
      const {run}=await import('./w20-'+(local[mode]??mode)+'.mjs')
      result=await run({ui,output})
    }else{
      const {contextWindow}=await import('./w20-context-window.mjs')
      const history=await contextWindow({ui,output,count:Number(mode.slice(1))})
      const ledger=usage(ui.profile,['verify','verify','verify','verify','ask'])
      result={对照:history,实传:ledger}
    }
    assert.deepEqual(ui.errors,[])
    // 预检计量只说明本机收件。与实装外发形状相同的字段另行改名，避免后续归档误计。
    if(loopback&&result.实传){result.环回=result.实传;delete result.实传}
    const count=watch.check()
    if(['org','memory','exit','asklost'].includes(mode)){
      // 仅在首窗正常退出后重开同一物理库。重开只查原回执，计量原件须逐字相同。
      const path=join(ui.profile,'meter.jsonl')
      const read=()=>lstatSync(path,{throwIfNoEntry:false})?readFileSync(path):null
      const before=read()
      assert.equal(before===null,mode==='exit')
      watch.end()
      await ui.app.close()
      closed=true
      confirmTrialExit(ui.child)
      const app=await ui.reopen(),child=app.process()
      try{
        const module=({org:'context-org',asklost:'exit-ask'})[mode]??mode
        const {afterReopen}=await import('./w20-'+module+'.mjs')
        result.重开=await afterReopen({ui,app})
        assert.deepEqual(read(),before)
        assert.equal(app.windows().length,1)
      }finally{await app.close();confirmTrialExit(child)}
    }
    return {操作:'脚本代点',来源:source,主窗新增:count,...result}
  }catch(error){
    failure(error,mode)
    throw error
  }finally{
    if(!closed){
      watch.end()
      await ui.app.close()
      confirmTrialExit(ui.child)
    }
  }
}
