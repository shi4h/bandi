import {isDeepStrictEqual as equal} from 'node:util'

export const successionShots=Object.freeze({
  qsuccession:'T14-首版提议归属-1440 T14-换任撤权后暂停-1280 T14-改派接手范围-1280 T14-重开原案历史-1024'
})

/** 统一以固定错误阻断，不抛出任职对话、私人路径、回执或计量原文。 */
function ensure(ok){
  if(!ok)throw Error('换任与交付改派证据不符')
}

/** 本批只有前任提出方案的一组四验一答。应用级撤权、讨论和任务改派均不应导致计量变化。 */
function transfer(row,i){
  const 用途=i===4?'ask':'verify'
  ensure(row?.用途===用途&&row.费用===null)
  const {耗时毫秒,请求字节,响应字节,实报Token}=row
  ensure(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0)
  // 不以系统响应字节数推算真实用量，真实传输不得突破中转既有的单次界限。
  ensure(Number.isSafeInteger(请求字节)&&请求字节>0&&请求字节<=65536)
  ensure(Number.isSafeInteger(响应字节)&&响应字节>0&&响应字节<=4194304)
  ensure(Number.isSafeInteger(实报Token)&&实报Token>0)
  return {用途,耗时毫秒,请求字节,响应字节,实报Token,费用:null}
}

/** 仅接收实装脚本本轮的完整记录。未产生操作审批，不声称验证旧命令许可或执行者签收，不能混入真人判断。 */
export function successionProof(mode,data,measured){
  ensure(mode==='qsuccession'&&typeof measured==='function'&&Array.isArray(data?.结果?.实传)&&data.结果.实传.length===5)
  const 实传=Array.from(data.结果.实传,transfer)
  const 截图=successionShots.qsuccession.split(' ').map(name=>name+'.png')
  const 结果={场景:'T14',项目:1,任务:1,封闭提议:1,提议人:'小林',现任:'小周',原交付:'资料 Bot',新交付:'小禾',
    换任未改派:true,原任期出处失效:true,旧任职撤销:true,暂停步骤:1,联系对象:2,仅讨论:1,拟原方案变更:1,
    记录补充:1,确认前交付不变:true,独立确认改派:1,私聊排除:true,旧步骤封存:true,重开版本:[1,2],
    操作审批:0,执行调用:0,重开新增计量:0,额外窗口:0,实传,截图}
  ensure(equal(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))
  for(const row of 实传)measured(row)
}
