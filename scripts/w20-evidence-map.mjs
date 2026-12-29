import {createHash} from 'node:crypto'
import {existsSync,readdirSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as equal} from 'node:util'
import {archive,groups,historyEvidence,validate} from './w20-archive.mjs'
import {briefDeskProof} from './w20-brief-desk-proof.mjs'
import {crossModes,crossProof} from './w20-cross-context-proof.mjs'
import {directory,parse,snapshot} from './win-accept-archive.mjs'
import {pins,readyPin} from './w20-evidence-map-pin.mjs'

const entry=fileURLToPath(import.meta.url)
const docs=join(dirname(dirname(entry)),'docs')
// 阅读页通过仓内索引定位外部原件，保留原版目录和文件名，便于逐批复核。前缀只用于文档跳转。
export const historyIndex='W20-历史证据索引.md#'
// 分版同时锁定原件、核验命令、同版结论和阅读页，不能从结果里的版本文字推断应使用哪一包。
const editions={
  4:{title:'第四候选',pin:pins[4],chapter:61},
  5:{title:'第五候选',pin:pins[5],chapter:62},
  6:{title:'第六候选',pin:pins[6],chapter:63},
  7:{title:'第七候选',pin:pins[7],chapter:64},
  8:{title:'第八候选',pin:pins[8],chapter:65}
}

// 新增实传中的开发组只有一笔顶层开发用量，其他四组逐题列计。实传组的额外重开只限两组主聊天。
const development=['w20-desk-undo','w20-desk-decline','w20-refusal-keep','w20-refusal-undo','w20-refusal-command']
const direct=['qchat-one','qchat-two']
// 普通工作区的目录、拆单、恢复和下一项均在本机完成。重开一次不产生新的实传用量。
const deskLocal=['desk-order','desk-inbox','desk-roots','desk-split']
const eighth=['w20-review-time',...development,...direct,'org-expire','export-expire',...deskLocal]

// 只做证据定位，不从编号、截图、任务状态或有无 Token 自动推断场景通过。
const cases={
  'T01':'desk-roots','T03、T04、组合二':'desk-split','T01、T13':'roots roots-boundary',
  'T01、T08':'basic checkout desk-check',
  'T02':'org org-roots','T03':'qtransfer','T03、T06、组合一':direct.join(' '),'T04':'qhead qproposals qplan','T04、T05':'plan',
  'T05':'w20-desk-fail qreceive qamend qamend-next qwire qwire-next qexpand w20-receipt w20-replay w20-dependency',
  'T05、T14':'w20-login w20-login-offline',
  'T06':'desk-order queue-blocked qchain qcut qhold qread qquota w20-pair w20-pair-offline w20-queue',
  'T06、组合一':'qone qtwo w20-schedule',
  'T07、T12':'w20-timeout','T07':'w20-block-test w20-block-write w20-block-undo w20-changes w20-deny-write w20-deny-command w20-undo w20-drift '+development.join(' '),
  'T08':'org-expire queue-expire qisolate qscope qdenied qversion drift qgate qgate-file desk-material',
  'T09、T13':'w20-ownership','T09':'w20-changed w20-stale w20-review-drift w20-review-time',
  'T10':'export-expire doc-expire docdesk docdesk-full docdesk-nogit paper-native paper-conflict',
  'T10、T02':'desk-relocate',
  'T11':'qmemory memory qrule rules','T02、T11':['h10','h100','h1000',...crossModes].join(' '),
  'T12':'desk-inbox w20-pending-exit w20-cut-before w20-cut-during w20-cut-after w20-late exit offline disconnect-offline expiry disconnect stop asklost qstop w20-recovery',
  'T14':'qlead qsuccession lead w20-visit','T15':'brief w20-brief-live','T14、T15':'brief-desk',
  '性能':'load','输入':'ime native native-offline'
}

const localGroups=[
  ['本机模拟','w20-schedule w20-queue w20-receipt w20-replay w20-dependency exit brief'],
  ['合成提议','w20-login-offline w20-pair-offline w20-deny-write w20-deny-command w20-undo w20-drift w20-recovery expiry offline disconnect-offline native-offline'],
  ['本机隔离反例','drift qscope qdenied qversion'],
  ['本机功能',deskLocal.join(' ')+' queue-blocked brief-desk roots roots-boundary basic checkout desk-check desk-material desk-relocate plan qexpand lead qlead rules'],
  ['空载','load']
]
const project=new Set('w20-block-write w20-block-test w20-block-undo w20-changes w20-cut-before w20-cut-during w20-cut-after w20-brief-live w20-visit w20-pending-exit w20-timeout'.split(' '))

/** 异常仅给出白名单校验名，不回显原件、原工作区、原文或路径。 */
function requireFact(pass,reason='回执未核实'){
  if(!pass)throw Error(reason)
}

/** 统计能确认的计量字段。无用量的已停或待核实项只登记未知，不能按 0、输入字符数或平均数估计。 */
function count(values){
  requireFact(Array.isArray(values)&&values.every(n=>n===null||Number.isSafeInteger(n)&&n>0))
  const known=values.filter(v=>v!==null)
  const tokens=known.reduce((a,b)=>a+b,0)
  requireFact(Number.isSafeInteger(tokens))
  return {有量:known.length,未知:values.length-known.length,实报:known.length?tokens:null}
}

/** 对第八候选新场景逐份重用主归档回执与图片合同。原件摘要仍由上层与登记比对，不能从自报字段推断同版。 */
function eighthUnits(report){
  const {原件:proof,场景:mode,结果:data}=report
  requireFact(proof?.安装?.产品==='Bandi W20 Candidate 8'&&proof.原件复核===true&&proof.来源==='当前用户实装')
  // 主归档按场景钉住库数、启动次数、外发、计量及费用。原图使用归档白名单，不访问工作区。
  validate(report,proof)
  groups('',report,true)
  // 重开只回查原工作，不代表一次未计量的传输。不得将缺失计量的真实题倒贴成本地业务。
  if(deskLocal.includes(mode)){
    requireFact(report.实际外发模式===false&&proof.profiles===1&&proof.starts===2)
    requireFact(data.操作==='脚本代点'&&data.来源==='本机业务核对'&&data.主窗新增===0)
    // 未发起尝试也须逐项核实额度和预留，否则空用量会掩盖已分配的执行。
    const {外发,尝试,已用,预留}=data.结果
    requireFact([外发,尝试,已用,预留].every(value=>value===0))
    return {方式:'本机功能',Codex:count([]),Antigravity:count([])}
  }
  // 复核时长另列，观察首帧不能当成第四笔调用。主归档核过三项原生计量与交付及开发用量逐项相同。
  if(mode==='w20-review-time'){
    requireFact(report.实际外发模式===true&&proof.profiles===1&&proof.starts===2)
    return {方式:'含真实传输',Codex:count([data.开发计量.实报Token]),Antigravity:count(data.交接.复核用量)}
  }
  const values=development.includes(mode)?[data.开发用量]:data.结果.实传.map(row=>row.实报Token)
  // 两轮任职核验没有本题。导出前已有普通问答及文档实传，不能归入仅验证组。
  const 方式=mode==='org-expire'?'仅实传验证':'含真实传输'
  return {方式,Codex:count(values),Antigravity:count([])}
}

/** 按场景校验主报告后分别汇总两条通道，返回已知和未知用量，不据此推算费用或业务任务数。 */
export function units(report){
  const {场景:mode,结果:data,实际外发模式:live}=report
  if(eighth.includes(mode))return eighthUnits(report)
  requireFact(typeof live==='boolean'&&data&&Object.values(cases).some(s=>s.split(' ').includes(mode)))
  // 选区、草稿及原件可用不能推出引擎可用。只接受没有外部发送、受理或隐含实传明细的本机验证。
  if(mode==='desk-material'||mode==='desk-relocate')requireFact(!live&&data.外发===0&&data.受理===0&&data.任务===0&&
    data.来源==='独立工作区入口'&&data.同一引用原件===true&&!Object.hasOwn(data,'实传'))
  // 同一公共身份切换后必须回查原段，再由移动触发阻断。不能将普通缺引擎保稿计入移位。
  if(mode==='desk-relocate')requireFact(data.原生角色==='desk'&&data.有Git===true&&data.双仓绑定===0&&
    data.同一公共身份===true&&data.项目带入附件===0&&data.原选段回查===2&&data.移动原件===1&&
    data.原位置失效===true&&data.原段与版本保留===true&&data.核对已阻断===true)
  // 本机简报没有外发计量。来源列也须重核本机只读行为，不允许错贴为真人、已派发或外部实答。
  if(mode==='brief-desk')requireFact(!live&&briefDeskProof(mode,data)===true)
  if(!live){
    const group=localGroups.find(([,modes])=>modes.split(' ').includes(mode))
    requireFact(group&&!(mode==='load'&&data.transmission.count!==0),'未登记的本地验证')
    return {方式:group[0],Codex:count([]),Antigravity:count([])}
  }
  const body=data.结果?.实传?data.结果:data
  const lines=body.实传??body.传输??body.逐题传输
  // 无受信任 Git 时的文档仍走普通工作区。四证一答与文档四证两答各算一次，不重复计算二启回查。
  if(mode==='docdesk-nogit')requireFact(Array.isArray(data.结果?.实传)&&lines.length===11)
  // 两项到期均按发生的实际用途计量。文档组包含一题普通问答，不能全部记为验证。
  if(mode==='queue-expire')requireFact(lines?.length===4&&lines.every(r=>r.用途==='verify')&&
    body.本题===0&&body.旧发送可点===false&&body.原位到期===true)
  if(mode==='doc-expire')requireFact(lines?.length===9&&lines.every((r,i)=>r.用途===(i===4?'ask':'verify'))&&
    body.生成===0&&body.过期后旧按钮可用===false&&body.旧提示仍在===false)
  // 三档计量只认当批两个任职的排除结果和真实四证一答，禁止把普通历史组换名后并入。
  if(crossModes.includes(mode))requireFact(crossProof(mode,data,row=>count([row.实报Token]))===true)
  let codex=[],agy=[]
  // 归属组的开发计量和交接摘要来自同一题。只算一次开发，复核两次登录挑战与一次独立判断分别列计量。
  if(['w20-ownership','w20-changed','w20-stale','w20-review-drift'].includes(mode)){
    // 签收前原件漂移仍然产生了真实用量。只能记已核实的原候选，服务未获原复核结论，冷启也不能执行。
    if(mode==='w20-review-drift')requireFact(data.开发计量?.实报Token===data.开发用量&&data.复核费用===null&&
      data.变化?.服务结果==='unknown'&&data.交付?.二版?.复核回执===0&&data.变化?.冷启新增投递===0)
    const delivery=mode==='w20-ownership'?data.交接:data
    if(data.交接)requireFact(data.开发计量.实报Token===delivery.开发用量)
    codex=[delivery.开发用量]
    agy=delivery.复核用量
    requireFact(agy.length===3)
  }else if(project.has(mode))codex=[data.开发用量]
  else if(mode==='w20-late')codex=[data.实报Token]
  // 已确认开始后的断线与停止没有可核算的终态。问答组可能有最后一笔计量，可用时按实测记录。
  else if(['disconnect','stop'].includes(mode))codex=[null]
  else if(['asklost','qstop'].includes(mode)){
    requireFact(lines.验证.length===4)
    codex=[...lines.验证.map(row=>row.实报Token),lines.普通题===null?null:lines.普通题.实报Token]
  }else if(['load','ime','native','w20-pair'].includes(mode)){
    const lanes=mode==='w20-pair'?data.两路:data.transmission.lanes
    codex=lanes.map(row=>row.tokens)
  }else{
    // 普通提问四项验证与原题分列。双任务打断有时先于最终计量，缺少的只标未知。
    requireFact(Array.isArray(lines)&&lines.length>0,'缺少实传计量')
    codex=lines.map(row=>row.实报Token)
    if(['qhold','qcut'].includes(mode)&&lines.length===9)codex.push(null)
    if(mode==='w20-desk-fail')codex.unshift(data.开发用量)
  }
  requireFact(codex.length>0,'未识别的计量组')
  return {方式:agy.length?'双引擎':mode==='qisolate'||mode==='queue-expire'||mode.startsWith('qgate')?'仅实传验证':'含真实传输',
    Codex:count(codex),Antigravity:count(agy)}
}

const operators=['脚本代点','脚本及系统代输','本人输入']
const sources=['真实传输','仅实传验证','实传含局部模拟','本机模拟','合成提议','本机功能','本机隔离反例','空载']

/** 仅在系统输入专组区分操作者，脚本按键产生的可信事件仍是代输。负载的合成输入和是否实传真题分别核对。 */
function operator(mode,data,live){
  if(!['ime','native','native-offline','load'].includes(mode))return '脚本代点'
  const input=data.window.input,{source,count,requests,lanes}=data.transmission
  requireFact(lanes.length===count&&requests===(live?count:0)&&source===(live?'live':count?'offline':'idle'))
  if(mode==='load'){
    requireFact([0,1,4].includes(count)&&live===(count>0)&&input.synthetic===true)
    return '脚本代点'
  }
  // 本人只指输入环节，不能把其他脚本审批或系统代输标成本人操作。
  const human=mode==='ime'
  requireFact(count===2&&live===(mode!=='native-offline')&&input.Chromium合成===false&&
    input.本人输入模式===human&&input.最终输入可信===true&&(human?!Object.hasOwn(input,'Windows按键代输'):input.Windows按键代输===true))
  return human?'本人输入':'脚本及系统代输'
}

/** 从已验证的场景和执行模式生成第五及以后候选的固定来源标签。仅真实传输用量参与原计量，模拟展示延迟或模拟表单另行标出。 */
export function origins(report){
  const {场景:mode,结果:data,实际外发模式:live}=report
  const meters=units(report),操作=operator(mode,data,live)
  // 两个快捷文档组共享截图标签，不能仅凭同套图或用量认领无 Git 条件。
  if(mode==='docdesk-nogit')requireFact(data.结果.首启及重开无Git===true&&data.结果.原生角色==='desktext'&&
    data.结果.双仓机会===0)
  // 非负载模式不允许仅凭正文中存在实传数组，就把一个本机场景归类为真实执行。
  if(mode!=='load')requireFact(live===!localGroups.some(([,modes])=>modes.split(' ').includes(mode)))
  let 来源=meters.方式
  if(live){
    const mixed=['w20-login','w20-stale','load'].includes(mode)
    来源=mixed?'实传含局部模拟':meters.方式==='仅实传验证'?'仅实传验证':'真实传输'
  }else if(['native-offline','disconnect-offline','offline'].includes(mode))来源='本机模拟'
  // 来源只从固定枚举选取，不转录报告里的说明、人员名或入口内容。
  requireFact(sources.includes(来源)&&operators.includes(操作))
  return {...meters,操作,来源}
}

/** 两种口径各自覆盖整批一次，禁止缺项、混入新标签或把同一批的脚本和实传相加。 */
export function distribution(rows){
  requireFact(rows.length>0&&new Set(rows.map(row=>row.id)).size===rows.length)
  /** 在当前口径内逐批计数。零值也要列出，防止没有本人输入记录时误以为已完成。 */
  function group(key,names){
    const result=Object.fromEntries(names.map(name=>[name,0]))
    for(const row of rows){
      requireFact(names.includes(row[key]))
      result[row[key]]++
    }
    return result
  }
  return {操作:group('操作',operators),来源:group('来源',sources)}
}

/** 只读取刚由原归档器核验的所选目录，并对照末尾索引再次绑定该份报告。文件清单不能决定读取路径。 */
function item(id,selection) {
  const {base}=selection
  requireFact(/^[a-z0-9_]{8}$/.test(id))
  const folder=join(base,id),stamp=directory(folder)
  const manifest=snapshot(join(folder,'核验索引.json'),65536)
  const index=parse(manifest),bytes=snapshot(join(folder,'result.json'),8*1024*1024)
  requireFact(directory(folder)===stamp&&manifest.equals(snapshot(join(folder,'核验索引.json'),65536)))
  return indexedRow(id,index,bytes,selection)
}

/** 只在内存把已核实索引与原报告字节投影为一行。版次和摘要来自外部固定登记，不能由索引自身指定。 */
export function indexedRow(id,index,bytes,{edition,pin}){
  const report=parse(bytes)
  const source=index.清单.filter(row=>row.文件==='result.json')
  // 归档后置换相同短号或同名文件，不能使另一批的用量进入本表。
  requireFact(/^[a-z0-9_]{8}$/.test(id)&&source.length===1&&source[0].字节===bytes.length&&source[0].摘要===createHash('sha256').update(bytes).digest('hex'))
  requireFact(index.批次===id&&index.场景===report.场景&&index.实际外发模式===report.实际外发模式)
  requireFact(equal(index.原件,report.原件)&&report.原件.包===pin.package&&report.原件.清单===pin.manifest&&
    report.原件.安装.产品==='Bandi W20 Candidate '+edition)
  const match=Object.entries(cases).filter(([,list])=>list.split(' ').includes(report.场景))
  // 新组的主档图名、顺序与数量都必须相同，禁止以其他批次图片补数。
  if(eighth.includes(report.场景)){
    const names=groups('',report,true).flatMap(group=>group.names)
    requireFact(edition===8&&index.截图数===names.length&&equal(index.清单.map(row=>row.文件),[...names,'result.json']))
  }
  requireFact(edition>=7||![...crossModes,'brief-desk','queue-blocked','queue-expire','doc-expire','w20-review-drift'].includes(report.场景),'候选没有本次实装检查')
  requireFact(match.length===1&&(edition>=6||!['desk-material','desk-relocate','docdesk-nogit'].includes(report.场景)),'场景归属未核实')
  const mode=report.场景==='load'?'load-'+report.结果.transmission.count:report.场景
  return {id,mode,time:report.时间.slice(0,19).replace('T',' '),category:match[0][0],count:index.截图数,
    profiles:report.原件.profiles,starts:report.原件.starts,build:report.原件.构建,...(edition>=5?origins(report):units(report))}
}

/** 只加已知子项。分子是有计量的条数，未知与无此通道的情形清晰分开。 */
export function amount(list){
  let tokens=0,known=0,missing=0
  for(const row of list){
    requireFact(Number.isSafeInteger(row.有量)&&row.有量>=0&&Number.isSafeInteger(row.未知)&&row.未知>=0)
    // 缺量可累计条数，没有可核数字时不得生成总用量。
    requireFact(row.有量?Number.isSafeInteger(row.实报)&&row.实报>0:row.实报===null)
    if(row.有量)tokens+=row.实报
    known+=row.有量
    missing+=row.未知
  }
  requireFact([tokens,known,missing].every(Number.isSafeInteger))
  if(!known)return missing?'未知 '+missing+' 笔':'—'
  return known+' 笔，'+tokens+' Token'+(missing?'，另有 '+missing+' 笔未知':'')
}

/** 第五候选起增加分组解释，旧版按冻结时的原文逐字复核。两种分组都显示零项，防止把未测当作本人已做。 */
function scopeNotes(rows){
  const {操作,来源}=distribution(rows)
  const summary=group=>Object.entries(group).map(([name,n])=>name+' '+n+' 批').join('、')+'。'
  return ['归档完整只说明已收录批次的原件和计量可核对，不证明业务通过或场景齐全。本人验收与未决项请查同版结论。','',
    '按操作统计，'+summary(操作)+'本人输入仅指输入法环节。脚本代点包括自动核查，系统代输单列。','',
    '按传输与模拟来源统计，'+summary(来源)+'两项统计各覆盖同一批次一次，不能相加。','',
    '仅实传验证组没有本题传输。实传含局部模拟组中，登录使用模拟表单，旧版展示只延迟读取响应，有载测量使用合成输入。空载同样使用合成输入，外发为零。','',
    '本机功能中的 `roots` 使用模拟外部历史验证真实目录操作。本机模拟、合成提议和本机隔离反例均不计外部传输。','']
}

/** 仅说明本批实际归档的专项边界。不能用系统按键声称本人输入，也不能把启动进程的隔离状态外推到整台电脑。 */
function sixthNotes(rows){
  const modes=new Set(rows.map(row=>row.mode)),notes=[]
  if(modes.has('desk-material'))notes.push('`desk-material` 在普通工作区无引擎时核对草稿和原选段，外发为零。')
  if(modes.has('desk-relocate'))notes.push('`desk-relocate` 在同一公共 Bot 的项目任职核对个人附件隔离，移位后回查个人草稿的原段位置。未生成文档，未外发。')
  if(modes.has('docdesk-nogit'))notes.push('`docdesk-nogit` 的无 Git 仅指本次进程的 PATH 中没有受信任的 Git 工具。文档实传仍按普通工作区逐笔核算。')
  if(modes.has('native'))notes.push('`native` 使用 Windows 系统按键代输，不能证明本人完成了输入。')
  return notes.length?[notes.join(''),'']:[]
}

/** 只对本轮确有归档的组说明实传用途，避免把复查、审批或进度片段算作新请求。 */
function eighthNotes(rows){
  const modes=new Set(rows.map(row=>row.mode)),notes=[]
  // 单独限定本机范围。没有真实投递的两次启动不能用来证明引擎执行或恢复。
  const local=deskLocal.filter(mode=>modes.has(mode))
  if(local.length)notes.push(local.map(mode=>'`'+mode+'`').join('、')+' 在普通工作区同库重开，仅核对本机业务，外发为零。')
  if(development.some(mode=>modes.has(mode)))notes.push('普通工作区撤销与拒绝组每批只计一笔开发用量。')
  if(modes.has('w20-review-time'))notes.push('复核计时批单列两次空会话核验与一次二版独立复核，不以队列落账间隔替代实际耗时。')
  if(modes.has('org-expire'))notes.push('任职到期组仅做两轮四项验证，未发送本题。')
  if(modes.has('export-expire'))notes.push('导出到期组包含真实提问和文档生成，过期后未写出文件。')
  if(direct.some(mode=>modes.has(mode)))notes.push('主聊天组的第四句通过个人问答发送，与队列普通问题分批统计。')
  return notes.length?[notes.join(''),'']:[]
}

/** 由通过核验的单一构建生成查阅页。交互、真人和未决问题仍由验收人另判，不能自动生成通过结论。 */
export function render(rows,{edition,title,chapter,pin,folder}) {
  requireFact(rows.length&&rows.every(r=>r.build===rows[0].build))
  const total=key=>rows.reduce((n,row)=>n+row[key],0)
  const grouped=edition>=5
  const lines=['# W20 '+title+'实测目录','',
    '[同版结论]('+chapter+'-P4-W20'+title+'同版验收.md) · [操作与补测](52-P4-验收场景与补测清单.md) · [未核实批次](evidence/p4-w20/失败与排查.jsonl)','',
    '安装包 `'+pin.package+'`。业务构建 `'+rows[0].build+'`。只列本轮已核验的实装原件，不含安装前预检、失败批次、客户端独立探针及无调试启动。','',
    '合计 '+rows.length+' 批、'+total('profiles')+' 个新库、'+total('starts')+' 次启动、'+total('count')+' 张脱敏图。时间按 UTC 记至秒。短号打开原报告，图数打开同批核验索引。','',
    ...(grouped?scopeNotes(rows):[]),
    ...(edition>=6?sixthNotes(rows):[]),
    ...(edition>=8?eighthNotes(rows):[]),
    '第三方 Codex 已记录 '+amount(rows.map(r=>r.Codex))+'。Antigravity 已记录 '+amount(rows.map(r=>r.Antigravity))+'。均无账单，费用未知。','',
    '计量含验证、提问、开发及复核，按原始传输分列。一份任务可能对应多笔请求。未知含中断、失联及已获许可但缺计量的尝试，不代表已送达。横线表示该组没有此类计量。归属组的同一笔开发用量只计一次。','',
    '场景名用于定位同版脚本。重新执行含外发的场景会另建工作并可能计费。只读复查可运行 `node scripts/w20-evidence-map.mjs --check'+(grouped?'-r'+edition:'')+'`。','',
    '| 验收 | 场景 | '+(grouped?'操作 | 来源':'方式')+' | 批次 | 时间 | 新库 / 启动 | 图数 | Codex | Antigravity |',
    '| --- | --- | --- | '+(grouped?'--- | ':'')+'--- | --- | --- | ---: | --- | --- |']
  const order=Object.keys(cases)
  const ordered=rows.slice().sort((a,b)=>order.indexOf(a.category)-order.indexOf(b.category)||a.time.localeCompare(b.time)||a.id.localeCompare(b.id))
  // 链接只拼接归档器已限制的短名。任何任务正文、回执号与账号信息都不进入阅读页。
  for(const row of ordered){
    const path='evidence/'+folder+'/实装/'+row.id+'/'
    const labels=[row.category,'`'+row.mode+'`',...(grouped?[row.操作,row.来源]:[row.方式]),'['+row.id+']('+path+'result.json)',row.time,row.profiles+' / '+row.starts,
      '['+row.count+']('+path+'核验索引.json)',amount([row.Codex]),amount([row.Antigravity])]
    lines.push('| '+labels.join(' | ')+' |')
  }
  return Buffer.from(lines.join('\n')+'\n')
}

/** 从固定命令选择独立原件、归档器参数和输出。第四至第七候选已冻结，不因阅读页缺失而恢复创建权。 */
export function selection(args){
  const match=args.length===1&&typeof args[0]==='string'&&/^--(preview|check|save)(?:-r([45678]))?$/.exec(args[0])
  requireFact(match&&(match[2]==='8'||match[1]!=='save'),'请选择一种目录操作')
  const edition=Number(match[2]??4),config=editions[edition],folder='p4-w20-r'+edition
  return {...config,edition,folder,op:match[1],check:'--check-r'+edition,base:join(historyEvidence,folder,'实装'),
    destination:join(docs,'W20-'+config.title+'实测目录.md')}
}

/** 使用原件核验入口先验全包。仅新候选可独占保存，复算逐字比对，缺批与重复批次不可静默覆盖旧页。 */
function main(args) {
  const selected=selection(args)
  const {base,destination,check,op}=selected
  // 核验本版和已冻结的前版，不依赖后面尚未登记的候选，更不能回退借用旧包。
  requireFact(readyPin(selected.edition))
  const stamp=directory(docs),original=directory(base)
  const ids=archive([check])
  // 归档器先验包和逐件原图，随后按同批索引复算报告，避免从文件名或目录存在推断成功。
  const source=render(ids.map(id=>item(id,selected)),selected)
  // 项目里不再分发原图。只转换阅读页的历史证据链接，复算的计量、原件登记和索引数量仍须逐字匹配。
  const page=Buffer.from(source.toString('utf8').replaceAll('](evidence/p4-w20',']('+historyIndex+'evidence/p4-w20')
    .replace('短号打开原报告，图数打开同批核验索引。','短号定位原报告，图数定位同批核验索引。'))
  requireFact(directory(docs)===stamp&&directory(base)===original&&equal(ids,readdirSync(base).sort()),'查阅时原件有变化')
  // 预览只报批次总数，避免在验收未完成时创建易过期的目录。
  if(op==='preview')return ids.length
  if(op==='save'){
    requireFact(!existsSync(destination),'请先核对已有目录')
    writeFileSync(destination,page,{flag:'wx'})
  }
  requireFact(snapshot(destination,1024*1024).equals(page),'归档与阅读页不一致')
  return ids.length
}

if(process.argv[1]&&resolve(process.argv[1])===entry){
  try{console.log('实测目录已核对',main(process.argv.slice(2)))}
  catch{console.error('未能核实所选候选的目录、回执或计量。原件保留，请按批次检查。');process.exitCode=1}
}
