import {isDeepStrictEqual as equal} from 'node:util'

// 故障和成功均固定四个取证时点。失败只能进入独立旁证，不能凭文件名混入正式通过记录。
const names=Object.freeze({'w20-desk-undo':'单独撤销','w20-desk-decline':'拒绝撤销'})
const views=['原申请','写入成功','预览静置','终态']
export const undoShots=Object.freeze(Object.fromEntries(Object.entries(names).map(([mode,label])=>
  [mode,views.map(view=>label+'-'+view+'-1280').join(' ')])))

/** 只发固定错误。账本与截图含本批内部标识，不能把断言的实际参数转入日志。 */
function requireProof(ok){
  if(!ok)throw Error('DESK_UNDO_PROOF')
}

/** 按分支、静置时长和实际终态构造唯一可接受的统计。拒绝撤销不记物理写入，预览失联不能解释成拒绝。 */
export function undoFacts(mode,data,fault=false){
  requireProof(typeof mode==='string'&&Object.hasOwn(names,mode)&&typeof fault==='boolean')
  const 静置毫秒=data?.静置毫秒
  requireProof(Number.isSafeInteger(静置毫秒)&&静置毫秒>=1200&&静置毫秒<100000)
  // 同一原操作只能产生一份预览。失联时连决定都没有，只有明确另批才允许独立领取和挂接第二份回执。
  const approved=Number(!fault&&mode==='w20-desk-undo')
  const expected={场景:'T07',分支:names[mode],原申请:1,写入:1,写入回执:1,反向申请:1,关联原写入:true,
    静置毫秒,静置面板:fault?'已失效':'待授权',反向批准:approved,反向拒绝:Number(!fault&&!approved),
    反向领取:approved,反向回执:approved,撤销:approved,已写保留:!approved,备注保留:true,
    原尝试:fault?'待核实':'已停止',保留占用:Number(fault),命令:0,复核:0,补发:0,故障:fault?'预览即失联':null}
  requireProof(equal(expected,data))
  return expected
}

/** 正式复算只接受一份完全结算的实装单题。先逐字段拒绝故障、错图、额外调用和虚构用量，再回传实报计量一次。 */
export function undoProof(mode,data,measured){
  requireProof(data&&typeof data==='object'&&typeof measured==='function')
  const 结果=undoFacts(mode,data.结果)
  const {进度次数,进度字节,请求字节,响应字节,开发用量,耗时毫秒}=data
  requireProof([进度次数,进度字节,请求字节,响应字节,开发用量].every(n=>Number.isSafeInteger(n)&&n>0))
  // 进度以累计字节增长，末次可能早于最终响应。原观察最短间隔 150 毫秒，不能虚报多个过密回报。
  requireProof(进度次数<=32&&进度次数<=进度字节&&进度字节<=响应字节&&响应字节<=4194304&&请求字节<=65536)
  requireProof(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&耗时毫秒+1>=(进度次数-1)*150)
  const 截图=undoShots[mode].split(' ').map(name=>name+'.png')
  requireProof(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量,进度次数,
    进度字节,响应字节,请求字节,耗时毫秒,费用:null,额外窗口:0,结果,截图}))
  measured({耗时毫秒,请求字节,响应字节,实报Token:开发用量,费用:null})
}
