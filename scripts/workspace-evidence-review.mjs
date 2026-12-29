import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {reviewWorkspaceMetrics} from './workspace-metrics-review.mjs'
import {safeJson} from './win-report.mjs'

const root=resolve('docs/evidence/p4-workspace')
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')

/** 只读相对路径和物理原件，不能把索引中的路径当命令或跨出当前批次。检查之前不解释任何测量和用量。 */
function bytes(name){
  assert.ok(/^[\p{L}\d_.-]+(?:\/[\p{L}\d_.-]+)*$/u.test(name)&&!name.split('/').some(s=>s==='.'||s==='..'))
  const path=join(root,name),info=lstatSync(path)
  assert.ok(info.isFile()&&info.nlink===1&&realpathSync.native(path)===path)
  return readFileSync(path)
}

/** 同一答复的冷启副本、补核前快照和队列终态只能记一次。无投递标志时须有问答或个人领取的独立记录。 */
export function workspaceUsage(samples){
  const task=samples.QJ4fbN.补核
  assert.deepEqual(task.前次.回合,task.队列核对.回合.slice(0,4))
  assert.deepEqual(samples.QJ4fbN.只看.前次,task.前次)
  assert.ok(task.队列核对.回合.length===5&&task.补核.追加额度===1&&task.补核.原失败保留===true)
  // 跨版补核保留原先四次和一次新复核。未签收和主动拒绝的尝试仍算客户端用量。
  const groups={
    研发与复核:task.队列核对.回合,拒测与撤销:samples.v7BKej.队列核对.回合,
    单路:samples['7XlRBr'].回执.回合,四路中断:samples.ZEK3rx.回执.回合,新四题:samples.AHU6lP.回执.回合,
    连续追问:samples.uU0CXD.计量.回答,选材与成文:samples.csSNdV.首轮.文档.操作记录,
    记忆:samples.LuvQRP.首轮.回合,三档历史:['0d5cwR','IMa9Vv','SRnmCl'].map(id=>samples[id].首轮)}
  // 个人资料链在本轮只选 Codex，来源由报告接收方及发送前设置核对。保留未投递及缺报，不能补零。
  assert.ok(samples.csSNdV.首轮.文档.接收方==='本机 Codex CLI'&&samples.LuvQRP.首轮.已核实领取===3)
  assert.ok(groups.三档历史.every(r=>r.领取===1&&r.历史领取===0))
  const all=Object.values(groups).flat()
  assert.ok(groups.四路中断.length===4&&groups.四路中断.filter(row=>row.投递).length===2)
  assert.ok(groups.连续追问.length+groups.选材与成文.length+groups.记忆.length===8)
  /** 只汇总报告明确返回的整数，报告次数、投递以及登记分开，费用没有供应商账单始终未知。 */
  function sum(rows){
    const sent=rows.filter(row=>row.投递!==false)
    const tokens=sent.map(row=>row.Token??row.实报Token).filter(n=>Number.isSafeInteger(n)&&n>=0)
    return {登记:rows.length,有投递依据:sent.length,有用量:tokens.length,已报Token:tokens.reduce((s,t)=>s+t,0),费用:null}
  }
  const engines=['Codex','Antigravity'].map(engine=>[engine,all.filter(row=>(row.引擎??'Codex')===engine)])
  return Object.fromEntries([...Object.entries(groups),...engines,['合计',all]].map(([key,rows])=>[key,sum(rows)]))
}

/** 分别按每版的清单核对安装摘要、安装回执和文件数。旧版失败不会因补核变成同版通过。 */
function checkEdition(record,expected){
  const {登记:registered,安装包,业务,清单}=record.原件
  const version=registered.版本
  assert.ok(version==='0.2.0'||version==='0.2.1')
  const dir=version==='0.2.1'?'p4-workspace-021-msi-checked':'p4-workspace-msi-checked'
  const proof=JSON.parse(readFileSync(join(root,'..',dir,'静态核验.json'),'utf8'))
  assert.ok(proof.校验.ok&&proof.构建.version===version&&proof.校验.verified===registered.文件数&&registered.当前用户)
  assert.equal(安装包,proof.校验.msiSha256)
  assert.equal(业务,proof.构建.sha256)
  assert.equal(清单,proof.清单摘要)
  if(expected)assert.equal(expected,version)
}

/** 从脱敏索引重算回执、各组原始帧、升级前后证据及投递去重。离线验证无需本地账号、安装件或个人工作区。 */
function verify(){
  const index=JSON.parse(bytes('索引.json'))
  const read=name=>{
    assert.ok(Object.hasOwn(index.原件,name))
    return JSON.parse(bytes(name))
  }
  for(const [name,digest] of Object.entries(index.原件)){
    const data=bytes(name)
    assert.equal(sha(data),digest)
    if(name.endsWith('.json'))safeJson(JSON.parse(data))
  }
  // 严格区分版本、许可和模拟环境，防止把全量测试、失败回合或开发代测纳入真实统计。
  const zero=read('实装零发送.json'),real=read('真实调用.json'),sim=read('离线与故障.json')
  for(const row of Object.values(zero)){
    checkEdition(row,'0.2.1')
    assert.equal(row.允许真实发送,false)
  }
  for(const [id,row] of Object.entries(real.样本)){
    if(id==='QJ4fbN'){
      checkEdition(row.原失败,'0.2.0')
      checkEdition(row.只看,'0.2.1')
      checkEdition(row.补核,'0.2.1')
    }else checkEdition(row,['v7BKej','7XlRBr','ZEK3rx'].includes(id)?'0.2.0':'0.2.1')
  }
  assert.ok(Object.values(sim.协议替身).every(row=>!row.原件&&row.允许真实发送===false))
  assert.deepEqual(workspaceUsage(real.样本),real.用量)
  assert.deepEqual(real.用量.合计,{登记:26,有投递依据:24,有用量:23,已报Token:334493,费用:null})
  // 两版实装和两批协议替身分别复算，不能拼接出同版三轮。
  const performance=read('负载复算.json')
  for(const group of Object.values(performance)){
    assert.ok(group.样本.every(id=>/^[a-zA-Z0-9]{6}$/.test(id)))
    const folders=group.样本.map(id=>join(root,'性能','native-check-'+id))
    assert.deepEqual(JSON.parse(JSON.stringify(reviewWorkspaceMetrics(folders))),group.结果)
  }
  const soak=zero[index.驻留样本]
  assert.ok(soak.冷启原稿原号一致&&soak.切换.任务===24&&soak.回执.预留数===0)
  console.log('已核对',Object.keys(index.原件).length,'份脱敏原件及四组独立采样，已报用量',real.用量.合计.已报Token)
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)verify()
