import {isDeepStrictEqual as same} from 'node:util'
import {docsShots,docsStages} from './w20-docdesk-proof.mjs'
import {historyDigest} from './w20-doc-history-proof.mjs'

// 原快捷流程到第三版逐项决定为止共八图。此后没有确认导出、改写旧稿、重选或重新生成。
const prefix=docsShots.docdesk.split(' ').slice(0,8)
export const exportExpiryShots=Object.freeze({'export-expire':
  [...prefix,'T10-覆盖到期前-1280','T10-覆盖到期后-1280'].join(' ')})
export const exportExpiryStages=Object.freeze([...docsStages])

/** 只报告已经登记的失败类型，拒绝在证据里回显外部题目、标识、路径或运行时。 */
function check(ok){
  if(!ok)throw Error('EXPORT_EXPIRE_PROOF')
}

/** 自预览已可确认后计时，完整等过五分钟及页面刷新余量。墙钟和两处独立单调计时都必须真实经过。 */
export function elapsedProof({自然等待毫秒,墙钟毫秒,原窗经过毫秒}){
  check([自然等待毫秒,墙钟毫秒,原窗经过毫秒].every(n=>Number.isSafeInteger(n)&&n>=302000&&n<=330000))
  check(Math.abs(墙钟毫秒-自然等待毫秒)<=1500&&原窗经过毫秒>=自然等待毫秒-100)
}

/** 先按原用途和顺序验证同批十一条实际计量，金额未知。只对本次虚构问答、文档生成和重做计量。 */
function ledger(rows){
  try{historyDigest(rows)}catch{throw Error('EXPORT_EXPIRE_PROOF')}
  check(rows.every(r=>r.请求字节<=65536&&r.响应字节<=4194304))
  return rows
}

/** 复算单库原窗及同一旧目标的固定事实。两次系统选择仅第一份有效取消落账，过期后不允许发生任何写入。 */
function observed(mode,data){
  check(mode==='export-expire'&&data?.结果)
  const item=data.结果
  elapsedProof(item)
  const {自然等待毫秒,墙钟毫秒,原窗经过毫秒,过期后确认可用,过期后取消可用,重新选择提示}=item
  check([过期后确认可用,过期后取消可用,重新选择提示].every(value=>typeof value==='boolean'))
  // 许可是否真失效由同一预览号的非写入意图核验。只见按钮消失、换窗或旧路径无法访问均不足以通过。
  const 截图=exportExpiryShots[mode].split(' ').map(name=>name+'.png')
  const 结果={路径:'快捷核对',普通答复:1,选材:'本机系统选框',自建原件:2,三件选取:3,任务:1,生成:2,手工修改:1,
    交付版本:3,验收:1,原生保存选址:2,新建取消未写:1,覆盖预览:1,预览有效毫秒:300000,到期前可确认:true,
    原窗原文档:true,自然等待毫秒,墙钟毫秒,原窗经过毫秒,过期后确认可用,过期后取消可用,重新选择提示,
    原号取消核验:1,拒绝原因:'REVISION_CONFLICT',预览后导出新增:0,点击覆盖:0,写入:0,原目标未变:true,
    验收及导出新增计量:0,额外窗口:0,截图:截图,实传:ledger(item.实传)}
  check(same(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))
  return {stale:过期后确认可用||过期后取消可用||!重新选择提示,rows:结果.实传}
}

/** 失败旁证不能作为正式验收。即使出现旧按钮，也必须先核实原件、计量及原服务拒绝。 */
export function exportExpiryFailureProof(mode,data){
  check(observed(mode,data).stale)
  return true
}

/** 仅向主归档交付真实合格记录。不得只用同号拒绝来代替过期界面已撤销旧按钮的事实。 */
export function exportExpiryProof(mode,data,measured){
  const {stale,rows}=observed(mode,data)
  check(!stale&&typeof measured==='function')
  for(const row of rows)measured(row)
  return true
}
