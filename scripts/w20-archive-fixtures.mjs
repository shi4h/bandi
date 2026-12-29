import {createHash} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {crc32,deflateSync} from 'node:zlib'
import {testArea} from './win-test-area.mjs'
import {archive} from './w20-archive.mjs'
import {undoShots} from './w20-desk-undo-proof.mjs'
import {refusalMode,refusalShots} from './w20-desk-refusal-proof.mjs'
import {orgExpiryShots} from './w20-org-expire-proof.mjs'
import {exportExpiryShots} from './w20-export-expire-proof.mjs'
import {directChatShots} from './w20-direct-chat-proof.mjs'
import {orderShots} from './w20-desk-order-proof.mjs'
import {inboxShots} from './w20-desk-inbox-proof.mjs'
import {deskRootsSample} from './w20-desk-roots-fixture.mjs'
import {deskSplitSample} from './w20-desk-split-fixture.mjs'
import {deskSplitShots} from './w20-desk-split-proof.mjs'

const first='test_001'

/** 按场景生成第八候选四种零传输核验的脱敏测试数据。夹具没有登记和原件，不接触工作区或待办库。 */
export function deskResult(mode){
  // 目录样例含所有公共字段，必须为每个反例复制数组，避免前一项篡改影响后一项。
  if(mode==='desk-roots')return {操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:structuredClone(deskRootsSample)}
  const names={...orderShots,...inboxShots,...deskSplitShots}
  if(typeof mode!=='string'||!Object.hasOwn(names,mode))throw Error('未登记的本地工作区样例')
  const facts=mode==='desk-split'?deskSplitSample():mode==='desk-order'?{并发名额:1,普通问题:2,同会话:true,前题撤回:1,原稿逐字一致:true,
    后题状态:['等待前序','已暂停','等待调度','等待调度'],撤回预览影响:1,原回执:5,确认恢复:1,原配置与正文不变:true,
    重开保留撤回:true,重开未勾选验证:true,任务:0}:
    {独立项目:3,原草案:3,第二项撤任:1,待派发数:[3,2,2],主动下一项:[1,3],原失效项无目标:true,
      原两项印记不变:true,原窗已读复查:3,原窗重复提醒:0,草案未改写:true,派发:0}
  // 这些组都只有产品常规本地业务，不能借其测试计量字段带入实传记录。
  return {操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{原生角色:'desk',有Git:true,双仓绑定:0,...facts,
    原库重开:true,验证:0,尝试:0,预留:0,已用:0,外发:0,截图:names[mode].split(' ').map(name=>name+'.png')}}
}

/** 固定测试块类型和正文，按 PNG 同一 CRC 口径生成自洽的虚构空白图，不读取任何屏幕像素。 */
function chunk(type,data){
  const bytes=Buffer.alloc(data.length+12)
  bytes.writeUInt32BE(data.length)
  bytes.write(type,4)
  data.copy(bytes,8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)),bytes.length-4)
  return bytes
}

/** 按虚构图名组装三种允许尺寸，压缩全零非交错行，测试附尾注入时不接触实际报告。 */
export function image(width){
  const header=Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(900,4)
  header.set([8,2],8)
  const data=deflateSync(Buffer.alloc((width*3+1)*900))
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',data),chunk('IEND',Buffer.alloc(0))])
}

/** 各测试独占一套空归档，仅接受已登记的八代虚构产品，均不能借用真实产品。登记、静态清单和候选摘要都是本例生成，测试读写仅限新建的临时根。 */
export function fixture(t,edition=false){
  if(![false,true,'r3','r4','r5','r6','r7','r8'].includes(edition))throw Error('未登记的测试产品')
  const {root}=testArea(t,'win-report')
  const suffix=typeof edition==='string'?edition.slice(1):edition?'2':''
  const stage=suffix?'p4-w20-r'+suffix:'p4-w20'
  const base=join(root,'docs','evidence',stage),staticDir=join(base,'..',stage+'-msi-checked')
  for(const folder of [base,staticDir])mkdirSync(folder,{recursive:true})
  const installed={产品:'Bandi W20 Candidate'+(suffix?' '+suffix:''),版本:'0.1.0',当前用户:true,产品状态:5,本地功能状态:3,
    组件标记:1,文件数:1,总字节:12,安装位置:'LocalAppDataFolder/BandiW20Candidate'+suffix}
  // 临时清单固定一个虚构成员，绑定到本次唯一字节。静态信息没有真实程序或审批权限。
  const manifest=JSON.stringify({version:'0.1.0',files:[{path:'Bandi.exe',size:12,sha256:'a'.repeat(64)}]})
  const pin={package:'b'.repeat(64),manifest:createHash('sha256').update(manifest).digest('hex')}
  const proof={来源:'当前用户实装',安装:installed,构建:'c'.repeat(64),包:pin.package,清单:pin.manifest,profiles:1,starts:2,原件复核:true}
  const ok={ok:true,version:installed.版本,arch:'x64',scope:'per-user',root:installed.安装位置,files:1,bytes:12,verified:1,
    cabinetBytes:1,cabinetSha256:'d'.repeat(64),msiBytes:100,msiSha256:pin.package,tables:11,actions:16,customActions:0}
  const receipt={校验:ok,构建:{version:'0.1.0',sha256:proof.构建},清单摘要:pin.manifest}
  writeFileSync(join(staticDir,'manifest.json'),manifest)
  writeFileSync(join(staticDir,'静态核验.json'),JSON.stringify(receipt))
  writeFileSync(join(base,'安装核对.json'),JSON.stringify(installed))
  // 结果和运行器回执分别写，允许反例只调换一件。首次写入的虚构测量中每次用量未知。
  const ledger=Array.from('VVVVVVVVQQ',op=>({用途:op==='V'?'verify':'ask',耗时毫秒:10,请求字节:20,响应字节:35,实报Token:null,费用:null}))
  const result={时间:'2026-12-28T23:58:59.999911+00:00',场景:'qread',实际外发模式:true,原件:proof,
    结果:{操作:'脚本代点',来源:'真实第三方 Codex',结果:{项目:2,步骤:2,验证:8,核对:2,一名额阻断:1,同时占用:2,最终占用:0,
      独立回报:2,重开一致:2,额外窗口:0,实传:ledger}}}
  /** 只生成当前反例指定的短名，送存入口仍从相同独占根重读两份文件。 */
  function prepare(id=first,row=result){
    const source=join(root,'release','bandi-w20-'+id)
    mkdirSync(source,{recursive:true})
    writeFileSync(join(source,'candidate.json'),JSON.stringify(row.原件))
    writeFileSync(join(source,'result.json'),JSON.stringify(row))
    return source
  }
  return {run:args=>archive(args,root,pin),pin,result,prepare,receipt,staticDir,base,output:join(base,'实装',first)}
}

const extraImages={...undoShots,...refusalShots,...orgExpiryShots,...exportExpiryShots,...directChatShots}

/** 离线自造交替已知和未知用量的虚构计量。固定用途使组织过期不能冒充有本题，主聊成功不能漏数第四题。 */
function transfers(order){
  return Array.from(order,(op,i)=>({用途:op==='V'?'verify':'ask',耗时毫秒:i+3,请求字节:67+i,响应字节:82+i,
    实报Token:i%2===0?null:i+1,费用:null}))
}

/** 普通双仓的五条互斥终态，写入许可、命令拒绝及独立后续申请分别核算。同一个截图标签不能替换另一项决定。 */
function actionFacts(mode){
  if(Object.hasOwn(undoShots,mode)){
    const allow=Number(mode==='w20-desk-undo')
    return {场景:'T07',分支:allow?'单独撤销':'拒绝撤销',原申请:1,写入:1,写入回执:1,反向申请:1,关联原写入:true,
      静置毫秒:1254,静置面板:'待授权',反向批准:allow,反向拒绝:1-allow,反向领取:allow,反向回执:allow,撤销:allow,
      已写保留:!allow,备注保留:true,原尝试:'已停止',保留占用:0,命令:0,复核:0,补发:0,故障:null}
  }
  // 拒绝原命令后，仅绑定全新编号的一次操作可以增加领取与回执，重提命令成功也不表示已经复核。
  const {label,width,next}=refusalMode(mode),extra=Number(!!next),command=next==='command'
  return {场景:'T07',分支:label,宽度:width,写入:1,原命令拒绝:1,原命令领取:0,原命令回执:0,原拒绝可查:true,
    申请:2+extra,决定记录:3+extra,静置毫秒:1253,新号待批:extra,旧号拒绝冲突:extra,新号批准:extra,
    领取:1+extra,实际回执:1+extra,关联原写入:true,撤销:Number(next==='undo'),命令:Number(command),命令退出码:command?0:null,
    已写保留:next!=='undo',备注保留:true,原尝试:command?'已完成':'已停止',保留占用:0,补样:0,复核:0,补发:0}
}

/** 两档主聊场景各有三次队列尝试及一次独立问答。双名额仅让前两项重叠，不把本机提示时间伪作服务启动。 */
function chatFacts(mode){
  const single=mode==='qchat-one'
  const 相对时间=[
    {受理毫秒:0,确认毫秒:1,排队毫秒:2,预留毫秒:20,开始毫秒:24,结束毫秒:51},
    {受理毫秒:4,确认毫秒:5,排队毫秒:6,预留毫秒:single?52:25,开始毫秒:single?53:26,结束毫秒:single?61:36},
    {受理毫秒:8,确认毫秒:9,排队毫秒:10,预留毫秒:70,开始毫秒:71,结束毫秒:84}]
  return {场景:'组合一',名额:single?1:2,入口:'主会话个人问答',任务数:3,普通问题:1,普通问题新增任务:0,独立核验次数:16,
    本题答复:4,任务核验前启动:0,队列尝试:3,个人尝试:1,普通问题队列记录:0,首组等待名额:true,均无前序:true,
    首组重叠:!single,三项归零后主聊:true,本题资料:0,本题记忆:0,主聊受理提示毫秒:5,主聊答复显示毫秒:201,
    主聊服务启动毫秒:null,含糊追问待指定:true,重开逐字一致:4,未自动补发:true,额外窗口:0,
    顺序:['登录','翻页','个人清单','主会话个人问答'],相对时间,实传:transfers(single?'VVVVAVVVVAVVVVAVVVVA':'VVVVVVVVAAVVVVAVVVVA')}
}

/** 两项资格过期只生成受限的虚构报告。预览自然失效不能对应任何写入或题目，历史用量按原顺序留下。 */
function expiredFacts(mode){
  if(mode==='org-expire')return {项目:1,同一任职:true,同一面板:true,规则:2,先后选段:['甲','乙'],原文一致:true,
    首轮默认未勾选:true,到期前可点:true,初始剩余毫秒:112000,实际等待毫秒:114100,原位到期:true,旧发送可点:false,
    服务端已失效:true,新核对号:true,换规则后仍勾选:false,换规则后发送可点:false,验证:8,发送点击:0,本题:0,本任职记录:0,
    重看计量新增:0,额外窗口:0,实传:transfers('VVVVVVVV')}
  return {路径:'快捷核对',普通答复:1,选材:'本机系统选框',自建原件:2,三件选取:3,任务:1,生成:2,手工修改:1,
    交付版本:3,验收:1,原生保存选址:2,新建取消未写:1,覆盖预览:1,预览有效毫秒:300000,到期前可确认:true,原窗原文档:true,
    自然等待毫秒:302540,墙钟毫秒:302541,原窗经过毫秒:303120,过期后确认可用:false,过期后取消可用:false,重新选择提示:true,
    原号取消核验:1,拒绝原因:'REVISION_CONFLICT',预览后导出新增:0,点击覆盖:0,写入:0,原目标未变:true,
    验收及导出新增计量:0,额外窗口:0,实传:transfers('VVVVAVVVVAA')}
}

/** 仅供独立临时根的归档及目录测试，返回全新的报告结果对象。无来源、版本或登记文件，不能提交为真实报告。 */
export function eighthResult(mode){
  if(typeof mode!=='string'||!Object.hasOwn(extraImages,mode))throw Error('未登记的第八候选样例')
  const header={操作:'脚本代点',来源:'真实第三方 Codex'}
  const 截图=extraImages[mode].split(' ').map(name=>name+'.png')
  if(Object.hasOwn(undoShots,mode)||Object.hasOwn(refusalShots,mode))return {...header,范围:'虚构双仓固定表头',请求:1,
    开发用量:165,进度次数:2,进度字节:130,请求字节:5780,响应字节:3500,耗时毫秒:3150,费用:null,额外窗口:0,结果:actionFacts(mode),截图}
  const facts=Object.hasOwn(directChatShots,mode)?chatFacts(mode):expiredFacts(mode)
  return {...header,结果:{...facts,截图}}
}
