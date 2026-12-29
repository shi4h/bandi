import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

let limits

/** 读取仓内 W19 已确认预算。只导入常量，不读取历史原件、不启动外部客户端、不用旧包结论给当前包签发。 */
function thresholds(count) {
  if(!limits){
    const load=`import json,os,sys
sys.path.insert(0,os.getcwd())
from scripts.win_accept_budget import MEMORY,LOCAL,TASK
print(json.dumps([MEMORY,LOCAL,TASK]))`
    const output=execFileSync('python.exe',['-I','-S','-B','-X','utf8','-c',load],{
      cwd:fileURLToPath(new URL('../',import.meta.url)),timeout:5000,encoding:'utf8',windowsHide:true,
      stdio:['ignore','pipe','ignore'],env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}})
    limits=JSON.parse(output)
  }
  const [memory,local,task]=limits
  return {工作集MiB:memory[count],...local,...(count?task:{})}
}

/** 不把空值当计时原点，也不取倒序时钟的绝对值。原始时刻在测量文件中原样保留以便复核。 */
function duration(start,end) {
  return Number.isFinite(start)&&Number.isFinite(end)&&end>=start?end-start:null
}

/** 队列确认、占位、写入管道、确认启动、收到结束和结算分别记录。客户端回执的语义不能套用旧控制器。 */
function lane(row,card) {
  const timeline=[card.clicked,row.consent,row.reserved,row.submitted,row.started,row.accepted,row.ended,row.settled]
  const ordered=timeline.every((at,i)=>Number.isFinite(at)&&at>=0&&(!i||at>=timeline[i-1]))
  // 实际尝试须逐路各有一次启动、结束和本次决定。任何一个原号漏结都不能靠总数凑齐。
  const complete=ordered&&row.result==='done'&&row.attempt==='done'&&row.item==='done'&&row.meter==='ended'&&
    card.clicks===1&&row.confirmed===1&&row.held===1&&row.starts===1&&row.ends===1&&row.actions===0
  return {原回合完整:complete,点击至确认:duration(card.clicked,row.consent),确认至预留:duration(row.consent,row.reserved),
    点击至预留:duration(card.clicked,row.reserved),预留至投递:duration(row.reserved,row.submitted),
    预留至客户端启动:duration(row.reserved,row.started),投递至首段:duration(row.submitted,row.first),
    投递至结束:duration(row.submitted,row.ended),结束至结算:duration(row.ended,row.settled),
    结算至原卡呈现:duration(row.settled,card.rendered),结算至视区可见:duration(row.settled,card.visible),
    点击至视区可见:duration(card.clicked,card.visible),曾见异常状态:card.problem!==null,Token:row.tokens}
}

/** 同一档取最大值。若至少一条缺证，整项保留未知，不能对其余更快的样本单独判定。 */
function peak(values) {
  return values.length&&values.every(n=>Number.isFinite(n)&&n>=0)?Math.max(...values):null
}

/** W19 的 24 项阈值只作本机对照，标出改口径、未覆盖与本次超线；单次测量从不生成全版验收结论。 */
export function compareMetrics({draftMs,totals,rows,cards,input,resources,period,drift}) {
  const lanes=rows.map((row,i)=>lane(row,cards[i]))
  const count=lanes.length,caps=thresholds(count)
  const queue=totals.items===count&&totals.attempts===count&&totals.calls===count&&totals.logs===count&&
    !totals.occupied&&!totals.simulated&&lanes.every(row=>row.原回合完整)
  // 只有原主会话保存过这一份稿，且未产生个人问答时，才把同步提示和焦点作为有效输入观察。
  const draft=totals.draft===1&&!totals.personal&&!totals.history&&!totals.personalUsage
  // 端点按本轮两种时钟的实际最大差及毫秒精度留出界限，绝不由固定误差阈值替本人新增预算。
  const offset=Math.ceil(drift)+1
  const overlap=!!(input&&period&&period[0]+offset<=input.首击时点&&input.同步时点<=period[1]-offset)
  const valid=!!(draft&&overlap&&input?.原文保留&&input.焦点保留&&input.先见未保存&&input.逐字毫秒.length===6)
  const total=resources.统计.合计
  const measures={工作集MiB:total?.工作集MiB.最大,CPU百分比:total?.CPU百分比.最大,启动至草稿可见毫秒:draftMs,
    逐字毫秒:peak(input?.逐字毫秒??[]),六字读回毫秒:input?.六字读回毫秒,首击至同步毫秒:input?.首击至同步毫秒,
    排队至预留毫秒:peak(lanes.map(row=>row.确认至预留)),预留至启动毫秒:peak(lanes.map(row=>row.预留至客户端启动)),
    提议到卡片显示毫秒:peak(lanes.map(row=>row.结算至视区可见))}
  // 旧预算衡量控制器提议交接。这里只提供新产品的接近量，绝不能把不可测的旧环节标为通过。
  const changed={排队至预留毫秒:'本机确认执行落账至锁定名额',预留至启动毫秒:'锁定名额至客户端确认启动',
    提议到卡片显示毫秒:'队列结算至主会话原卡状态出现在视区'}
  const reference={}
  for(const [key,cap] of Object.entries(caps)){
    const value=measures[key]??null
    const covered=['工作集MiB','CPU百分比'].includes(key)?queue&&resources.可比较:
      key==='启动至草稿可见毫秒'?value>0:changed[key]?queue:valid
    // 归档为 JSON 时不存在的字段会被省略，复算时也只显式列出确有口径差异的三项。
    reference[key]={上限:cap,本次:value,可用:!!(covered&&value!==null),...(changed[key]?{改口径:changed[key]}:{}),
      本次数值超线:value===null?null:value>cap}
  }
  return {核实本批队列:queue,本机未发且落库:draft,输入全程在窗口内:overlap,输入观察完整:valid,
    各项毫秒:lanes,W19单次对照:reference}
}

/** 将真正到达的首段、终态和卡片与本轮输入对齐。共同在途并不证明输入时收到了外部回报。 */
export function duringTyping({input,rows,cards,drift}) {
  if(!input||!rows.length)return null
  const offset=Math.ceil(drift)+1
  const start=input.首击时点+offset
  /** 只统计明确在该段之内的时刻。同一毫秒内无法确定先后的事件不计为重叠。 */
  function count(end) {
    const inside=at=>Number.isFinite(at)&&at>=start&&at<=end-offset
    return {收到首段:rows.filter(row=>inside(row.first)).length,收到终态:rows.filter(row=>inside(row.ended)).length,
      原卡首次可见:cards.filter(card=>inside(card.visible)).length}
  }
  return {实际逐字读回期间:count(input.首击时点+input.六字读回毫秒),首击到同步期间:count(input.同步时点)}
}
