import {isDeepStrictEqual as same} from 'node:util'

const names=['T08-步骤四证就绪-1280','T08-步骤自然到期-1280','T08-步骤重新查看-1024']
export const queueExpiryShots=Object.freeze({'queue-expire':names.join(' ')})

/** 逐笔重建实际四证的固定字段。原先只由外层逐笔核对，尾笔超额会留下部分汇总，故先按中转上限核完整批。 */
function checkedRow(row){
  const {耗时毫秒,请求字节,响应字节,实报Token}=row??{}
  // 与 project_relay 的单笔请求和 codex_trial 的响应流上限一致，未知用量只能保留原来的空值。
  if(!Number.isSafeInteger(请求字节)||请求字节<=0||请求字节>65536||
    !Number.isSafeInteger(响应字节)||响应字节<=0||响应字节>4194304||
    !Number.isSafeInteger(耗时毫秒)||耗时毫秒<0||
    !(实报Token===null||Number.isSafeInteger(实报Token)&&实报Token>0))throw Error('QUEUE_EXPIRE_PROOF')
  return {用途:'verify',耗时毫秒,请求字节,响应字节,实报Token,费用:null}
}

/** 仅接受本批成功的四题记录，保留未知用量，绝不接受旧票仍然可点或仅靠重开失效的证据。 */
export function queueExpiryProof(mode,data,measured){
  const result=data?.结果
  if(mode!=='queue-expire'||!result||!Array.isArray(result.实传)||result.实传.length!==4||typeof measured!=='function')
    throw Error('QUEUE_EXPIRE_PROOF')
  const {初始剩余毫秒:remaining,实际等待毫秒:elapsed}=result
  if(!Number.isSafeInteger(remaining)||remaining<=0||remaining>120000||
    !Number.isSafeInteger(elapsed)||elapsed<remaining+1500||elapsed>remaining+30000)
    throw Error('QUEUE_EXPIRE_DURATION')
  // 不转交原对象核对，先筛选固定计量字段，再整份逐字比对。认证材料、题号、额外回合均不得出现在报告里。
  const 实传=Array.from(result.实传,checkedRow)
  const 结果={原任务:2,验证:4,本题:0,尝试:0,用量新增:0,原位到期:true,旧发送可点:false,服务端已失效:true,
    重看未勾选:true,原文一致:true,初始剩余毫秒:remaining,实际等待毫秒:elapsed,实传,截图:names.map(n=>n+'.png')}
  if(!same(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))throw Error('QUEUE_EXPIRE_PROOF')
  for(const row of 实传)measured(row)
}
