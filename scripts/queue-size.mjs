import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,writeFileSync} from 'node:fs'
import {buildSync} from 'esbuild'
import electron from 'electron'

// 只在内存编译，沿用队列服务入口。直接构造同一会话的等待项，避免把写入时的多次刷新计入列表耗时。
const source=`
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {initializeOrg} from './desktop/orgRecords'
import {OrganizationService} from './desktop/organization'
import {enqueue} from './desktop/queueRecords'
import {questionSource} from './desktop/queueSource'

/** 指定单会话消息数，每档独立建库，单次读取。仅汇总返回大小与条数，绝不保存服务正文或内部凭据。 */
function measure(count:number) {
  const db=new DatabaseSync(':memory:'),personal=randomUUID(),lane=randomUUID()
  try {
    db.exec('BEGIN IMMEDIATE; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
    initializeOrg(db,personal)
    const src=questionSource(db,personal,'虚构问题')
    // 共享同一会话才能观察长队列的后续影响，不触发执行、调度或外发。
    for (let i=0;i<count;i++) enqueue(db,src,src.input,lane)
    db.exec('COMMIT')
    const service=new OrganizationService(db,false,true)
    const start=performance.now()
    const reply=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'list'}})
    // 计时到本地服务返回为止，序列化测字节与断言单列，保留与首次测量相同的口径。
    const ms=Math.round(performance.now()-start),bytes=Buffer.byteLength(JSON.stringify(reply))
    assert.equal(reply.error,undefined)
    assert.equal(reply.queue?.view.groups.length,1)
    const rows=reply.queue.view.groups[0].rows
    assert.equal(rows.length,count)
    // 汇总摘要内的实际计数，逐条对照全部后续关系；不能仅因删减了响应就判断优化成功。
    const relations=rows.reduce((sum,row,i)=>{
      const countInLabels=row.impact.reduce((n,label)=>n+Number(label.match(/起，共 (\\d+) 条$/)?.[1]??1),0)
      assert.equal(countInLabels,count-i-1)
      return sum+countInLabels
    },0)
    const expanded=rows.reduce((sum,row)=>sum+row.impact.length,0)
    return {消息数:count,返回字节:bytes,返回影响条数:expanded,全部前后关系数:relations,观察毫秒:ms}
  } finally {db.close()}
}

const 样本=[120,240,480].map(measure)
console.log(JSON.stringify({平台:process.platform,架构:process.arch,Electron:process.versions.electron,Node:process.versions.node,样本}))
`

// 仅拉起安装在本项目的 Electron 的 Node 运行时，避免启动桌面、加载个人配置或连接真实客户端。
const {outputFiles}=buildSync({stdin:{contents:source,loader:'ts',resolveDir:process.cwd()},
  platform:'node',target:'node24',bundle:true,write:false})
const result=spawnSync(electron,['-'],{encoding:'utf8',input:outputFiles[0].contents,
  env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',ELECTRON_RUN_AS_NODE:'1'}})
assert.equal(result.status,0,result.stderr)
// 保留首次审阅时测得的原值，不随再次运行改写基线。耗时仅供本机观察，不作为验收阈值。
const report={
  范围:'QUEUE-01 本地隔离模拟，每档全新内存库，单会话普通问答，仅测一次列表读取。不代表真实执行或外部环境性能。',
  口径:'完整服务响应序列化为 UTF-8 字节，返回影响条数为所有行 impact 数组长度之和，全部前后关系数为逐项影响或摘要所含消息总数，复测逐行对照顺序核验。观察耗时不包含序列化。',
  首次测量:{版本:'列表优化前的工作区，未提交',平台:'win32',架构:'x64',Electron:'45.8.2',样本:[
    {消息数:120,返回字节:278809,返回影响条数:7140,全部前后关系数:7140,观察毫秒:169},
    {消息数:240,返回字节:982788,返回影响条数:28680,全部前后关系数:28680,观察毫秒:644},
    {消息数:480,返回字节:3686628,返回影响条数:114960,全部前后关系数:114960,观察毫秒:2552}
  ]},
  本次复测:{版本:'列表按会话汇总后工作区，未提交',...JSON.parse(result.stdout)}
}
mkdirSync('docs/evidence/p2-queue',{recursive:true})
writeFileSync('docs/evidence/p2-queue/队列规模.json',JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify(report.本次复测,null,2))
