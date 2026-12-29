import {isDeepStrictEqual as equal} from 'node:util'

// 原图顺序与首次存稿、前序等待、后步就绪和同库重开一一对应，禁止由报告提供路径。
export const planShots=Object.freeze({
  qplan:'T04-项目负责人提议-1440 T04-同案等待前序-1440 T04-同案后步可核对-1280 T04-同案重开-1024'
})

/** 失败只报告判定范围。异常记录可能含本不该出现的正文、账号或题号，不能带入日志。 */
function requirePlan(condition){
  if(!condition)throw Error('同案提议、依赖执行或同库重开证据不符')
}

/** 逐笔复原三组四验一答。使用与实传相同的字节上限，不以估算代替实报用量。 */
function measurement(row,index){
  const 用途=index%5===4?'ask':'verify'
  requirePlan(row?.用途===用途&&row.费用===null)
  const {耗时毫秒,请求字节,响应字节,实报Token}=row
  requirePlan(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0)
  // 请求 64 KiB，响应 4 MiB，真实用量缺证时禁止以预检占位数替代。
  requirePlan(Number.isSafeInteger(请求字节)&&请求字节>0&&请求字节<=65536)
  requirePlan(Number.isSafeInteger(响应字节)&&响应字节>0&&响应字节<=4194304)
  requirePlan(Number.isSafeInteger(实报Token)&&实报Token>0)
  return {用途,耗时毫秒,请求字节,响应字节,实报Token,费用:null}
}

/** 只给实装 qplan 核量。安装前合成、别批脚本及人工回执都不能互换，完整比对后再交每笔给外层登记。 */
export function planProof(mode,data,measured){
  requirePlan(mode==='qplan'&&typeof measured==='function'&&Array.isArray(data?.结果?.实传)&&data.结果.实传.length===15)
  const 实传=Array.from(data.结果.实传,measurement)
  const 截图=planShots.qplan.split(' ').map(name=>name+'.png')
  // 原件保留和显式授权分开核对。两次执行只代表文字回报，不能当作模型自动拟表、成果验收或本人操作。
  const 结果={场景:'T04',提议人:'项目负责人',封闭选项:2,任职提议:1,原件关联:1,保存后任务:0,确认后执行:0,
    确认任务:1,唯一交付:true,步骤:2,依赖:1,名额:1,等待依赖:1,前序收件后启动:true,逐步单独核对:2,
    验证:12,调用:2,已收文字:2,重开原件一致:true,重开逐字一致:2,重开新增计量:0,额外窗口:0,实传,截图}
  requirePlan(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))
  for(const row of 实传)measured(row)
}
