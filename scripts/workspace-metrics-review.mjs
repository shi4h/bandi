import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {basename,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {safeJson} from './win-report.mjs'
import {activePeriod} from './workspace-metrics.mjs'
import {resourceWindow} from './workspace-metrics-process.mjs'
import {compareMetrics,duringTyping} from './workspace-metrics-budget.mjs'

const order=[0,1,4,1,4,0,4,0,1]

/** 仅读调用者明确指定的脱敏目录。拒绝重解析、硬链接、重复字段及格式被替换的原始证据。 */
function read(root,name) {
  const file=join(root,name),info=lstatSync(file)
  assert.ok(info.isFile()&&info.nlink===1&&realpathSync.native(file)===file)
  const bytes=readFileSync(file)
  const body=JSON.parse(bytes.toString('utf8')),safe=safeJson(body)
  const canonical=name==='summary.json'?safe:JSON.stringify(body)+'\n'
  assert.ok(bytes.equals(Buffer.from(canonical)))
  return {body,bytes}
}

/** 应用、服务与客户端均使用这一批 Windows 原计数的相邻差值。索引在本轮内固定，不能跨缺口重新编号。 */
function checkFrames(packet) {
  const {frames}=packet
  assert.ok(frames.length>0)
  const roles=new Map()
  let previous
  for(const frame of frames){
    const {before,after,cores,errors,observed,timeNs,spanNs,totalErrors,rows}=frame
    assert.ok([before,after,cores,errors,observed,timeNs,spanNs,totalErrors].every(Number.isSafeInteger)&&
      before>=0&&before<=after&&timeNs>0&&spanNs>=0&&cores>0&&errors>=0&&totalErrors>=errors)
    // 取样期间不能换机器或打乱时序。失败保留缺口，由资源计算器判断共同区间内是否存在完整差值。
    if(previous)assert.ok(cores===previous.cores&&before>=previous.after&&observed>=previous.observed&&
      timeNs>previous.timeNs&&totalErrors===previous.totalErrors+errors)
    const seen=new Set()
    for(const [key,role,branch,memory,peak,cpu] of rows){
      assert.ok(!seen.has(key)&&[key,memory,peak,cpu].every(Number.isSafeInteger)&&key>=1&&key<=observed&&
        memory>0&&peak>=memory&&cpu>=0)
      seen.add(key)
      // 原客户端根与后代必须在同一棵观察树。类别以外的任意字符串都不接受，防止路径或新标识混入。
      const client=['Codex','Antigravity','Node'].includes(role)
      assert.ok(client?key===branch:role==='child'?branch>0&&branch<key:
        branch===null&&['launcher','Browser','network','GPU','Tab','service','utility','other'].includes(role))
      if(roles.has(key))assert.deepEqual(roles.get(key),[role,branch])
      roles.set(key,[role,branch])
    }
    previous=frame
  }
}

/** 与主控在停表后另取的执行回执对账，不能只靠一份计时文件替代业务回报；空档不制造题数或用量。 */
function checkAudit(summary,packet) {
  const {rows,totals,input}=packet
  const report=summary.回执,count=rows.length
  assert.ok(report.预留数===totals.calls&&report.尝试数===totals.attempts&&report.记录数===totals.logs&&
    report.在途===totals.occupied&&report.回合.length===count&&(summary.确认数??0)===count)
  // 每道题分别核对回合事件与同一原尝试的间隔。ACP 启动回执可能晚于提交数秒，不可倒填成本机许可。
  for(const [index,row] of rows.entries()){
    const run=report.回合[index]
    assert.ok(run.终态===row.result&&run.队列===row.attempt&&run.名额===row.meter&&run.审批.length===row.actions&&
      run.Token===row.tokens&&run.投递===(row.submitted!==null)&&run.受理===(row.accepted!==null)&&run.结束===(row.ended!==null))
    assert.ok(run.预留至投递毫秒===row.submitted-row.reserved&&run.投递至受理毫秒===row.accepted-row.submitted&&
      run.结束毫秒===row.ended-row.submitted&&run.首响毫秒===(row.first===null?null:row.first-row.submitted))
  }
  // 一次性写入六字不能替代逐字回读。各段耗时应与同一单调时钟的总时长相符。
  assert.ok(input?.合成输入===true&&input.逐字毫秒.length===6&&input.逐字毫秒.every(n=>Number.isFinite(n)&&n>=0))
  const total=input.逐字毫秒.reduce((a,b)=>a+b,0)
  assert.ok(Math.abs(total-input.六字读回毫秒)<1e-6&&input.六字读回毫秒<=input.首击至同步毫秒&&
    Math.abs(input.同步时点-input.首击时点-input.首击至同步毫秒)<=2+2*packet.drift)
  const exit=summary.退出
  assert.ok(Number.isSafeInteger(exit.残留数)&&exit.残留数>=0&&exit.复查毫秒>0&&
    Object.values(exit.复查时).reduce((a,b)=>a+b,0)===exit.残留数)
}

/** 只允许同一类型同一实装的样本参与一批比较。临时替身和未安装工作区可复算观察，不能提供实装性能结论。 */
function edition(summary,packet) {
  const {原件:proof,方式:mode,允许真实发送:send}=summary
  assert.ok(typeof send==='boolean'&&summary.启动.length===1&&!summary.失败)
  if(!proof){
    assert.ok(!send&&summary.版本==='开发工作台'&&!packet.安装包&&!packet.业务&&!packet.清单)
    if(mode==='临时开发构建，模拟本机管道，非真实引擎')return '离线替身'
    assert.ok(mode==='独立新库，实窗脚本操作'&&packet.rows.length===0)
    return '开发空载'
  }
  // 历史实测按原安装包复算。版本必须与当次登记匹配，组间仍以三份完整摘要阻止混算。
  const version=proof.登记?.版本
  assert.ok(['0.2.0','0.2.1'].includes(version)&&mode==='独立新库，实窗脚本操作'&&
    summary.版本===version+' 当前用户实装'&&(!packet.rows.length||send))
  for(const key of ['安装包','业务','清单'])
    assert.ok(/^[a-f0-9]{64}$/.test(proof[key])&&proof[key]===packet[key])
  return '同版实装观察'
}

/** 固定从 summary.json 关联当前目录的原始文件，禁止使用摘要中拼出的路径。 */
function inspect(path) {
  const root=resolve(path)
  assert.ok(/^native-check-[a-zA-Z0-9]{6}$/.test(basename(root))&&realpathSync.native(root)===root)
  const {body:summary}=read(root,'summary.json')
  const {body:packet,bytes}=read(root,'workspace-metrics.json')
  const value=summary.测量,count=value.任务
  assert.ok(packet.版本===1&&[0,1,4].includes(count)&&summary.检查项==='load-'+count&&packet.rows.length===count&&
    packet.cards.length===count&&value.样本文件==='workspace-metrics.json'&&bytes.length===value.字节&&
    createHash('sha256').update(bytes).digest('hex')===value.SHA256)
  checkFrames(packet)
  checkAudit(summary,packet)
  const period=activePeriod(packet.rows,packet.frames)
  const resources=resourceWindow(packet,period,count)
  const measures=compareMetrics({...packet,period,resources})
  // 重新计算本机时间、CPU、资源叠加和逐项上限。任何一处已存摘要与原始值不符都整份拒绝。
  assert.deepEqual(packet.period,period)
  assert.deepEqual(value.共同区间毫秒,period)
  assert.deepEqual(packet.totals,value.队列)
  assert.deepEqual(packet.input,value.输入)
  assert.deepEqual(value.进程,resources)
  for(const [name,data] of Object.entries(measures))assert.deepEqual(data,value[name])
  const events=duringTyping(packet)
  if(value.输入期间事件!==undefined)assert.deepEqual(value.输入期间事件,events)
  assert.ok(value.逻辑核数===packet.frames[0].cores&&value.帧数===packet.frames.length&&value.时钟最大偏差毫秒===packet.drift)
  const usage=packet.rows.map(row=>row.tokens)
  return {mode:edition(summary,packet),proof:summary.原件,count,cores:value.逻辑核数,client:summary.客户端,
    signature:value.SHA256,events,lanes:value.各项毫秒,reference:measures.W19单次对照,exit:summary.退出,
    valid:measures.核实本批队列&&measures.输入观察完整&&resources.可比较,
    intervals:resources.完整间隔,confirmed:!count||summary.回报?.length===count&&
      summary.回报.every(row=>row.仅本项目&&row.四要素),usage}
}

/** 每档逐指标取最大值，值缺失仍留 null。只列本轮超线，不为改口径的三项或单轮结果发布达标结论。 */
function compare(rows) {
  const metrics={}
  for(const [key,{上限:limit,改口径:change}] of Object.entries(rows[0].reference)){
    const values=rows.map(row=>row.reference[key].本次)
    const complete=rows.every(row=>row.reference[key].可用)
    const max=values.every(n=>Number.isFinite(n))?Math.max(...values):null
    metrics[key]={上限:limit,各次:values,最大:max,覆盖完整:complete,改口径:change,出现超线:values.some(n=>n!==null&&n>limit)}
  }
  const count=rows[0].count
  const tokens=rows.flatMap(row=>row.usage)
  return {任务:count,组数:rows.length,完整间隔:rows.map(row=>row.intervals),
    原回合和输入覆盖:rows.every(row=>row.valid),回报四要素和范围:count?rows.every(row=>row.confirmed):null,
    观察到的残留数:rows.map(row=>row.exit.残留数),退出复查可用:rows.every(row=>row.exit.复查可用),
    输入期间事件:count?rows.map(row=>row.events):null,
    实报Token:count&&rows[0].mode==='同版实装观察'&&tokens.every(n=>Number.isSafeInteger(n)&&n>=0)?
      tokens.reduce((a,b)=>a+b,0):null,指标:metrics}
}

/** 可按一批或 014、140、401 九份既有目录复核。只读已给出的样本，不自行选择、重排、补发或猜测缺失值。 */
export function reviewWorkspaceMetrics(paths) {
  assert.ok(Array.isArray(paths)&&paths.length&&paths.length<=9)
  const rows=paths.map(inspect),first=rows[0]
  assert.equal(new Set(rows.map(row=>row.signature)).size,rows.length)
  for(const row of rows){
    assert.ok(first.mode===row.mode&&first.cores===row.cores)
    assert.deepEqual(row.proof,first.proof)
    assert.deepEqual(row.client,first.client)
  }
  return {范围:first.mode,安装包:first.proof?.安装包,逻辑核数:first.cores,输入顺序:rows.map(row=>row.count),
    符合三轮顺序:rows.length===order.length&&order.every((n,i)=>rows[i].count===n),
    声明:'只读复核本批单次数据。合成预编辑，未操作系统候选。客户端在途与本机结算计时和旧版传输、控制器时点不同。',
    档位:[0,1,4].filter(n=>rows.some(row=>row.count===n)).map(n=>compare(rows.filter(row=>row.count===n)))}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{process.stdout.write(safeJson(reviewWorkspaceMetrics(process.argv.slice(2))))}
  catch{console.error('测量原件、计时、环境或汇总不一致。未生成结论。');process.exitCode=2}
}
