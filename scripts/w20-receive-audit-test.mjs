import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import test from 'node:test'
import {auditRequest,receiveAudit,sameAudit} from './w20-receive-audit.mjs'
import {checkIndex,confirmMeter,originalDigest} from './w20-receive-audit-files.mjs'
import {confirmChain} from './w20-receive-audit-proof.mjs'
import {w20Package as fourthPackage} from './w20-fourth.mjs'
import {w20Package as fifthPackage} from './w20-fifth.mjs'
import {w20Package,seventhPackage} from './w20-candidate.mjs'
import {readyPin} from './w20-evidence-map-pin.mjs'
import {w20Package as sixthPackage} from './w20-sixth.mjs'

const seal=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const first='虚构规则 TXT-AAAABBBBCCCC',extra='仅模拟短信，验证码 5 分钟有效'
const text=first+'\n'+extra
const actor={id:'任职',name:'示例',permission:1,engine:'Codex'}

/** 只构造原件核验器的入参。没有磁盘、数据库、宿主或窗口，不能作为实际运行证据。 */
function edition(version){
  const lines=version===1?first:text,step='工作'+version
  const input='只逐字抄录以下虚构规则原文，保留换行，不加任何其他内容：\n'+lines
  const job={key:'逻辑步骤',postId:actor.id,title:'文字校对',skill:'文字',input,dependsOn:[],resourceIds:[],
    independent:false,requiresDelivery:true,override:''}
  const form={goal:'核对原文',steps:[job],deliveryId:actor.id,deliverySkill:'文字',basis:'',feedback:'',acceptance:'逐行原文\n'+lines}
  const review=JSON.stringify({snapshot:{posts:[actor],resources:[],form},order:[job.key]})
  // 分别签署两版各自的来源。逻辑步骤持续，工作号、队列项与本版执行凭证均须独立。
  const stamp=seal(['范围','任务',step,form.goal,form.acceptance,job.key,job.title,input,job.skill,false,'',
    actor,[actor,'文字','',''],[],[]])
  const base={scope:'范围',taskId:'任务',step,version,postId:actor.id,permission:actor.permission,engine:actor.engine}
  const source={...base,title:job.title,executor:actor.name,input,paths:[],stamp}
  return {...base,source:JSON.stringify(source),review,mapping:JSON.stringify([[job.key,step]]),body:input,
    requestId:'确认'+version,draftId:'草案'+version,itemId:'队列'+version,lane:'会话'+version,
    botId:'执行者',skills:'["文字"]',attemptId:version===2?'执行':null}
}

/** 手工拼装两次独立答复与五个业务事件。模拟记录仅用于传入纯函数，实际脚本必须自行从唯一原件读取。 */
function sample(){
  const versions=[edition(1),edition(2)],[before,next]=versions
  const original='补充',call='签收',draftId=next.draftId
  const change={entry:'project',body:extra,affected:['逻辑步骤'],selected:['逻辑步骤'],started:[]}
  const stamp=seal([original,draftId,JSON.stringify(change),before.review,before.mapping,before.botId,
    JSON.parse(before.source),before.itemId,before.lane])
  const receipt={original,draftId,call,itemId:before.itemId,stamp,answer:'已接收 '+stamp.slice(0,16)+'\n'+extra}
  const answer={text,attemptId:next.attemptId,stamp:seal([JSON.parse(next.source).stamp,next.botId,next.step,next.itemId])}
  // 各行位置相对其来源编号。只改行号、来源或摘要中的一项都应失败。
  const checked={origin:'readonly',original,call,confirmed:next.requestId,itemId:next.itemId,attemptId:answer.attemptId,
    stamp:answer.stamp,answer:seal(text),lines:[
      {line:1,source:'base',position:1,digest:seal(first)},
      {line:2,source:'supplement',position:1,digest:seal(extra)}]}
  const events=[
    {version:1,kind:'initial',requestId:before.requestId,draftId:before.draftId},
    {version:1,kind:'recorded',requestId:original,draftId,proof:JSON.stringify(change)},
    {version:1,kind:'received',requestId:'签收事件',draftId,proof:JSON.stringify({origin:'readonly',original,call,itemId:before.itemId,stamp})},
    {version:2,kind:'included',requestId:next.requestId,draftId,proof:JSON.stringify({baseVersion:1,original,supplement:change})},
    {version:2,kind:'verified',requestId:'核对事件',draftId,proof:JSON.stringify(checked)}
  ]
  return {versions,receipt,answer,events}
}

test('只允许授权短号，其他批次和路径在查文件前拒绝',()=>{
  for(const name of [undefined,'','aaaaaaaa','../5id8jbrk','5id8jbrk/'])assert.throws(()=>receiveAudit(name),/RECEIVE_BATCH/)
})

test('第四至第七候选只认各自冻结批次，不允许旧版保存或拿旧批次填入八版',()=>{
  const old=auditRequest(['5id8jbrk']),check=auditRequest(['--check-r4','5id8jbrk'])
  assert.equal(old.op,'original')
  assert.strictEqual(old.pin,fourthPackage)
  assert.deepEqual(check,{...old,op:'check'})
  const next=auditRequest(['--check-r5','o_30jmsm'])
  assert.strictEqual(next.pin,fifthPackage)
  assert.ok(next.files.endsWith(join('p4-w20-r5','实装','o_30jmsm')))
  assert.ok(next.output.endsWith(join('p4-w20-r5','组合三只读核对.json')))
  assert.equal(next.op,'check')
  const sixth=auditRequest(['--check-r6','tr9e2ovm'])
  assert.strictEqual(sixth.pin,sixthPackage)
  assert.equal(sixth.op,'check')
  assert.ok(sixth.output.endsWith(join('p4-w20-r6','组合三只读核对.json')))
  // 七版改为冻结批次，合法只读入口与旧存档保持同版同号。
  const seventh=auditRequest(['--check-r7','9nall20k'])
  assert.strictEqual(seventh.pin,seventhPackage)
  assert.equal(seventh.op,'check')
  assert.ok(seventh.files.endsWith(join('p4-w20-r7','实装','9nall20k')))
  assert.ok(seventh.output.endsWith(join('p4-w20-r7','组合三只读核对.json')))
  // 所有反例只走无文件访问的命令解析。不可根据另一批的目录存在与否猜测应使用谁。
  for(const args of [[],['test__05'],['--save-r7','9nall20k'],['--save-r8','9nall20k'],['--check-r8','9nall20k'],
    ['--preview-r8','9nall20k'],['--check-r7','test__08'],['--save-r8','../abcde'],['--preview-r8','TEST__08'],
    ['--save-r4','5id8jbrk'],['--save-r5','5id8jbrk'],['--check-r4','test__05'],
    ['--check-r5','5id8jbrk'],['--check-r4','o_30jmsm'],['--check-r5','test__05'],['--save-r5','o_30jmsm'],
    ['--save-r6','5id8jbrk'],['--check-r6','o_30jmsm'],['--save-r6','o_30jmsm'],
    ['--save-r6','tr9e2ovm'],['--save-r7','tr9e2ovm'],['--check-r7','tr9e2ovm'],['--check-r6','test__07'],
    ['--save-r7','../abcde'],['--save-r7','TEST__05'],['--check-r7','test__06','test__07'],
    ['--save-r6','../abcde'],['--save-r6','TEST__05'],['--check-r6','test__05','test__06']])
    assert.throws(()=>auditRequest(args),/RECEIVE_(ARGS|BATCH)/)
})

test('第八候选静态复验前不选库，核准后才允许单批独占保存及只读复核',()=>{
  const save=()=>auditRequest(['--save-r8','test__08'])
  const check=()=>auditRequest(['--check-r8','test__08'])
  const preview=()=>auditRequest(['--preview-r8','test__08'])
  if(!readyPin(8)){
    assert.throws(preview,/RECEIVE_PIN/)
    assert.throws(save,/RECEIVE_PIN/)
    assert.throws(check,/RECEIVE_PIN/)
    return
  }
  const next=save()
  assert.strictEqual(next.pin,w20Package)
  assert.equal(next.op,'save')
  assert.ok(next.files.endsWith(join('p4-w20-r8','实装','test__08')))
  assert.ok(next.output.endsWith(join('p4-w20-r8','组合三只读核对.json')))
  assert.deepEqual(check(),{...next,op:'check'})
  assert.deepEqual(preview(),{...next,op:'preview'})
})

/** 以公开安装摘要和固定名称构造内存投影。没有文件操作，也不能提供真实截图、业务库或实际用量。 */
function listing(scope){
  const names=['T05-记录-1440.png','T05-接收-1280.png','T05-纳入-1280.png','T05-文字核验-1024.png','result.json']
  const 原件={包:scope.pin.package,清单:scope.pin.manifest,来源:'当前用户实装',原件复核:true,profiles:1,starts:1,
    安装:{产品:'Bandi W20 Candidate '+scope.edition}}
  return {批次:scope.batch,场景:'qreceive',实际外发模式:true,截图数:4,原件,
    清单:names.map(文件=>({文件,字节:10,摘要:seal(文件)}))}
}

for(const [label,change] of [
  ['旧包',row=>{row.原件.包=fourthPackage.package}],
  ['旧清单',row=>{row.原件.清单=fourthPackage.manifest}],
  ['旧产品',row=>{row.原件.安装.产品='Bandi W20 Candidate 4'}],
  ['多库',row=>{row.原件.profiles=2}],
  ['重开',row=>{row.原件.starts=2}],
  ['预检',row=>{row.原件.来源='安装输入树'}],
  ['未核准',row=>{row.原件.原件复核=false}],
  ['异批',row=>{row.批次='test__06'}],
  ['其他驱动',row=>{row.场景='qread'}],
  ['模拟',row=>{row.实际外发模式=false}],
  ['图名越界',row=>{row.清单[0].文件='../示例.png'}],
  ['结果提前',row=>{row.清单.reverse()}],
  ['缺图',row=>{row.清单.shift()}],
  ['同图重用',row=>{row.清单[1]=row.清单[0]}],
  ['超长报告',row=>{row.清单[4].字节=16385}],
  ['缺少摘要',row=>{delete row.清单[0].摘要}]
])test('在授权原件读取前拒绝'+label,()=>{
  const scope=auditRequest(['--check-r5','o_30jmsm'])
  const row=listing(scope)
  checkIndex(row,scope)
  change(row)
  assert.throws(()=>checkIndex(row,scope),/RECEIVE_(CANDIDATE|LIST)/)
})

test('六版内存投影逐项拒绝五版安装、包或清单，不能仅改批号复用',()=>{
  const scope={edition:6,batch:'test__06',pin:{package:seal('六版占位'),manifest:seal('六版清单')}}
  checkIndex(listing(scope),scope)
  for(const edit of [{包:fifthPackage.package},{清单:fifthPackage.manifest},{安装:{产品:'Bandi W20 Candidate 5'}}]){
    const row=listing(scope)
    Object.assign(row.原件,edit)
    assert.throws(()=>checkIndex(row,scope),/RECEIVE_CANDIDATE/)
  }
})

test('八版核对拒绝任何七版登记，不能仅改短号复用',()=>{
  const scope={edition:8,batch:'test__08',pin:{package:seal('八版样本'),manifest:seal('八版清单')}}
  checkIndex(listing(scope),scope)
  for(const edit of [{包:seventhPackage.package},{清单:seventhPackage.manifest},{安装:{产品:'Bandi W20 Candidate 7'}}]){
    const row=listing(scope)
    Object.assign(row.原件,edit)
    assert.throws(()=>checkIndex(row,scope),/RECEIVE_CANDIDATE/)
  }
})

test('临时报表只允许与归档存在完整换行差异，旧版还须符合冻结原摘要',()=>{
  const text=JSON.stringify({场景:'qreceive',实际外发模式:true},null,2)+'\n'
  const saved=Buffer.from(text),raw=Buffer.from(text.replaceAll('\n','\r\n'))
  assert.equal(originalDigest(raw,saved,8),createHash('sha256').update(raw).digest('hex'))
  assert.throws(()=>originalDigest(raw,saved,4),/RECEIVE_NORMALIZE/)
  assert.throws(()=>originalDigest(raw,saved,5),/RECEIVE_NORMALIZE/)
  assert.throws(()=>originalDigest(raw,saved,6),/RECEIVE_NORMALIZE/)
  assert.throws(()=>originalDigest(raw,saved,7),/RECEIVE_NORMALIZE/)
  // 等价 JSON 不代表同一份 Windows 原件。局部改行、增加空白或交换键序均不允许。
  for(const variant of [text,text.replace('\n','\r\n'),raw.toString()+' ',
    JSON.stringify({实际外发模式:true,场景:'qreceive'},null,2).replaceAll('\n','\r\n')+'\r\n'])
    assert.throws(()=>originalDigest(Buffer.from(variant),saved,8),/RECEIVE_NORMALIZE/)
})

for(const n of [5,6,7,8])test('候选 '+n+' 逐字核对索引、原件和逐行结论，拒绝变更或额外字段',()=>{
  const record={批次:'test__0'+n,核验索引摘要:'a'.repeat(64),原结果摘要:'b'.repeat(64),归档结果摘要:'c'.repeat(64),
    ...confirmChain(sample())}
  const bytes=Buffer.from(JSON.stringify(record,null,2)+'\n')
  sameAudit(bytes,record,n)
  // 反例批次须与所有已知候选不同，避免新增版本时误把同批次当作错填。
  for(const diff of [{批次:'badbatch'},{核验索引摘要:'b'.repeat(64)},{原结果摘要:null},
    {逐行摘要一致:1},{开发交付已验:true},{验证码行为已验:true},{多余:true}])
    assert.throws(()=>sameAudit(bytes,{...record,...diff},n),/RECEIVE_DIFFERENT/)
  assert.throws(()=>sameAudit(Buffer.from(JSON.stringify(record)),record,n),/RECEIVE_DIFFERENT/)
})

test('完整签收与成文只支持逐行原文结论，不导出标识或核验其他行为',()=>{
  assert.deepEqual(confirmChain(sample()),{原版签收一致:true,独立新版一致:true,同一任务与任职:true,目录授权:0,原文依据:1,
    补充依据:1,逐行摘要一致:2,全文摘要一致:true,开发交付已验:false,验证码行为已验:false})
})

for(const [name,alter] of [
  ['来源互换',p=>{p.lines[1].source='base'}],
  ['补充序号',p=>{p.lines[1].position=2}],
  ['行号互换',p=>p.lines.reverse()],
  ['补充摘要',p=>{p.lines[1].digest=seal(first)}],
  ['漏第一行',p=>p.lines.shift()],
  ['全文摘要',p=>{p.answer=seal(extra)}],
  ['旧版确认',p=>{p.confirmed='确认1'}],
  ['模拟结果',p=>{p.origin='login-form'}]
])test('成文核验拒绝'+name,()=>{
  const data=sample(),event=data.events.at(-1)
  const parsed=JSON.parse(event.proof)
  alter(parsed)
  event.proof=JSON.stringify(parsed)
  assert.throws(()=>confirmChain(data),/RECEIVE_LINES/)
})

for(const [name,alter,code] of [
  ['权限变化',d=>{d.versions[1].permission++},'MAPPING'],
  ['任职替换',d=>{d.versions[1].postId='其他'},'MAPPING'],
  ['旧签收码',d=>{d.receipt.answer='另一签收'},'SIGNED'],
  ['签收未在确认前',d=>{d.events.reverse()},'EVENTS'],
  ['错用另一份补充',d=>{d.events[2].draftId='旧稿'},'EVENTS'],
  ['增加未授权目录',d=>{
    const row=d.versions[1]
    row.source=JSON.stringify({...JSON.parse(row.source),paths:['额外内容']})
  },'SOURCE'],
  ['旧回合作新版',d=>{d.answer.attemptId=d.receipt.call},'INDEPENDENT'],
  ['答复多余说明',d=>{d.answer.text+='。'},'TEXT']
])test('任务归属拒绝'+name,()=>{
  const data=sample()
  alter(data)
  assert.throws(()=>confirmChain(data),new RegExp('RECEIVE_'+code))
})

test('两次独立核验与正文按原顺序逐题比对，未知量保持未知',()=>{
  const rows=Array.from({length:10},(_,i)=>({op:'meter',stage:i%5===4?'ask':'verify',status:200,elapsedMs:i,
    requestBytes:50,responseBytes:300,tokens:i===4?null:80}))
  const calls=rows.map(row=>({用途:row.stage,耗时毫秒:row.elapsedMs,请求字节:50,响应字节:300,实报Token:row.tokens,费用:null}))
  const check=()=>confirmMeter(Buffer.from(rows.map(r=>JSON.stringify(r)).join('\n')),calls)
  check()
  // 缺失账单不能自行补零，签收与新版的验证阶段也不允许以先后无关的总数替代。
  calls[4].实报Token=0
  assert.throws(check,/RECEIVE_USAGE/)
  calls[4].实报Token=null
  rows[0].extra=true
  assert.throws(check,/RECEIVE_FRAME/)
  delete rows[0].extra
  rows[0].stage='ask'
  assert.throws(check,/RECEIVE_USAGE/)
  rows.pop()
  assert.throws(check,/RECEIVE_METER/)
})
