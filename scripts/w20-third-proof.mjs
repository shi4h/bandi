import {isDeepStrictEqual as equal} from 'node:util'

// 三组都只用本批 shots 目录。图序与界面动作逐一对应，不从报告字符串推导路径。
export const thirdShots=Object.freeze({
  qisolate:'T08-原会话核对-1440 T08-拒绝沿用-1440 T08-切换仍隔离-1280 T08-重开仍隔离-1024',
  'w20-brief-live':'T15-明选两项-1280 T15-单项待授权-1280 T15-返回原申请-1280',
  'w20-desk-fail':'T05-附加条件-1440 T05-命令失败-1280 T05-无关任务完成-1024 T05-确认变更-1280'
})

/** 无效回执统一阻断，不把异常计量、任意字段名或题面带到归档日志。 */
function requireProof(ok){
  if(!ok)throw Error('第三候选的实传、用途或原窗证据不符')
}

/** 只接受结果中的普通记录，拒绝让空值或列表落入下层解构造成原始错误泄露。 */
function record(value){
  requireProof(value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype)
  return value
}

/** 验证正整数和原传输上限。Token 只要求真实正值，不以请求或应答字节数估算。 */
function positive(value,limit=Number.MAX_SAFE_INTEGER){
  requireProof(Number.isSafeInteger(value)&&value>0&&value<=limit)
  return value
}

/** 按单次传输重建计量。沿用中转的 64 KiB 请求、4 MiB 响应边界，费用无独立依据必须未知。 */
function transfer(row){
  const {耗时毫秒,请求字节,响应字节,实报Token}=record(row)
  requireProof(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&row.费用===null)
  return {耗时毫秒,请求字节:positive(请求字节,65536),响应字节:positive(响应字节,4194304),
    实报Token:positive(实报Token),费用:null}
}

/** 依据业务用途复原四次验证和可选的唯一问答，禁止把开发提议、复核或重开增量混进原凭证。 */
function personal(rows,ask){
  const stages=['verify','verify','verify','verify']
  if(ask)stages.push('ask')
  requireProof(Array.isArray(rows)&&rows.length===stages.length)
  // 从预期用途生成新记录，最后比对整份报告，避免复用原行掩盖额外键、空洞或错序。
  return stages.map((用途,index)=>({用途,...transfer(rows[index])}))
}

/** 核实开发提议的单次原始观察，最多 32 帧。每次进度至少收到一个新字节，不等于完成一次投递。 */
function developer(data){
  const 开发用量=positive(data.开发用量),进度次数=positive(data.进度次数,32)
  const 响应字节=positive(data.响应字节,4194304)
  requireProof(进度次数<=响应字节)
  return {开发用量,进度次数,响应字节}
}

/** 普通会话只有四道凭证题。强隔离未获证明时，换引擎和同库重开都只能保稿，不得认作已隔离。 */
function isolation(data,截图){
  const 实传=personal(record(data.结果).实传,false)
  const 结果={场景:'T08',要求系统隔离:true,强隔离已验证:false,普通四证:true,原会话保稿:true,受限草稿重开:true,
    切换引擎仍拒绝:true,实传,受限验证:0,普通题外发:0,受理:0,重开新增计量:0,额外窗口:0,截图}
  requireProof(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))
  return 实传
}

/** 简报只有一次项目提议，甲乙各查一次，丙未选。单独拒绝原申请只表示该提议停止，不能计入写入或复核。 */
function brief(data,截图){
  const dev=developer(data)
  const row=transfer({请求字节:data.请求字节,响应字节:dev.响应字节,实报Token:dev.开发用量,耗时毫秒:data.耗时毫秒,费用:data.费用})
  // project_live 首块即报，后续每次确认后至少间隔 150 毫秒。总耗时取整时允许不足一毫秒的舍入差。
  requireProof(row.耗时毫秒+1>=(dev.进度次数-1)*150)
  const 结果={场景:'T15',明选项目:2,查询次数:[1,1,0],字段:['待决定数','等待方'],甲:'仅可见部分',甲待授权:1,
    甲等待方:'等我',乙待决定:0,丙未选:true,原步骤一致:true,原申请一致:true,待批未执行:true,
    独立拒绝:1,任务尝试:1,开发结算:'已停止',写入:0,命令:0,复核:0,聊天新增:0,记忆新增:0}
  requireProof(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,...dev,
    请求字节:row.请求字节,耗时毫秒:row.耗时毫秒,费用:null,额外窗口:0,结果,截图}))
  return [row]
}

/** 失败开发保留一写一测及原退出码。只对无关任务核四验一答，原控制器未返回的开发耗时和费用不能补造。 */
function failure(data,截图){
  const 实传=personal(data.实传,true)
  const result={...developer(data),操作:'脚本代点',开发:'测试失败',写入:1,命令启动:1,退出码:1,审批:2,已用额度:1,
    依赖复核:'已暂停',复核调用:0,无关任务:'已完成',等待名额:true,最终占用:0,自动补发:0,模拟事件:0,
    新增任职:1,新增目录:0,确认版本:2,旧许可复用:0,新版执行:0,截图,实传}
  requireProof(equal(data,result))
  return 实传
}

/** 只在外层核过 R3、实装与启动次数后核对单批结果 data。按 mode 严格复原全量键值，再逐笔交公共计量函数。 */
export function thirdProof(mode,data,measured){
  requireProof(typeof mode==='string'&&Object.hasOwn(thirdShots,mode)&&typeof measured==='function')
  const 截图=thirdShots[mode].split(' ').map(name=>name+'.png')
  const inspect={qisolate:isolation,'w20-brief-live':brief,'w20-desk-fail':failure}[mode]
  const rows=inspect(record(data),截图)
  // 仅传已按白名单重建的实传记录，不把任意报告字段传给公共核验。
  for(const row of rows)measured(row)
}
