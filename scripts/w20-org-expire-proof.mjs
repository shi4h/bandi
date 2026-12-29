import {isDeepStrictEqual as same} from 'node:util'

const names=['T08-任职首轮勾选-1440','T08-任职原页到期-1280','T08-任职换规则重验-1024']
export const orgExpiryShots=Object.freeze({'org-expire':names.join(' ')})

/** 只还原一笔四证验证的数字字段。环回用量不计入实报，外部响应未给用量或费用时保留未知。 */
function checkedRow(row,local){
  const {耗时毫秒,请求字节,响应字节,实报Token}=row??{}
  if(!Number.isSafeInteger(耗时毫秒)||耗时毫秒<0||
    !Number.isSafeInteger(请求字节)||请求字节<=0||请求字节>65536||
    !Number.isSafeInteger(响应字节)||响应字节<=0||响应字节>4194304||
    !(实报Token===null||!local&&Number.isSafeInteger(实报Token)&&实报Token>0))
    throw Error('ORG_EXPIRE_METER')
  return {用途:'verify',耗时毫秒,请求字节,响应字节,实报Token,费用:null}
}

/** 只按控制器的原阶段审核独立旁证。必须保留旧勾选与按钮的实际观察，失败也按通过组相同的时钟和脱敏限制。 */
export function orgExpiryObservation(mode,data,stage){
  const result=data?.结果,local=stage==='stage',key=local?'环回':'实传'
  if(mode!=='org-expire'||!['stage','installed'].includes(stage)||!Array.isArray(result?.[key])||
    result[key].length!==8)throw Error('ORG_EXPIRE_PROOF')
  const {初始剩余毫秒:remaining,实际等待毫秒:elapsed}=result
  if(!Number.isSafeInteger(remaining)||remaining<=0||remaining>120000||
    !Number.isSafeInteger(elapsed)||elapsed<remaining+1500||elapsed>remaining+30000)
    throw Error('ORG_EXPIRE_DURATION')
  // 到期后的旧按钮、提示以及新核对号旁的勾选分开观察，不能用服务层已经拦截代替原页判断。
  const {原位到期,旧发送可点,换规则后仍勾选,换规则后发送可点}=result
  if(![原位到期,旧发送可点,换规则后仍勾选,换规则后发送可点].every(x=>typeof x==='boolean'))
    throw Error('ORG_EXPIRE_PROOF')
  const 来源=local?'原生客户端环回合成答复':'真实第三方 Codex'
  const 结果={项目:1,同一任职:true,同一面板:true,规则:2,先后选段:['甲','乙'],原文一致:true,首轮默认未勾选:true,
    到期前可点:true,初始剩余毫秒:remaining,实际等待毫秒:elapsed,原位到期,旧发送可点,服务端已失效:true,
    新核对号:true,换规则后仍勾选,换规则后发送可点,验证:8,发送点击:0,本题:0,本任职记录:0,重看计量新增:0,
    额外窗口:0,[key]:Array.from(result[key],row=>checkedRow(row,local)),截图:names.map(n=>n+'.png')}
  // 整份核准后才给出产品层短码。旧版既无提示又沿用勾选时，优先指出后者。
  if(!same(data,{操作:'脚本代点',来源,结果}))throw Error('ORG_EXPIRE_PROOF')
  if(换规则后仍勾选||换规则后发送可点)return 'ORG_EXPIRE_CARRIED'
  if(旧发送可点)return 'ORG_EXPIRE_STALE_ENABLED'
  return 原位到期?'':'ORG_EXPIRE_NO_NOTICE'
}

/** 归档只接纳实装通过组。先核全批，再逐笔转交主计量，环回、真实失败或夹带普通问题一概拒绝。 */
export function orgExpiryProof(mode,data,measured){
  const error=orgExpiryObservation(mode,data,'installed')
  if(error||typeof measured!=='function')throw Error(error||'ORG_EXPIRE_PROOF')
  for(const row of data.结果.实传)measured({...row})
}
