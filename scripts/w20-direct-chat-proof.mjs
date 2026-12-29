import {isDeepStrictEqual as same} from 'node:util'

const one='组合一-主聊一名额',two='组合一-主聊二名额'
export const directChatShots=Object.freeze({
  'qchat-one':[one+'等待-1440',one+'核对-1280',one+'重开-1024',one+'原队列-1024'].join(' '),
  'qchat-two':[two+'等待-1440',two+'核对-1280',two+'重开-1024',two+'原队列-1024'].join(' ')
})

/** 只有两种普通工作区实装场景，拒绝旧队列四句、安装前预检及通过标题猜名额。 */
export function directCapacity(mode){
  if(mode==='qchat-one')return 1
  if(mode==='qchat-two')return 2
  throw Error('DIRECT_CHAT_MODE')
}

/** 核实每份独立草案从受理到终态的原库相对时序。未启动时间不能用按钮点击或首屏出现代填。 */
function phase(row){
  const {受理毫秒,确认毫秒,排队毫秒,预留毫秒,开始毫秒,结束毫秒}=row??{}
  const times=[受理毫秒,确认毫秒,排队毫秒,预留毫秒,开始毫秒,结束毫秒]
  if(!times.every((n,i)=>Number.isSafeInteger(n)&&n>=0&&(!i||n>=times[i-1])))throw Error('DIRECT_CHAT_TIME')
  return {受理毫秒,确认毫秒,排队毫秒,预留毫秒,开始毫秒,结束毫秒}
}

/** 全部任务先确认，单名额逐项结束后再预留。双名额仅 A、B 重叠，个人清单须等两项均结束。 */
export function directPhases(mode,rows){
  const capacity=directCapacity(mode)
  if(!Array.isArray(rows)||rows.length!==3)throw Error('DIRECT_CHAT_TIME')
  const [a,b,p]=Array.from(rows,phase)
  if(a.受理毫秒!==0||b.受理毫秒<a.排队毫秒||p.受理毫秒<b.排队毫秒||
    Math.min(a.预留毫秒,b.预留毫秒)<p.排队毫秒||p.预留毫秒<Math.max(a.结束毫秒,b.结束毫秒))
    throw Error('DIRECT_CHAT_TIME')
  // 第一组同时在运行，不能只证明预留重叠。第三项后续归零后个人问题另走聊天通道。
  if(capacity===1?b.预留毫秒<a.结束毫秒:
    a.预留毫秒>b.预留毫秒||Math.max(a.开始毫秒,b.开始毫秒)>=Math.min(a.结束毫秒,b.结束毫秒))
    throw Error('DIRECT_CHAT_SLOTS')
  return [a,b,p]
}

/** 第四问始终在三项归零后单独验证，不得用双名额下个人清单的资格，也不能接受针对第四项的队列记录。 */
export function directStages(mode){
  const batch=Array(4).fill('verify'),single=[...batch,'ask']
  return directCapacity(mode)===1?[...single,...single,...single,...single]:
    [...batch,...batch,'ask','ask',...single,...single]
}

/** 逐次保留原生回执的长度、耗时和未知计量，不用字符估算。用途由原案决定，不能由报告自行标注。 */
function checked(row,用途){
  const {耗时毫秒,请求字节,响应字节,实报Token}=row??{}
  if(!Number.isSafeInteger(耗时毫秒)||耗时毫秒<0||!Number.isSafeInteger(请求字节)||请求字节<=0||请求字节>65536||
    !Number.isSafeInteger(响应字节)||响应字节<=0||响应字节>4194304||
    !(实报Token===null||Number.isSafeInteger(实报Token)&&实报Token>0))throw Error('DIRECT_CHAT_METER')
  return {用途,耗时毫秒,请求字节,响应字节,实报Token,费用:null}
}

/** 只接受三份队列任务和个人主会话的一份实答。整批复核后再回传独立计量，任何失败均不提前入账。 */
export function directChatProof(mode,data,measured){
  const 名额=directCapacity(mode),result=data?.结果
  if(!Array.isArray(result?.实传)||result.实传.length!==20||typeof measured!=='function')
    throw Error('DIRECT_CHAT_PROOF')
  const 相对时间=directPhases(mode,result.相对时间),stages=directStages(mode)
  const 实传=Array.from(result.实传,(row,i)=>checked(row,stages[i]))
  const {主聊受理提示毫秒,主聊答复显示毫秒}=result
  // 主聊天没有与队列同口径的服务启动时间。两项均为从按钮确认至本页观察的相对时长。
  if(!Number.isSafeInteger(主聊受理提示毫秒)||主聊受理提示毫秒<0||!Number.isSafeInteger(主聊答复显示毫秒)||
    主聊答复显示毫秒<主聊受理提示毫秒)throw Error('DIRECT_CHAT_TIME')
  const 结果={场景:'组合一',名额,入口:'主会话个人问答',任务数:3,普通问题:1,普通问题新增任务:0,独立核验次数:16,本题答复:4,
    任务核验前启动:0,队列尝试:3,个人尝试:1,普通问题队列记录:0,首组等待名额:true,均无前序:true,首组重叠:名额===2,
    三项归零后主聊:true,本题资料:0,本题记忆:0,主聊受理提示毫秒,主聊答复显示毫秒,主聊服务启动毫秒:null,
    含糊追问待指定:true,重开逐字一致:4,未自动补发:true,额外窗口:0,
    顺序:['登录','翻页','个人清单','主会话个人问答'],相对时间,截图:directChatShots[mode].split(' ').map(n=>n+'.png'),实传}
  if(!same(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))throw Error('DIRECT_CHAT_PROOF')
  for(const row of 实传)measured(row)
}
