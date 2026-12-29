import {createHash} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {crc32,inflateSync} from 'node:zlib'
import {z} from 'zod'
import {fileDigest,receiptBytes} from './win-msi-files.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {inventory} from './win-accept-index.mjs'

// W20 复用同一套原件、脱敏报告和 PNG 结构核验。只共用结果结构，实装版本、来源及归档位置由各自入口独立锁定。
export {directory,snapshot,parse,screenshot,resultSchema,approved}

const entry=fileURLToPath(import.meta.url),repo=dirname(dirname(entry))
const firstBuild='21b3e05f1282dfc9dc58ca8ff219ca61f52cffe54bd35b465c0de1efec413be9'
const current={构建:'37d3da931e421d93c042637b6ef1a01499f24b7eaecea344122bd7976112b81b',
  包:'7ebc3feacc285891d86b755d48ca4c2efa3dfd7665fc66872fde806ca58ea1f3',
  清单:'0fbc44d5b596805d9a4b2f9e9dfa0377da337ed5e46810683e24f4d0eb53975d'}
const installed={产品:'Bandi W19 Acceptance',版本:'0.1.0',当前用户:true,产品状态:5,本地功能状态:3,
  组件标记:104,文件数:104,总字节:379975118,安装位置:'LocalAppDataFolder/BandiW19Acceptance'}
const widths=[1440,1280,1024],approval=['写入申请','写入回执','命令申请','最终结果'].map(s=>'分别允许-'+s+'-1280.png')
const delivery=['首版退回意见','新版待补测','本版补测回执','独立复核回执','提交待验收','本版已验收'].map(s=>'双仓交付-'+s+'-1280.png')
const workbench=[...widths.flatMap(w=>['项目核对-浅色','项目核对-深色','选区-重载'].map(s=>s+'-'+w+'.png')),
  '选区-核对-1280.png','选区-深色冷灰-1280.png','选区-完成-1280.png','验证-缺证-1280.png']
const restricted='受限-缺证保稿-1280.png'
const basic=widths.flatMap(w=>[...(w===1024?['实窗包-详情抽屉-1024.png']:[]),
  ...['实窗包-中文草稿','实窗包-缺证保稿','无工具-便携包终端','无工具-回到原项目'].map(s=>s+'-'+w+'.png')]).concat(restricted)
const readOnly={'':['只读回报-1280.png']}

// 只有本表能决定用途和文件名。早期探针没有遮盖任务标识，不能借用后两组的截图资格。
const cases=new Map([
  ['a02-first-two',{mode:'probe',live:true,n:2,first:true}],['a02-first-four',{mode:'probe',live:true,n:4,first:true}],
  ['a02-two',{mode:'probe',live:true,n:2,images:readOnly}],['a02-four',{mode:'probe',live:true,n:4,images:readOnly}],
  ['a02-command',{mode:'command',live:false}],['a05-basic',{mode:'basic',live:false,profiles:5,starts:9,images:{basic}}],
  ['a05-checkout',{mode:'checkout',live:false}],
  ['a06-drift',{mode:'drift',live:false,starts:2,images:{'':['配置变化-验证阻断-1280.png','配置变化-同库重开-1280.png']}}],
  ['a06-verify',{mode:'verify',live:true,images:{workbench,evidence:[...approval,...delivery]}}],
  ['a07-compose',{mode:'compose',live:false,n:2}],['a07-return-compose',{mode:'compose',live:false,n:2}],
  ['a07-live-compose',{mode:'compose-live',live:true,n:2}],['a07-ime',{mode:'ime',live:true,n:2}],
  ['a07-native-offline',{mode:'native-offline',live:false,n:2}],['a07-native',{mode:'native',live:true,n:2}],
  // 仅取本场景三张结果，不把核对页或其他额外文件复制进证据目录。
  ['a08-disconnect',{mode:'disconnect',live:true,starts:2,images:{workbench:['断线前-1280.png','断线后-1280.png','同库重开-1280.png']}}],
  ['a08-stop',{mode:'stop',live:true,starts:2,images:{workbench:['项目进度-1280.png','停止提议-1280.png','同库重开-1280.png']}}],
  ['a08-expiry',{mode:'expiry',live:false,starts:2,images:{evidence:['重开前待授权-1280.png','重开后已失效-1280.png']}}],
  ...[0,1,4,1,4,0,4,0,1].map((n,i)=>['a09-0'+(i+1)+'-'+n,{mode:'load',live:n>0,n,images:readOnly}])
])

/** 仅发出固定中文错误，禁止把原始字段、异常路径和临时批次加入命令行回执。 */
function check(ok,message='场景、计数或回执不符') {
  if(!ok)throw Error(message)
}

/** 固定对象做完整比较，拒绝藏在布尔标志或审批动作旁边的新增正文与标识。 */
function exact(value) {
  return z.custom(actual=>isDeepStrictEqual(actual,value))
}
const object=z.strictObject,integer=z.int().nonnegative(),positive=z.int().positive(),cpu=z.number().min(0).max(100)
const yes=exact(true),zero=exact(0),roles=['Browser','GPU','网络服务','Tab','本地服务']
const windowInfo={运行版本:exact({electron:'45.8.2',node:'24.24.0',chrome:'156.0.8078.159',application:'0.1.0'}),
  打包入口和隔离目录已核实:yes,主窗数量:exact(1)}

/** 对应个人、终端和导航的固定三档。列数及耗时可以实测变化，窗口数量、受限入口和各档截图不得串组。 */
function basicSchema() {
  const screen=w=>({宽度:exact(w),高度:exact(900)})
  const process=object({角色:z.enum(roles),类型:z.enum(['Browser','GPU','Utility','Tab']),CPU百分比:cpu,工作集KiB:positive,峰值工作集KiB:positive})
  const personal=object({...windowInfo,启动至草稿可编辑毫秒:positive,双客户端入口:exact('隔离搜索路径均未检测到'),
    组织和终端入口关闭:exact(false),空闲采样:z.array(object({间隔毫秒:positive,进程:z.array(process).min(1)})).length(3),
    // 抽屉只在窄窗出现。恢复原稿和受限占位均应在原会话验证，不能误认为已准入客户端。
    三档:z.tuple(widths.map(w=>object({...screen(w),详情:exact(w===1024?'抽屉关闭并还原焦点':'三栏收放'),
      合成至读回毫秒:integer,末次输入至显示已同步毫秒:positive,键盘往返和会话草稿隔离:yes,
      截图:exact(basic.filter(s=>s.startsWith('实窗包-')&&s.endsWith(w+'.png')))}))),
    原进程退出后同包恢复末档草稿:yes,入口复核:exact({原入口:'均未检测到',短文本占位:'均受限',已保留原稿:true,未试运行:true,截图:[restricted]})})
  // 首档刚启动，没有调整时延。导航重开不允许新窗口或遗留的终端会话。
  const terminal=object({...windowInfo,点击启动至定位并回显毫秒:positive,同一终端连续缩放:yes,退出码:zero,
    三档:z.tuple(widths.map(w=>object({...screen(w),列:positive,行:positive,...(w===1440?{}:{调整至宿主同步毫秒:integer}),
      截图:exact(['无工具-便携包终端-'+w+'.png'])})))})
  const navigation=z.tuple(widths.map(w=>object({...windowInfo,...screen(w),额外窗口:zero,离开时旧终端拒绝:exact(['A 商城','B 订单','主会话']),
    同名文件:exact(['前端甲原文','服务乙原文']),取消退出后保持原会话:yes,文件目录:exact('服务'),终端目录:exact('前端'),退出码:zero,
    截图:exact(['无工具-回到原项目-'+w+'.png']),重开:object({...windowInfo,重开额外窗口:zero,重新打开原项目:yes,未附着旧终端:yes,宿主会话数:zero})})))
  // 工作台入口存在不等于可以外发。基础轮次不允许产生授权或普通问答尝试。
  return object({个人输入:personal,手动终端:terminal,同窗:navigation,截图:exact(basic),新库:exact(5),
    工作台:exact({个人验证:'未启动',项目提议:'无可用通道',缺证保稿:true,普通问答尝试:0,项目调用:0})})
}

/** 由审批阶段推导每次观察应有的动作和计数。命令只能在写入后获批，首版演练与真实交付共用判断。 */
function approved() {
  /** 按写入、测试申请、测试完成三个事实构造同一回合的预期快照，拒绝越过审批生成的回执。 */
  function snapshot(written,testing,done) {
    const count=written+done
    const actions=[{类型:'写入',状态:written?'成功':'待授权',有回执:!!written,退出码:null,原写入回执及后态相符:null}]
    if(testing)actions.push({类型:'测试',状态:done?'成功':'待授权',有回执:!!done,退出码:done?0:null,原写入回执及后态相符:done?true:null})
    // 申请不计作执行，回执必须等于已允许的动作数，审批阶段的下游不得启动。
    return {写入:written,命令启动:done,命令正常退出:done,允许:count,拒绝:0,已领取:count,回执:count,已完成步骤:0,
      下游未启动:1,用户原备注保留:true,后端约定未变:true,动作:actions}
  }
  return {场景:'allow-command',宽度:1280,高度:900,窗口:1,原总览申请失效:true,布局核对:true,截图:approval,开发结算:'done',
    基线:snapshot(0,false,0),写入后:snapshot(1,false,0),命令待批:snapshot(1,true,0),结果:snapshot(1,true,1)}
}

/** 真实双仓二版另需三笔复核用量及四验一答。核对同窗具体回执，不能拿项目调用替代普通问题。 */
function verified() {
  const handoff={宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,写入:1,命令启动:1,命令正常退出:1,
    用户备注保留:true,服务约定未变:true,虚构用例单独新增:true,首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{阶段:'已验收',测试项:2,复核引擎:'Antigravity',复核次数:1,意见核对:['01','02'],先提交后验收:true},
    计量:{尝试:3,额度:3,已用:3,占用:0,模拟事件:0},截图:delivery}
  // 增量可为零，不能虚构流式回报。用量与增量须和当前题的详情逐项相等。
  return object({开发用量:positive,进度次数:positive,响应字节:positive,二版:exact('已验收'),复核用量:z.array(positive).length(3),
    个人增量:integer.max(128),个人验证及实答用量:z.array(positive).length(5),审批:exact(approved()),交付:exact(handoff),
    同窗个人问答:object({width:exact(1280),extraWindows:zero,attempts:exact(1),calls:exact(1),deltas:z.array(integer).length(1),
      unverifiedDraftKept:yes,sourceChecked:yes,cleared:yes,matches:yes,tasksUnchanged:yes,reloads:exact(1),tokens:z.array(positive).length(5)})})
    .refine(row=>row.同窗个人问答.deltas[0]===row.个人增量&&isDeepStrictEqual(row.同窗个人问答.tokens,row.个人验证及实答用量))
}

/** 系统代输须先见隐藏再见原面板，放行前和两次回报时都取样。序号必须有序且最后一笔恰是第二张卡。 */
function panelSchema(){
  return object({输入法:exact('WeType'),初始隐藏:yes,原面板可见:yes,简体中文前台:yes,选词后隐藏:yes,
    可见采样:positive,上屏采样序号:z.tuple([positive,positive]),最大采样间隔毫秒:positive})
    .refine(({上屏采样序号:[first,last],可见采样})=>first>2&&first<last&&last===可见采样)
}

/** 预编辑只留计数，禁止输入原文。旧探针仅有整段时间，正式负载另需六键、同步和落库回查。 */
function inputSchema(mode) {
  const timing={startMs:integer,readMs:integer,savedMs:positive,synthetic:yes}
  if(mode==='probe')return object(timing).refine(row=>row.readMs<row.savedMs)
  if(mode==='load')return object({...timing,firstMs:integer,keysMs:z.array(integer).length(6),retained:yes,focused:yes,unsent:yes,dirty:yes,persisted:yes})
    .refine(row=>row.firstMs===row.keysMs[0]&&row.keysMs.reduce((a,b)=>a+b,0)===row.readMs&&row.readMs<row.savedMs)
  // 真实系统输入含本人及代输两类。Chromium 可信事件不能区分操作者，必须与外部记录的模式对应。
  const human=mode==='ime',assisted=mode==='native'||mode==='native-offline'
  const system=human||assisted
  return object({预编辑开始:exact(1),预编辑更新:positive,预编辑结束:exact(1),独立回报:exact(2),Chromium合成:exact(!system),
    本人输入模式:exact(human),同一原窗:yes,原生焦点:yes,原收件对象:yes,预编辑保持:yes,光标保持:yes,双卡同屏:yes,
    // 系统输入必须是可信选字写入且已落库。浏览器的组合结束标记单独记录，不能代替实际写入。
    已同步:yes,未发送:yes,...(system?{persisted:yes,结束事件可信:z.boolean(),最终输入可信:yes,宽度:positive,高度:positive}:{}),
    ...(assisted?{Windows按键代输:yes,系统候选:panelSchema()}:{})})
}

/** 限定应用和客户端为固定数字字段。基线没有 CPU 差值，纯合成和空载不能登记实传进程。 */
function samplesSchema(source,n) {
  const common={source:exact(source),intervalMs:exact(100),cores:positive}
  if(source!=='live')return object({...common,samples:exact([]),coverage:exact([]),complete:exact(null)})
  const sample=object({index:integer.lt(n),atMs:integer,workingSetKiB:positive,peakKiB:positive,intervalMs:z.number().positive().nullable(),
    cpuMs:z.number().nonnegative().nullable(),cpuPercent:cpu.nullable()})
    .refine(s=>(s.intervalMs===null)===(s.cpuMs===null)&&(s.cpuMs===null)===(s.cpuPercent===null))
  // 至少存在一对共同在途读数。各路区间对齐和跨组统计由 win_accept_report.py 独立复算。
  const coverage=object({index:integer.lt(n),samples:positive,intervals:positive,activeSamples:positive,activeIntervals:positive,
    sharedSamples:positive,sharedIntervals:positive,failures:z.array(integer)})
  return object({...common,samples:z.array(sample).min(n),coverage:z.array(coverage).length(n),complete:yes}).refine(row=>
    row.coverage.every((c,i)=>c.index===i&&row.samples.filter(s=>s.index===i).length===c.samples&&
      c.samples>c.intervals&&c.intervals>=c.activeIntervals&&c.activeIntervals>=c.sharedIntervals))
}

/** 逐路按真实请求完成和收件时点复算交集。毫秒分别取整最多相差一，未实传的时点不得补零。 */
function transmissionSchema(source,n) {
  const live=source==='live',requests=live?n:0
  const lane=object({index:integer,startedMs:integer,requestMs:integer,permittedMs:integer,releasedMs:integer,barrierMs:integer,endedMs:integer,
    ...(live?{sentMs:integer,firstByteMs:integer,receivedMs:integer,tokens:integer,requestBytes:positive,responseBytes:positive}:
      {sentMs:z.null(),firstByteMs:z.null(),receivedMs:z.null(),tokens:z.null(),requestBytes:zero,responseBytes:zero})})
  // 模拟两路共用许可节奏，不能把等待屏障算成实传峰值。
  return object({source:exact(source),count:exact(n),requests:exact(requests),peak:exact(requests),lanes:z.array(lane).length(n),
    inFlightMs:live?positive:zero,overlapMs:live&&n>1?integer:zero}).refine(({lanes,inFlightMs,overlapMs})=>{
    for(const [index,row] of lanes.entries()){
      const {startedMs,requestMs,permittedMs,releasedMs,sentMs,firstByteMs,receivedMs,endedMs}=row
      const times=[startedMs,requestMs,permittedMs,releasedMs,...(live?[sentMs,firstByteMs,receivedMs]:[]),endedMs]
      // 只有整路同一时间轴且原序号唯一，才允许纳入交集。
      if(index!==row.index||times.some((t,i)=>i&&t<times[i-1])||Math.abs(releasedMs-permittedMs-row.barrierMs)>1)return false
    }
    if(!live)return true
    const start=Math.max(...lanes.map(row=>row.sentMs))
    const span=key=>Math.max(0,Math.min(...lanes.map(row=>row[key]))-start)
    return Math.abs(span('receivedMs')-inFlightMs)<=1&&(n===1||Math.abs(span('firstByteMs')-overlapMs)<=1)
  })
}

/** 将同一窗口的排队、在途和完成数与指定档位绑定。计数、额外开窗或模拟事件不符均不得归档。 */
function parallel({n,mode,live}) {
  const source=n?(live?'live':'offline'):'idle'
  const queue=done=>exact({tasks:n,capacity:n,occupied:n-done,matching:true,started:n,done,simulated:0})
  const timing=object({index:integer.lt(n),queueMs:integer,reservedMs:integer,startedMs:integer,answerMs:integer,shownMs:integer,visibleMs:integer})
    .refine(t=>t.queueMs<=t.reservedMs&&t.reservedMs<=t.startedMs&&t.startedMs<=t.answerMs&&t.shownMs-t.answerMs===t.visibleMs)
  // 应用采样中只准五种进程角色，不能存进程号或本机进程名称。
  const process=object({role:z.enum(roles),cpuPercent:cpu,workingSetKiB:positive,peakKiB:positive})
  const samples=z.array(object({atMs:integer,intervalMs:positive,processes:z.array(process).min(3),valid:yes})).min(1)
  const window=object({launchMs:positive,extraWindows:zero,running:queue(0),complete:queue(n),input:inputSchema(mode),samples,
    timing:z.array(timing).length(n).refine(rows=>new Set(rows.map(row=>row.index)).size===n)})
  return object({window,transmission:transmissionSchema(source,n),clients:samplesSchema(source,n),clockBoundMs:positive})
}

/** 故障场景需要保留未核实状态，断线和本人停止分开归档，不可互相替代。 */
function resultSchema(spec) {
  if(spec.n!==undefined)return parallel(spec)
  if(spec.mode==='basic')return basicSchema()
  if(spec.mode==='checkout')return exact({windows:1,widths:[1440,1024,1280],repositories:2,sameName:2,
    staged:1,unstaged:1,untracked:1,movedBlocked:true,terminalBlocked:true,otherReadable:true,originals:true,
    attempts:0,calls:0,approvals:0})
  if(spec.mode==='verify')return verified()
  if(spec.mode==='expiry')return exact({来源:'合成提议',外发:0,过期核对:{writes:1,commands:0,receipts:1,expired:1,
    reopened:true,oldRefExpired:true,oldAnswerRejected:true,unknown:1,call:'started'}})
  if(spec.mode==='command')return exact({来源:'合成提议',外发:0,独立复核:false,首版:approved()})
  // 本机变更探针只收一题，不能产生外发尝试。断线回执的入口摘要与安装清单摘要是两种不同的事实。
  if(spec.mode==='drift')return exact({来源:'本机合成配置与原生收件',验证中换同内容文件:true,本机收件:1,本机回包:0,
    外发:0,原连接已终止:true,已阻断:true,仅保稿:true,同库重开:true,普通尝试:0,项目调用:0})
  const unknown={来源:exact('真实中转'),实收字节:positive,重开待核实:exact(1),占用保留:yes}
  if(spec.mode==='stop')return object(unknown)
  check(spec.mode==='disconnect')
  return object({...unknown,build:exact('9ab9a4a0f61545f1118280d078d623d5e8a750808a82c48e7ea9bb059eb1e7e5'),
    请求:exact(1),HTTP状态:exact(200),请求字节:positive,首块字节:positive,确认断开:yes,完整候选:zero}).refine(r=>r.首块字节<=r.实收字节)
}

/** 只接受约定场景名。临时后缀仅用于读取本轮，不能变成证据文件名或留在回执里。 */
function scenario(slug) {
  check(cases.has(slug),'未知验收场景')
  return cases.get(slug)
}

/** 共用写入前和归档后核对。只有更早两组输入树能用旧构建，安装和开发版绝不可相互替代。 */
export function validateReport(slug,report) {
  const spec=scenario(slug)
  const source=slug.startsWith('a02-')?{来源:'安装输入树',构建:spec.first?firstBuild:current.构建}:
    {来源:'当前用户实装',安装:installed,...current}
  const proof={...source,profiles:spec.profiles??1,starts:spec.starts??1,原件复核:true}
  // 限定控制端原有 UTC 时间格式，排除借任意字符串或附加键夹带题号、目录、配置或自然语言。
  const time=z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{6})?\+00:00$/).refine(s=>Number.isFinite(Date.parse(s)))
  const shape=object({时间:time,场景:exact(spec.mode),实际外发模式:exact(spec.live),原件:exact(proof),结果:resultSchema(spec)})
  check(shape.safeParse(report).success)
  return safeJson(report)
}

/** 为同批目录取物理标识，不允许重定向到其他证据、资料区或系统目录。 */
function directory(path) {
  const info=lstatSync(path,{bigint:true})
  check(info.isDirectory()&&realpathSync.native(path)===path,'证据目录发生变化')
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 先限定文件长度与身份，按完整摘要取内存快照。结果含逐次采样，不能套用静态小回执的 64 KiB 限额。 */
function snapshot(path,limit) {
  const info=lstatSync(path,{bigint:true})
  check(info.isFile()&&info.nlink===1n&&info.size>0n&&info.size<=limit&&realpathSync.native(path)===path,'证据文件异常')
  const {sha256}=fileDigest(path)
  const bytes=readFileSync(path),last=lstatSync(path,{bigint:true})
  // 不将已调换的同名原件交给下一步，也不再从磁盘复制未经校验的字节。
  check(['dev','ino','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].every(key=>info[key]===last[key])&&
    realpathSync.native(path)===path&&createHash('sha256').update(bytes).digest('hex')===sha256,'证据原件变化')
  return bytes
}

/** 证据只含数字、固定文案和未转义的中文键名。对照键总数，拒绝 JSON 解析时被后值盖掉的重复键。 */
function parse(bytes) {
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  check(!raw.includes('\\'),'证据存在非预期转义')
  const row=JSON.parse(raw)
  const keys=text=>text.match(/"[^"]*"\s*:/g)?.length??0
  check(keys(raw)===keys(JSON.stringify(row)),'证据含有重复字段')
  return row
}

/** 离线只查已归档的两份脱敏记录及清单摘要，不查系统登记或重新打开任何安装包。 */
function basis(evidence) {
  const folder=join(evidence,'p4-win-msi-accept-checked'),state=join(evidence,'p4-win-accept-state')
  directory(folder)
  directory(state)
  const report=parse(receiptBytes(join(folder,'静态核验.json'))),ok=report.校验
  const registration=parse(receiptBytes(join(state,'安装核对.json')))
  // 固定已核准原包和实际组件。仅同名、同版本及相同文件数都不能代替清单和整包摘要。
  check(report.构建.sha256===current.构建&&ok.msiSha256===current.包&&report.清单摘要===current.清单&&
    fileDigest(join(folder,'manifest.json')).sha256===current.清单&&ok.ok===true&&ok.arch==='x64'&&ok.scope==='per-user'&&
    ok.files===installed.文件数&&ok.verified===installed.组件标记&&ok.bytes===installed.总字节&&ok.root===installed.安装位置&&
    ok.version===installed.版本,'安装静态证据不符')
  // 手动安装以当前用户的独立产品为准，不能将旧试用原件或待重启状态当作本轮基线。
  check(registration.包===current.包&&registration.清单===current.清单&&registration.安装退出码===0&&
    registration.独立产品编号===true&&registration.当前用户非提权===true&&registration.请求重启===false&&
    registration.原版登记与原件不变===true&&isDeepStrictEqual(registration.实装,installed),'实装证据不符')
}

/** 从已核实的快照读取当前块，先查声明长度和 CRC 再返回数据范围。截断块不允许给下一个块让位。 */
function pngChunk(data,offset) {
  check(offset+12<=data.length,'截图块不完整')
  const start=offset+8,end=start+data.readUInt32BE(offset)
  check(end+4<=data.length&&crc32(data.subarray(offset+4,end))===data.readUInt32BE(end),'截图数据发生变化')
  return {type:data.toString('latin1',offset+4,start),body:data.subarray(start,end),next:end+4}
}

/** 按本批非交错 RGB 行宽核对完整像素流。只查行结构，不还原或输出图片文字。 */
function scanlines(parts,width) {
  const stride=width*3+1,expected=stride*900,packed=Buffer.concat(parts)
  let decoded
  // 单看 IDAT 长度与 CRC 会把任意附带数据当作像素。限制解压上限，拒绝截断、校验错误和过量输出。
  try {decoded=inflateSync(packed,{info:true,maxOutputLength:expected})}
  catch {throw Error('截图压缩流不完整或超长')}
  // 解压器在第一个合法流结尾即可成功，必须另查实际消费量，拒绝同块尾随字节和另一个完整压缩流。
  check(decoded.engine.bytesWritten===packed.length&&decoded.buffer.length===expected,'截图压缩流含附尾或行数不符')
  for(let start=0;start<expected;start+=stride)
    check(decoded.buffer[start]<=4,'截图行滤波标记不符')
}

/** 只认本批固定图头、可选的唯一颜色配置、连续像素块和文件结尾。额外辅助块无法证明来自截图，拒绝归档。 */
function screenshot(file,width) {
  const data=snapshot(file,1500000)
  checkImage(file,width)
  const header=pngChunk(data,8),parts=[]
  // 原先只看宽高，其他颜色格式或交错图会改变每行字节数。对同一快照限定为已实测的八位 RGB、非交错格式。
  check(data.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&header.type==='IHDR'&&header.body.length===13&&
    widths.includes(width)&&header.body.readUInt32BE(0)===width&&header.body.readUInt32BE(4)===900&&
    header.body.toString('hex',8)==='0802000000','截图尺寸或图头不符')
  let profile=false
  for(let offset=header.next;offset<data.length;){
    const {type,body,next}=pngChunk(data,offset)
    if(type==='IEND'){
      check(parts.length&&body.length===0&&next===data.length,'截图内容不完整')
      scanlines(parts,width)
      return data
    }
    if(type==='iCCP'){
      // Chromium 部分截图附带同一份 536 字节 RGB 显示配置。只认已查验过的压缩原件，不能放行任意附带数据。
      const expected='f4decb3af0e2fbac21d7309677985ead8fabc9998bda2f134f1b7f81e04a6d0d'
      check(!parts.length&&!profile&&body.length===295&&createHash('sha256').update(body).digest('hex')===expected,
        '截图颜色配置不符')
      profile=true
    }else{
      // 旧白名单只看辅助块名称，正文可伪装成颜色参数。固定候选仅产生非空 IDAT，空块也不能绕过颜色块顺序。
      check(type==='IDAT'&&body.length>0,'截图含有非预期数据块')
      parts.push(body)
    }
    offset=next
  }
  throw Error('截图缺少结尾')
}

/** 只在交付验证时解析唯一证据子目录。原临时题号不参与输出，任何其他目录都不向下扫描。 */
function sourceFolder(root,group) {
  if(group!=='evidence')return join(root,group)
  const names=readdirSync(root).filter(name=>name.startsWith('evidence-W17-'))
  check(names.length===1&&/^evidence-W17-[0-9a-f]{16}$/.test(names[0]),'交付证据目录不唯一')
  return join(root,names[0])
}

/** 核对完整批次后才允许创建目标。检查已存档时，只接受扁平清单中的 JSON 和截图，不再依赖本机临时目录。 */
function collect(root,slug,archived) {
  const spec=scenario(slug),id=directory(root),files=new Map()
  const bytes=snapshot(join(root,'result.json'),8*1024*1024),report=parse(bytes)
  const text=validateReport(slug,report)
  if(archived)check(bytes.toString('utf8').replaceAll('\r\n','\n')===text,'报告不是标准脱敏格式')
  // 以允许列表反查每个必需文件。来源可有无关运行文件，目标绝不能出现库、报告中间件或额外图片。
  for(const [group,names] of Object.entries(spec.images??{})){
    const folder=archived?root:sourceFolder(root,group),origin=directory(folder)
    for(const name of names){
      check(!files.has(name))
      const width=Number(/-(1440|1280|1024)\.png$/.exec(name)[1])
      files.set(name,screenshot(join(folder,name),width))
    }
    check(directory(folder)===origin,'截图目录发生变化')
  }
  // 以归档目录的实际清单为准，防止二次提交附加资料。结果文件留到最后写，半成品不能通过复查。
  // 已归档文件保留实际字节供索引计算摘要，不能把重新排版的正文误认成当时原件。
  files.set('result.json',archived?bytes:Buffer.from(text))
  if(archived)check(isDeepStrictEqual(readdirSync(root).sort(),[...files.keys()].sort()),'归档含有额外文件')
  check(directory(root)===id,'证据目录发生变化')
  return {files,report}
}

/** 仅在显式归档时创建批次目录，写入时独占，完成后对照内存原件复查。已有批次和失败现场不覆盖、不清理。 */
function publish({base,target,slug,files}) {
  if(!lstatSync(base,{throwIfNoEntry:false}))mkdirSync(base)
  const parent=directory(base),folder=join(base,slug)
  mkdirSync(folder)
  const id=directory(folder)
  for(const [name,bytes] of files){
    // 目标身份必须从开头到最后一件都一致，不能因同名目录重新出现就继续。
    check(directory(base)===parent&&directory(folder)===id&&directory(target.path)===target.id,'归档父目录发生变化')
    writeFileSync(join(folder,name),bytes,{flag:'wx'})
  }
  const saved=collect(folder,slug,true)
  check(directory(folder)===id&&isDeepStrictEqual(saved.files,files),'归档原件不符')
}

/** 新增前检查相同用途的历史测量，防止同一批合成对照或负载改名后占用不可覆盖的正式位置。 */
function distinctMeasurement(base,slug,report) {
  if(!['load','compose'].includes(report.场景)||!lstatSync(base,{throwIfNoEntry:false}))return
  const id=directory(base)
  for(const [name,spec] of cases){
    if(spec.mode!==report.场景||spec.n!==scenario(slug).n||name===slug)continue
    const path=join(base,name)
    if(!lstatSync(path,{throwIfNoEntry:false}))continue
    // 比较完整测量值而非时间、文件名或键排列。只读本档已知结果，不去其他临时批次搜索。
    directory(path)
    const prior=parse(snapshot(join(path,'result.json'),8*1024*1024))
    validateReport(name,prior)
    check(!isDeepStrictEqual(report.结果,prior.结果),'同一测量重复出现')
  }
  check(directory(base)===id,'归档目录发生变化')
}

/** 全套复查须覆盖当版各场景和历史对照。本人组只有完整通过时才可另存，不用系统代输伪造这一份。 */
function completeSet(slugs){
  const existing=new Set(slugs)
  for(const slug of cases.keys())
    if(slug!=='a07-ime')check(existing.has(slug),'缺少本轮指定场景')
}

/** 索引包含固定静态原件与补充记录的摘要。补充记录不并入正式计量，预算仍须从九组时序单独重算。 */
function indexBasis(path){
  const inputs='p4-win-msi-accept-checked',state='p4-win-accept-state'
  const folders=new Map([[inputs,['静态核验','manifest','构建输入']],
    [state,['安装核对','手动入口','中文输入排查','选词后复查','首次轮换异常','三轮负载','性能预算']]])
  const files=new Map()
  for(const [folder,names] of folders){
    const root=join(path,folder),id=directory(root)
    for(const name of names)files.set(folder+'/'+name+'.json',snapshot(join(root,name+'.json'),512*1024))
    check(id===directory(root),'旁证目录发生变化')
  }
  // 构建输入清单不在 MSI 内。按本次封包见证的完整摘要单独认领，不把后续源码改动视为此次输入。
  const source=files.get(inputs+'/构建输入.json')
  check(createHash('sha256').update(source).digest('hex')==='d1ddab7a50caf560c21e7bfd4c75d0e7570c2601cb2081d9e200a21777b42428',
    '构建输入依据不符')
  return files
}

/** 以关窗后的只读计数绑定两份系统输入回执。卡片与数据库均须两次独立结束，不能把离线对照登记成两次外发。 */
function confirmDrafts(rows,files){
  const after=parse(files.get('p4-win-accept-state/选词后复查.json'))
  const answers=['a07-native-offline','a07-native'].map(slug=>{
    const row=rows.find(item=>item.slug===slug)
    const hash=createHash('sha256').update(row.files.get('result.json')).digest('hex')
    return {场景:slug,报告SHA256:hash,真实外发:row.report.结果.transmission.requests,选词后原稿命中:1,
      个人消息:0,个人尝试:0,项目尝试:2,项目计量:2,原项结束对应:2,操作申请:0}
  })
  check(isDeepStrictEqual(answers,after.两组),'关窗后的选词和原项不符')
}

/** 仅显式建索引时独占写一份，复查全套始终只读。原始摘要能区分同尺寸、同结构却被调换的合法图片。 */
function verifyIndex(path,rows,create){
  const state=join(path,'p4-win-accept-state'),id=directory(state)
  const files=indexBasis(path)
  confirmDrafts(rows,files)
  const bytes=inventory(rows,files),file=join(state,'归档索引.json')
  check(directory(state)===id,'旁证目录发生变化')
  if(create)writeFileSync(file,bytes,{flag:'wx'})
  check(snapshot(file,512*1024).equals(bytes)&&directory(state)===id,'实际原件与索引不符')
}

/** 分批复查时仍拒绝重复场景和同一实测重复计入。九组完整时序与资源核算由专门汇总脚本负责。 */
function inspect(base,requested,op) {
  const full=op==='--full'||op==='--index'
  const original=directory(base)
  const slugs=requested.length?requested:readdirSync(base).sort()
  check(slugs.length&&new Set(slugs).size===slugs.length,'缺少记录或指定了重复场景')
  if(full)completeSet(slugs)
  const seen=[],rows=[]
  for(const slug of slugs){
    scenario(slug)
    const {report,files}=collect(join(base,slug),slug,true)
    if(full)rows.push({slug,report,files})
    // 已归档目录可能被离线替换，须重新按测量主体去重，不依据报告时间或键顺序。
    if(report.场景==='load'||report.场景==='compose'){
      check(!seen.some(row=>isDeepStrictEqual(row,report.结果)),'同一测量重复出现')
      seen.push(report.结果)
    }
  }
  check(directory(base)===original,'归档目录发生变化')
  if(full)verifyIndex(dirname(base),rows,op==='--index')
  return slugs.length
}

/** 命令行根固定在当前仓库。测试可注入全新占位根，调用方无法从命令行指定绝对路径或输出位置。 */
export function archive(args,root=repo) {
  const [op,slug,suffix]=args
  // 分批合法不等于全套齐备。完整模式不接受调用方指定子集，避免漏掉某一档仍误报齐备。
  const full=['--full','--index'].includes(op)&&args.length===1
  check(op==='--check'||full||op==='--record'&&args.length===3&&/^[a-z0-9_]{8}$/.test(suffix),'归档参数不符')
  const path=join(root,'docs','evidence'),base=join(path,'p4-win-accept')
  const target={path,id:directory(path)}
  basis(path)
  if(op==='--check'||full)return inspect(base,args.slice(1),op)
  // 目标名和来源后缀必须分别受限。证据输入永远是本批结果文件和固定白名单，绝不复制整个目录。
  scenario(slug)
  const source=join(root,'release','bandi-accept-'+suffix)
  const {files,report}=collect(source,slug,false)
  distinctMeasurement(base,slug,report)
  publish({base,target,slug,files})
  return 1
}

if(process.argv[1]&&resolve(process.argv[1])===entry){
  try {console.log('已核对验收批次',archive(process.argv.slice(2)))}
  catch(error){
    // 文件系统、自定义字段与解析器错误都可能含私人位置或正文，终端仅显示本模块的固定原因。
    const reason=/^[\u4e00-\u9fff]{4,32}$/.test(error.message)?error.message:'证据缺失、目标已存在或文件不符'
    console.error('验收归档未完成，'+reason)
    process.exitCode=1
  }
}
