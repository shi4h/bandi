import {isDeepStrictEqual as same} from 'node:util'
import {docsStages} from './w20-docdesk-proof.mjs'

// 截至第二组四证为止，没有第十笔文档请求。不得从完整交付场景截一份计量冒充此次等待。
export const expiryStages=Object.freeze(docsStages.slice(0,9))
export const expiryShots=Object.freeze({'doc-expire':'T10-到期前选区-1440 T10-到期前待确认-1280 T10-自然到期后-1280 T10-到期后保稿-1024'})

/** 仅返回固定拒绝原因，避免比对差异时泄露未经核实的题面或路径。 */
function check(condition){
  if(!condition)throw Error('DOC_EXPIRE_PROOF')
}

/** 验证当时的许可尚有效，按真实剩余期限等足两轮轮询。上限来自文档宿主两分钟资格。 */
export function validTime(remaining,elapsed){
  return Number.isSafeInteger(remaining)&&remaining>0&&remaining<=120000&&
    Number.isSafeInteger(elapsed)&&elapsed>=remaining+2000&&elapsed<=remaining+30000
}

/** 逐笔核对本次四证、一答、文档四证。未知用量和费用按原报告保留，不能把未知补成零。 */
function rows(ledger){
  check(Array.isArray(ledger)&&ledger.length===expiryStages.length)
  return expiryStages.map((用途,i)=>{
    const {请求字节,响应字节,耗时毫秒,实报Token}=ledger[i]??{}
    check(Number.isSafeInteger(请求字节)&&请求字节>0&&请求字节<=65536)
    check(Number.isSafeInteger(响应字节)&&响应字节>0&&响应字节<=4194304)
    // 传输是否完成由原始计量的状态和实收字节核对，不能假定对方总是返回 Token。
    check(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0)
    check(实报Token===null||Number.isSafeInteger(实报Token)&&实报Token>0)
    return {用途,请求字节,响应字节,耗时毫秒,实报Token,费用:null}
  })
}

/** 只校验观察结构。旧按钮和提示是实测布尔量，失败批也须逐项原样核对后才能留件，不能改写为通过。 */
function observed(mode,data){
  check(mode==='doc-expire')
  const {核对时剩余毫秒,自然等待毫秒}=data?.结果??{}
  check(validTime(核对时剩余毫秒,自然等待毫秒))
  const {过期后旧按钮可用,旧提示仍在}=data.结果
  check(typeof 过期后旧按钮可用==='boolean'&&typeof 旧提示仍在==='boolean')
  const 实传=rows(data.结果.实传),截图=expiryShots[mode].split(' ').map(name=>name+'.png')
  // 没有批准的对象是已保存的本地草案。保留答复、三处引用和版本，不应出现任务、成果或扣次记录。
  const 结果={普通答复:1,选材:'本机系统选框',自建原件:2,三件选取:2,核实选段:3,草案版本:1,
    到期前可确认:true,核对时剩余毫秒,自然等待毫秒,原窗原面板:true,资格自然失效:true,过期后旧按钮可用,
    旧提示仍在,草案与来源未变:true,重看仅本地:true,生成点击:0,任务:0,生成:0,文档重验:0,
    核对后新增计量:0,额外窗口:0,截图,实传}
  check(same(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))
  return 结果
}

/** 仅供失败批保留原件，不接收计量汇总回调，避免把旧决定滞留纳入成功统计。 */
export function expiryFailureProof(mode,data){
  const {过期后旧按钮可用,旧提示仍在}=observed(mode,data)
  check(过期后旧按钮可用||旧提示仍在)
}

/** 仅供正式归档。传入场景、原报告及外层单笔校验，完整比对成功后才累计，滞留按钮的失败批不可计入。 */
export function expiryProof(mode,data,measured){
  const {过期后旧按钮可用,旧提示仍在,实传}=observed(mode,data)
  check(!过期后旧按钮可用&&!旧提示仍在&&typeof measured==='function')
  for(const row of 实传)measured(row)
}
