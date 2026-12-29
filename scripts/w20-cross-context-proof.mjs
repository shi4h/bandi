import {isDeepStrictEqual as same} from 'node:util'

export const crossModes=Object.freeze(['h-cross-10','h-cross-100','h-cross-1000'])

/** 只返回统一错误码。不能把调用方传入的未知字段、响应或传输对象拼进错误信息。 */
function ensure(ok){
  if(!ok)throw Error('CROSS_CONTEXT_PROOF')
}

/** 外层模式只映射现有三个历史角色，不给角色增加项目问答、目录材料或其他权限。 */
export function crossTarget(mode){
  ensure(crossModes.includes(mode))
  const count=Number(mode.slice('h-cross-'.length))
  return {count,role:'h'+count}
}

/** 以固定主会话问题的原始清单核验字节和计时，不把历史、项目标记或第二段之外的内容计入投影。 */
function history(count,actual){
  ensure(actual&&typeof actual==='object')
  const {guardMs,firstDeltaMs,answerMs,queueMs,firstReplyMs,acceptedMs,visibleMs,deltas}=actual
  const valid=n=>Number.isSafeInteger(n)&&n>=0
  ensure([guardMs,answerMs,queueMs,firstReplyMs,acceptedMs,visibleMs,deltas].every(valid))
  ensure(guardMs<=answerMs&&queueMs<=firstReplyMs&&acceptedMs<=visibleMs&&deltas<=128)
  // 增量时钟缺失时只能以完整答复作为首响，不能臆造 HTTP 首字节。客户端可见与服务内部时间分属两个起点。
  if(deltas)ensure(valid(firstDeltaMs)&&firstDeltaMs>=guardMs&&firstDeltaMs<=answerMs)
  else ensure(firstDeltaMs===null)
  return {count,guardMs,firstDeltaMs,answerMs,ruleChars:58,questionChars:43,excerptChars:31,packetBytes:437,packetChars:193,
    queueMs,firstReplyMs,acceptedMs,visibleMs,deltas,firstHttpByteMs:null,等待口径:'服务受理至写入宿主',
    首响口径:deltas?'服务受理至首段正文':'服务受理至完整答复',历史:count,四证:true,关键约束:true,选段:2,普通题调用:1,重读:true}
}

/** 每批仅四证和本题一次。用量缺失按未知保留，正文、费用推算及重复投递均不得作为计量记录归档。 */
function transmission(row,index){
  const {耗时毫秒,请求字节,响应字节,实报Token}=row??{}
  ensure(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0)
  ensure(Number.isSafeInteger(请求字节)&&请求字节>0&&请求字节<=65536)
  ensure(Number.isSafeInteger(响应字节)&&响应字节>0&&响应字节<=4194304)
  ensure(实报Token===null||Number.isSafeInteger(实报Token)&&实报Token>0)
  return {用途:index<4?'verify':'ask',耗时毫秒,请求字节,响应字节,实报Token,费用:null}
}

/** 跨项目组必须是独立实装新批次。既有纯历史组、预演或触发记录都不能替代原五份传输、核对和回查。 */
export function crossProof(mode,data,measured){
  const {count}=crossTarget(mode)
  ensure(typeof measured==='function'&&Array.isArray(data?.实传)&&data.实传.length===5)
  const 对照=history(count,data.对照),实传=Array.from(data.实传,transmission)
  // 只核对同名草稿标题，不能将无目录的任职升级为真实附件或项目问答。标记、正文、标识均不收录。
  const 跨项目={同一公共身份:true,无目录项目:2,独立任职草稿:2,同名资料标题:true,任职规则:0,目录授权:0,
    投递前回查:2,本机阶段调用:0,主会话空稿:true,外部标记命中:0,重载后回查:2,重载后计量新增:0}
  ensure(same(data,{操作:'脚本代点',来源:'真实第三方 Codex',主窗新增:0,跨项目,对照,实传}))
  for(const row of 实传)measured(row)
  return true
}
