import {isDeepStrictEqual as equal} from 'node:util'

// 模式与宽度在外部运行前固定。保留原写入不生成第三份申请，另两组必须独立看到待批、历史和实际回执。
const entries=Object.freeze({
  'w20-refusal-keep':Object.freeze({label:'拒测保留',width:1440,next:''}),
  'w20-refusal-undo':Object.freeze({label:'拒测后撤销',width:1280,next:'undo'}),
  'w20-refusal-command':Object.freeze({label:'拒测后重提',width:1024,next:'command'})
})
export const refusalShots=Object.freeze(Object.fromEntries(Object.entries(entries).map(([mode,{label,width,next}])=>
  [mode,['写入申请','已写回执','拒绝测试',next?'另批静置':'保留差异','终态'].map(step=>label+'-'+step+'-'+width).join(' ')])))

/** 共用白名单，失败只返回固定码，不带正文、密钥、路径或回执标识。 */
function demand(ok){
  if(!ok)throw Error('DESK_REFUSAL_PROOF')
}

/** 先排除旧场景、未知分支和非字符串模式，再返回本次不可修改的窗口设置。 */
export function refusalMode(mode){
  demand(typeof mode==='string'&&Object.hasOwn(entries,mode))
  return entries[mode]
}

/** 按模式核对同一批真实决定、计量与宿主效果。拒绝命令和新许可是两个决定，保留写入不得凭空产生另批。 */
export function refusalFacts(mode,data){
  const {label,width,next}=refusalMode(mode)
  const command=next==='command',undo=next==='undo',more=Number(!!next)
  const 静置毫秒=data?.静置毫秒
  demand(Number.isSafeInteger(静置毫秒)&&静置毫秒>=1200&&静置毫秒<100000)
  // 原写入始终有独立回执。后续批准仅对新号有效；原命令未获批准，不能从终态成功反推其曾执行。
  const facts={场景:'T07',分支:label,宽度:width,写入:1,原命令拒绝:1,原命令领取:0,原命令回执:0,
    原拒绝可查:true,申请:2+more,决定记录:3+more,静置毫秒,新号待批:more,旧号拒绝冲突:more,
    新号批准:more,领取:1+more,实际回执:1+more,关联原写入:true,撤销:Number(undo),命令:Number(command),
    命令退出码:command?0:null,已写保留:!undo,备注保留:true,原尝试:command?'已完成':'已停止',
    保留占用:0,补样:0,复核:0,补发:0}
  demand(equal(facts,data))
  return facts
}

/** 严格复核一笔原生第三方实答、固定次序图片和零额外窗口。任一项不符不向同版汇总提交用量。 */
export function refusalProof(mode,data,measured){
  demand(data&&typeof data==='object'&&typeof measured==='function')
  const 结果=refusalFacts(mode,data.结果)
  const {进度次数,进度字节,请求字节,响应字节,开发用量,耗时毫秒}=data
  demand([进度次数,进度字节,请求字节,响应字节,开发用量].every(n=>Number.isSafeInteger(n)&&n>0))
  // 进度最后一帧可以早于实际完整收件，实报总量和限频时间仍须满足单题原通道。
  demand(进度次数<=32&&进度次数<=进度字节&&进度字节<=响应字节&&响应字节<=4194304&&请求字节<=65536)
  demand(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&耗时毫秒+1>=(进度次数-1)*150)
  const 截图=refusalShots[mode].split(' ').map(label=>label+'.png')
  demand(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量,进度次数,
    进度字节,响应字节,请求字节,耗时毫秒,费用:null,额外窗口:0,结果,截图}))
  measured({耗时毫秒,请求字节,响应字节,实报Token:开发用量,费用:null})
}
