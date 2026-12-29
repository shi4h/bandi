import {isDeepStrictEqual as equal} from 'node:util'

// 两张实装图都来自同一窗口。按固定次序归档，避免用同名项目或另一批的审批替换原件。
export const visitShots=Object.freeze({'w20-visit':'T14-换任待批-1280 T14-重入原申请-1280'})

/** 报告可能含有未授权内容。任何一处不符均只返回固定错误，绝不把原报告或敏感字段写进日志。 */
function required(ok){
  if(!ok)throw Error('实装换任后的原审批或单次提议回执不符')
}

/** 核对实装模式及唯一真实提议。仅在整份 data 与七次核对、独立拒绝和两图都相符后调用一次公共计量 check。 */
export function visitProof(mode,data,check){
  required(mode==='w20-visit'&&typeof check==='function'&&data!==null&&typeof data==='object')
  const {开发用量,进度次数,响应字节,请求字节,耗时毫秒}=data
  required([开发用量,进度次数,响应字节,请求字节].every(n=>Number.isSafeInteger(n)&&n>0))
  // 原通道首帧立即报告，后续每帧至少间隔 150 毫秒。记录取整只放宽一毫秒，禁止把帧数当成调用次数。
  required(进度次数<=32&&进度次数<=响应字节&&响应字节<=4194304&&请求字节<=65536)
  required(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&耗时毫秒+1>=(进度次数-1)*150)
  const 截图=visitShots[mode].split(' ').map(name=>name+'.png')
  const 结果={场景:'T14',原申请:1,核对次数:7,新印记:6,目录返回保持:true,换任交付不变:true,离开拒绝读取:true,
    独立拒绝:1,任务尝试:1,开发结算:'已停止',写入:0,命令:0,复核:0,额外窗口:0}
  // 不用原报告的任意字段补足预期。拒绝与超时、未决、批准、补发属于不同结论。
  required(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量,进度次数,
    响应字节,请求字节,耗时毫秒,费用:null,额外窗口:0,结果,截图}))
  check({耗时毫秒,请求字节,响应字节,实报Token:开发用量,费用:null})
}
