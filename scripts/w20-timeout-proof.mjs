import {isDeepStrictEqual as equal} from 'node:util'

// 同批同窗，前两图核发送前说明和原申请，中间图必须在任何主动重读之前，后两图核失效原因和提议状态。
export const timeoutShots=Object.freeze({'w20-timeout':'T07-发送前时限-1280 T07-原授权有效期-1280 T07-超时后原面板-1280 T07-重读原申请-1280 T07-提议待核实-1280'})

/** 对外只报用途，不将可能含未授权原文的报告或差异带入控制器日志。 */
function requireProof(ok){
  if(!ok)throw Error('普通工作区原提议等待超时或失效对照不符')
}

/** 用同一时基的两笔账本差值交叉核对控制器单调时钟。原申请建立稍早于开始等决定，不得把管道超时当作申请到期。 */
export function timeoutFacts(data){
  requireProof(data&&typeof data==='object')
  const {跟踪毫秒,失联毫秒,失效毫秒,原页提示秒,静置面板,重读前申请}=data
  // 单调计时从交出候选前开始，直到原管道末尾。另以数据库原创建、原失联事件和失效记录核对，不放行控制器 105 秒超时。
  requireProof([跟踪毫秒,失联毫秒,失效毫秒].every(Number.isSafeInteger))
  requireProof(跟踪毫秒>=100000&&跟踪毫秒<105000&&失联毫秒>=100000&&失联毫秒<=跟踪毫秒+50)
  requireProof(失效毫秒>=失联毫秒-50&&失效毫秒<600000)
  // 旧界面可能仍显示待授权。保留真实页面的观察值，不将界面问题改报为自动撤下。
  requireProof([0,100].includes(原页提示秒)&&['仍可点允许','待批已锁定','已失效'].includes(静置面板))
  // 实装原事务先冻结再撤权，原账本在任何页面刷新前都应已经失效。
  requireProof(重读前申请==='已失效'&&Math.abs(失效毫秒-失联毫秒)<=50)
  const expected={场景:'T07',原申请:1,发送前提示秒:100,原页提示秒,原申请有效毫秒:600000,跟踪毫秒,失联毫秒,失效毫秒,
    静置面板,重读前申请,失效原因:'步骤或授权已变化',自然到期:false,重开:0,提议待核实:true,开发结算:'未收到',
    旧入口:'已失效',旧拒绝意图:'REVISION_CONFLICT',外发意图:'INVALID_REQUEST',直接执行意图:'INVALID_REQUEST',
    未决尝试:1,保留占用:1,批准:0,拒绝:0,领取:0,回执:0,写入:0,命令:0,复核:0,补发:0}
  requireProof(equal(expected,data))
  return expected
}

/** 严格核对实装同窗单题报告，所有状态和截图确实齐备后才按实际用量入账一次。 */
export function timeoutProof(mode,data,check){
  requireProof(mode==='w20-timeout'&&data&&typeof data==='object'&&typeof check==='function')
  const {进度次数,请求字节,响应字节,开发用量,耗时毫秒}=data
  requireProof([进度次数,请求字节,响应字节,开发用量].every(n=>Number.isSafeInteger(n)&&n>0))
  requireProof(进度次数<=32&&请求字节<=65536&&响应字节<=4194304&&响应字节>=进度次数)
  // 传输耗时不包含已经收到候选后的审批等待。首帧立即可报，后续为原通道 150 毫秒限频。
  requireProof(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&耗时毫秒+1>=(进度次数-1)*150)
  const 截图=timeoutShots[mode].split(' ').map(label=>label+'.png')
  const 结果=timeoutFacts(data.结果)
  requireProof(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量,进度次数,
    请求字节,响应字节,耗时毫秒,费用:null,额外窗口:0,结果,截图}))
  check({耗时毫秒,请求字节,响应字节,实报Token:开发用量,费用:null})
}
