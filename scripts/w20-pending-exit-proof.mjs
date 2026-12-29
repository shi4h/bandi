import {isDeepStrictEqual as equal} from 'node:util'

// 同一申请先在取消退出后核对，再由无项目通道的冷启窗口复查，图序不能颠倒。
export const pendingShots=Object.freeze({'w20-pending-exit':'T12-取消退出仍待批-1280 T12-重开原申请失效-1280'})

/** 固定错误只标识用途。错批、缺少失效证据和报告含任意额外信息均不露出原文。 */
function requireProof(ok){
  if(!ok)throw Error('原写入待批退出、重启失效或唯一传输不符')
}

/** 仅认可实装同库两启的原申请对照。外层先核程序、目录与次数，本层核对 data 完整字段后再按 check 计量一次。 */
export function pendingProof(mode,data,check){
  requireProof(mode==='w20-pending-exit'&&typeof check==='function'&&data!==null&&typeof data==='object')
  const {开发用量,进度次数,响应字节,请求字节,耗时毫秒}=data
  requireProof([开发用量,进度次数,响应字节,请求字节].every(n=>Number.isSafeInteger(n)&&n>0))
  // 首帧后每次至少隔 150 毫秒。这里只验唯一完整开发响应，审批没有收到结算，不能按停止或退款核销。
  requireProof(进度次数<=32&&进度次数<=响应字节&&响应字节<=4194304&&请求字节<=65536)
  requireProof(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&耗时毫秒+1>=(进度次数-1)*150)
  const 截图=pendingShots[mode].split(' ').map(name=>name+'.png')
  const 结果={场景:'T12',原申请:1,关闭面板后待批:1,取消退出:1,未保存提示:1,取消后原稿保留:true,明确退出:1,
    同库冷启:1,重开失效:1,自然过期:false,旧入口:'已失效',原印记更换:true,旧决定提交:0,开发结算:'未收到',
    未决尝试:1,保留占用:1,批准:0,拒绝:0,写入:0,命令:0,复核:0,重开新增投递:0}
  // 旧决定从未提交。只有清单、原任务印记与过期原因可作为证据，不能把未提交旧决定误记为实测服务拒绝。
  requireProof(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量,
    进度次数,响应字节,请求字节,耗时毫秒,费用:null,额外窗口:0,结果,截图}))
  check({耗时毫秒,请求字节,响应字节,实报Token:开发用量,费用:null})
}
