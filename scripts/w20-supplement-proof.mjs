import {isDeepStrictEqual as equal} from 'node:util'

const amendments=['qamend','qamend-next','qwire','qwire-next'],rejections=['qdenied','qversion']
export const extraLive=Object.freeze(['qproposals','qstop',...amendments])
export const extraReopen=Object.freeze([...amendments,...rejections,'qscope','qstop'])
const blocked='T08-原窗阻断-1280 T08-阻断后重开-1024'
const changes='依赖-补充前核对-1440 依赖-补充后核对-1280 依赖-补充重开-1024'
export const extraShots=Object.freeze({
  qdenied:blocked,qversion:blocked,qscope:blocked,qamend:changes,'qamend-next':changes,qwire:changes,'qwire-next':changes,
  qlead:'T14-换任保留原交付-1440 T14-撤权局部暂停-1280 T14-新交付独立核对-1280 T14-三人分任-1024 T14-重载首版只读-1024',
  qstop:'T12-普通工作区首答-1440 T12-普通工作区重开-1280',
  qexpand:'T05-原版单目录-1440 T05-新任职待授权-1280 T05-改派与扩目录-1280 T05-重载核对新版-1024',
  qproposals:'T04-专业成员提议-1440 T04-项目负责人提议-1280 T04-总管提议-1024 T04-三份原稿-1440 T04-提议出处-1280'
})

/** 归档拒绝原因只给固定含义，异常中不附带真实原件、回执正文或文件位置。 */
function requireFact(ok){
  if(!ok)throw Error('第二候选补测的原窗、范围、传输或核验结果不一致')
}

/** 反例的窗口只能记录允许的拒绝码。独立宿主负责细分程序摘要不匹配，不把泛化错误反推为版本故障。 */
function rejected(mode,截图){
  const version=mode==='qversion'
  return {操作:'脚本代点',来源:'本机隔离反例',场景:'T08',原窗拒绝码:version?'UNVERIFIED':'CONFIG',
    核验点击:1,原窗阻断:true,同库重开:1,原稿逐字相同:true,受理:0,新增主窗:0,截图,
    边界:version?'客户端版本不匹配':'已知串用配置',独立宿主拒绝码:version?'BINARY_CHANGED':'CONFIG',
    本机收件:0,外部请求:0,原配置未变:true,原程序未变:true,版本对照:version?['0.180.0','0.180.0-alpha.5.1']:[]}
}

/** 提议和追加复用原计量口径。每次按完整键集合与题目次序核验，不从最终题数猜测通过了几次验证。 */
function charges(rows,order,measured){
  requireFact(Array.isArray(rows)&&rows.length===order.length)
  for(const [index,row] of rows.entries()){
    requireFact(equal(Object.keys(row).sort(),['用途','耗时毫秒','请求字节','响应字节','实报Token','费用'].sort()))
    requireFact(row.用途===(order[index]==='V'?'verify':'ask')&&row.费用===null)
    measured(row)
  }
  return rows
}

/** 从当次两份相对时点和末两笔收发交叉还原在途状态。三段时间均相对同一次登记，不能用首块代替末块。 */
function wireProof({双路相对计时:rows},asks){
  requireFact(Array.isArray(rows)&&rows.length===2)
  for(const row of rows){
    requireFact(Array.isArray(row)&&row.length===5&&row.every(Number.isSafeInteger))
    const [before,first,last,input,output]=row
    // 登记可能早于发出或晚于收齐。保留负数，但请求写完、首块、末块三者次序必须严格可解释。
    requireFact(before+first>=0&&last>=first&&input>0&&output>0)
  }
  // 收齐顺序可能与申请次序相反，必须存在同一个一一配对，同时满足字节数和各笔时长。
  requireFact([[0,1],[1,0]].some(order=>order.every((slot,index)=>{
    const [before,,last,input,output]=rows[slot],bill=asks[index]
    return bill.请求字节===input&&bill.响应字节===output&&bill.耗时毫秒+32>=before+last
  })))
  return {HTTP在途:rows.every(([before,,last])=>before>32&&last>32),
    登记时两题均未见首块:rows.every(([before,first])=>before>32&&first>32),双路相对计时:rows}
}

/** 补充只记录在原卡。保留真实未命中时点的结果，中转保守区间不等于 HTTP 实际收发区间。 */
function amend(mode,source,截图,measured){
  const other=!mode.endsWith('-next'),count=other?3:2,wire=mode.startsWith('qwire')
  const {双卡同时执行,登记时两项执行中,中转覆盖余量毫秒}=source
  requireFact(typeof 双卡同时执行==='boolean'&&typeof 登记时两项执行中==='boolean'&&Number.isSafeInteger(中转覆盖余量毫秒))
  const 实传=charges(source.实传,'VVVVVVVVQQ',measured),asks=实传.slice(-2)
  const [short,long]=asks.map(row=>row.耗时毫秒).sort((a,b)=>a-b)
  // 原来仅核对余量正负，伪造超出整个回合的正余量也会通过。最短传输两端各扣 32 毫秒，最长回合至少占长计量减 32。
  requireFact(short>0&&中转覆盖余量毫秒<=Math.floor((2*short-long-32)/2))
  requireFact(中转覆盖余量毫秒<=0||登记时两项执行中)
  const 中转保守覆盖=登记时两项执行中&&中转覆盖余量毫秒>0
  // 原批次缺少写完到收齐的旁路计时，保持未知。新批次即使保守余量为正，也须有真实传输的两个时点。
  const direct=wire?wireProof(source,asks):{HTTP在途:null}
  const observed=双卡同时执行&&登记时两项执行中&&(wire?direct.HTTP在途:中转保守覆盖)
  // 首次本地核对只对可启动的独立任务开放。下游本来就在等前序，不可能凭空有原核对。
  return {场景:other?'独立任务补充':'同任务下游补充',项目:count,任务:count,步骤:count+1,名额:2,依赖:1,启动:2,完成:2,验证:8,
    实传,双卡同时执行,登记时两项执行中,中转保守覆盖,中转覆盖余量毫秒,
    ...direct,结论:observed?'已观测':'未观测',A1:'已完成',B1:'已完成',A2:other?'可核对':'已暂停',
    补充入口:'项目会话',影响步骤:other?1:2,首次核对:Number(other),旧核对被拒:Number(other),补充已记录:true,已纳入:0,
    补充外发:0,原版:1,最终占用:0,重开逐字一致:2,重开新增计量:0,自动补发:0,额外窗口:0,截图}
}

/** 本机停止跟踪不证明远端终止。依据首次收到的增量、终态、原窗决定和计量还原实际观察，不补造第五份用量。 */
export function stopProof(source,measured,shots){
  const {实传,在途可见,点击停止跟踪,增量事件,正文字符,题号命中,本机状态}=source
  const pending=本机状态==='待核实',desk=Array.isArray(shots)
  requireFact(['已完成','失败','待核实'].includes(本机状态)&&[在途可见,点击停止跟踪,题号命中].every(x=>typeof x==='boolean'))
  requireFact([增量事件,正文字符].every(n=>Number.isSafeInteger(n)&&n>=0)&&增量事件<=128&&正文字符<=64000)
  // 只看到末帧不算在途，未决原文必须来自可逐条核对的增量。观察不完整时只能记录未观察到。
  requireFact((!点击停止跟踪||在途可见)&&(!在途可见||增量事件>0&&正文字符>0))
  requireFact((!pending||Boolean(增量事件)===Boolean(正文字符))&&(!题号命中||正文字符>=17))
  requireFact(实传.验证.length===4)
  const {验证,普通题}=实传
  for(const [i,row] of [...验证,...(普通题===null?[]:[普通题])].entries()){
    requireFact(equal(Object.keys(row).sort(),['用途','状态','耗时毫秒','请求字节','响应字节','实报Token','费用'].sort()))
    requireFact(row.用途===(i<4?'verify':'ask')&&row.费用===null)
    // 仅中断中的本题可能没有完整响应。已完成的题目必须有真实收发和成功状态，不能用空账替代。
    if(i<4||本机状态==='已完成'){
      requireFact(row.状态===200)
      measured(row)
    }else{
      requireFact(row.状态===null||Number.isSafeInteger(row.状态)&&row.状态>=100&&row.状态<600)
      requireFact([row.耗时毫秒,row.请求字节,row.响应字节].every(n=>Number.isSafeInteger(n)&&n>=0))
      requireFact(row.实报Token===null||Number.isSafeInteger(row.实报Token)&&row.实报Token>0)
    }
  }
  requireFact(本机状态!=='已完成'||普通题!==null&&正文字符>0)
  // 专用入口有单次投影许可，普通工作区没有。只有真实未决的普通入口才另存一份草稿并查回。
  const extra=desk?{}:{普通题投影字节:实传.普通题投影字节,普通题许可:1}
  if(!desk)requireFact(Number.isSafeInteger(extra.普通题投影字节)&&extra.普通题投影字节>0)
  return {场景:'T12',本地受理:1,本地领取:1,实传:{验证,普通题,...extra},在途可见,点击停止跟踪,增量事件,正文字符,题号命中,
    本机状态,在途停止已观察:在途可见&&点击停止跟踪&&pending,远端停止:null,重开:{原库重开:true,同一受理:true,原文一致:true,
      本机状态,新增领取:0,新增计量:0,验证资格沿用:false,新增窗口:0,宽度:[1440,1280],...desk?{待核实保稿:pending?true:null}:{}},
    ...desk?{截图:shots}:{}}
}

/** 仅在安装原件、候选批次和启动次数已核实后调用。用固定正向事实重建完整预期，未知字段和原文一律拒绝。 */
export function extraProof(mode,data,measured,third=false){
  requireFact(Object.hasOwn(extraShots,mode))
  const 截图=extraShots[mode].split(' ').map(file=>file+'.png')
  if(rejections.includes(mode))return requireFact(equal(data,rejected(mode,截图)))
  if(mode==='qlead'){
    // 同库三人分任没有业务审批，不可用本次零审批说明已有的许可失效，须另查实传的登录任务。
    return requireFact(equal(data,{操作:'脚本代点',来源:'本机业务核对',主窗新增:0,场景:'T14',任务:1,
      原提议:'小林',现任:'小周',原交付:'研发',改派后交付:'小禾',版本:[1,2],换任不改派:true,撤权后:['暂停','等待'],
      确认前交付不变:true,原步骤失效:true,无关步骤保留:true,私聊排除:true,原版可查:true,重载一致:true,
      执行尝试:0,操作审批:0,外发:0,截图}))
  }
  if(mode==='qscope'){
    // 本机合成 P、A 两题，第二次回带前题号。只认精确拒绝码及两次本地收件，不得按外部真实验证记账。
    return requireFact(equal(data,{操作:'脚本代点',来源:'本机隔离反例',场景:'T08',原窗拒绝码:'ANSWER_SCOPE',
      核验点击:1,原窗阻断:true,同库重开:1,原稿逐字相同:true,受理:0,新增主窗:0,截图,边界:'合成跨题回包',
      本机收件:2,本机回包:2,核验次序:['P','A'],后续核验:0,外部请求:0,原配置未变:true,原程序未变:true,重开新增:0}))
  }
  if(mode==='qexpand'){
    // 本地变更没有执行资格，单次确认不能顺带授予新成员使用另一目录的权限。
    return requireFact(equal(data,{操作:'脚本代点',来源:'本机业务核对',主窗新增:0,场景:'T05',原生父目录:1,新增任职:1,
      新任职默认目录:0,原执行目录:1,新执行目录:2,原版:1,新版:2,确认前原版不变:true,旧步骤失效:true,
      原任务不变:true,重载一致:true,执行尝试:0,操作审批:0,外发:0,截图}))
  }
  const meta={操作:'脚本代点',来源:'真实第三方 Codex'}
  if(mode==='qstop'){
    // 第三候选必须在首窗和冷启都查到同一条本机回执。未在运行中停止的批次保留空值，不能借用第二版结果。
    const result=stopProof(data.结果,measured,截图)
    if(third)result.本机回执=result.本机状态==='待核实'?
      {受理:1,本机领取:1,增量:result.增量事件,远端终态:null,费用:null,原生续接:false}:null
    return requireFact(equal(data,{...meta,结果:result}))
  }
  if(amendments.includes(mode))return requireFact(equal(data,{...meta,结果:amend(mode,data.结果,截图,measured)}))
  // 每份答复单独建方案，三角色各有一份原件。题面按角色生成，脚本补全表单，不能记成自主分配任务。
  requireFact(equal(data,{...meta,主窗新增:0,场景:'T04',提议角色:['专业成员','项目负责人','总管'],任职实答:3,原件关联:3,
    独立草案:3,保存后任务:0,确认任务:3,步骤:6,依赖:3,唯一交付:true,原件回查:3,执行尝试:0,模型自动填表:false,
    截图,实传:charges(data.实传,'VVVVQ'.repeat(3),measured)}))
}
