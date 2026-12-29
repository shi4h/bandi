import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {fixture,image} from './w20-archive-fixtures.mjs'
import {groups,validate} from './w20-archive.mjs'
import {conclude,observe} from './w20-doc-expire.mjs'
import {amount,distribution,origins,render,selection} from './w20-evidence-map.mjs'

const queue='queue-expire',doc='doc-expire',modes=[queue,doc],ids=['test_001','test_002']
const pictures={
  [queue]:['T08-步骤四证就绪-1280.png','T08-步骤自然到期-1280.png','T08-步骤重新查看-1024.png'],
  [doc]:['T10-到期前选区-1440.png','T10-到期前待确认-1280.png','T10-自然到期后-1280.png','T10-到期后保稿-1024.png']
}

/** 每笔独立计量。队列没有本题，文档仅第五笔是普通题，故意各有一笔未知且费用一概未知。 */
function ledger(mode){
  const missing=mode===queue?0:4
  return Array.from({length:mode===queue?4:9},(_,i)=>({用途:i===4?'ask':'verify',请求字节:65536-i,
    响应字节:4194304-i,耗时毫秒:i,实报Token:i===missing?null:i+1,费用:null}))
}

/** 合成单窗、单启、新库的实装报告。文档使用原观察与结论函数，由虚构时间读数生成，无计时器、窗口或外发。 */
function report(base,mode){
  const shots=[...pictures[mode]]
  const facts=observe({enabled:true,label:true,ready:true,idle:false},{enabled:false,label:false,ready:false,idle:true},
    {remaining:120000,elapsed:122000,wall:122001})
  const data=mode===doc?conclude({facts,shots,extra:0,ledger:()=>ledger(doc)},()=>assert.fail()):
    {操作:'脚本代点',来源:'真实第三方 Codex',结果:{原任务:2,验证:4,本题:0,尝试:0,用量新增:0,原位到期:true,
      旧发送可点:false,服务端已失效:true,重看未勾选:true,原文一致:true,初始剩余毫秒:120000,
      实际等待毫秒:121500,截图:shots,实传:ledger(queue)}}
  // 安装身份只取本轮隔离夹具，禁止向真实档案和构建索取摘要。
  return {...base,场景:mode,原件:{...base.原件,starts:1},结果:data}
}

/** 以独立证据中的产品身份核对报告，不允许把被修改的原件反向当作核对依据。 */
function inspect(base,row){
  const {profiles,starts,...proof}=base.原件
  return validate(row,proof)
}

for(const mode of modes)test(mode+' 只认七版单启及原件、实传和图序，拒绝同名旧版或跨模式借件',t=>{
  const {result}=fixture(t,'r7'),row=report(result,mode),old=fixture(t,'r6').result
  assert.deepEqual(JSON.parse(inspect(result,row)),row)
  assert.deepEqual(groups('',row,true),[{folder:'shots',names:pictures[mode]}])
  assert.throws(()=>inspect(old,report(old,mode)),/缺少第七候选/)
  // 另一份同名产品、重启原库或换构建都不能证明原始面板原位到期。
  for(const change of [{安装:old.原件.安装},{profiles:2},{starts:2},{构建:'e'.repeat(64)},
    {包:'e'.repeat(64)},{清单:'e'.repeat(64)},{原件复核:false}])
    assert.throws(()=>inspect(result,{...row,原件:{...row.原件,...change}}))
  for(const change of [{实际外发模式:false},{场景:mode===doc?queue:doc},{附加:'虚构'}])
    assert.throws(()=>inspect(result,{...row,...change}))
  for(const change of [{来源:'原生客户端环回合成答复'},{操作:'本人输入'},{正文:'禁止转录的虚构内容'}])
    assert.throws(()=>inspect(result,{...row,结果:{...row.结果,...change}}))
  // 截图与原场景逐字核对，不能用另一场景的图片、索引、原路径或题号替换。
  const swap=pictures[mode===doc?queue:doc]
  for(const 截图 of [swap,row.结果.结果.截图.slice().reverse(),['../虚构.png'],['虚构题号-1280.png']]){
    const other=structuredClone(row)
    other.结果.结果.截图=截图
    assert.throws(()=>inspect(result,other))
  }
})

for(const mode of modes)test(mode+' 用量缺失必须保留，期间新增请求、改用途、费用补零及计时不实均不归档',t=>{
  const {result}=fixture(t,'r7'),row=report(result,mode)
  const deny=edit=>assert.throws(()=>inspect(result,{...row,结果:{...row.结果,结果:{...row.结果.结果,...edit}}}))
  const lines=row.结果.结果.实传
  for(const 实传 of [lines.slice(1),[...lines,lines[0]],[]])deny({实传})
  // 对每个位置注入反向用途，包括文档的唯一普通题，避免只按总量推断真请求。
  for(const [i,line] of lines.entries()){
    const 实传=structuredClone(lines)
    实传[i].用途=line.用途==='verify'?'ask':'verify'
    deny({实传})
  }
  for(const edit of [{请求字节:65537},{响应字节:4194305},{耗时毫秒:-1},{费用:0},{费用:0.5},
    {实报Token:0},{实报Token:undefined},{题号:'虚构'},{来源:'虚构正文'}]){
    const 实传=structuredClone(lines)
    Object.assign(实传.at(-1),edit)
    deny({实传})
  }
  // 两组轮询余量不同，文档必须留足两秒。只有原窗到期，旧按钮和提示均撤下，才允许后续目录汇总。
  const edits=mode===doc?[{自然等待毫秒:121999},{自然等待毫秒:150001},{核对时剩余毫秒:0},{原窗原面板:false},
    {旧提示仍在:true},{过期后旧按钮可用:true},{文档重验:1},{生成:1},{生成点击:1},{任务:1},{核对后新增计量:1}]:
    [{实际等待毫秒:121499},{实际等待毫秒:150001},{初始剩余毫秒:0},{原位到期:false},{旧发送可点:true},
      {服务端已失效:false},{尝试:1},{用量新增:1},{本题:1}]
  for(const edit of edits)deny(edit)
})

/** 仅在本例独占测试根内生成三档空白图片。按调用方指定的一张图改变宽度，以复现错档整批阻断。 */
function stage(area,index,wrong=false){
  const row=report(area.result,modes[index]),source=area.prepare(ids[index],row),folder=join(source,'shots')
  mkdirSync(folder,{recursive:true})
  for(const [i,name] of row.结果.结果.截图.entries()){
    const width=wrong&&i===0?1024:Number(name.slice(-8,-4))
    writeFileSync(join(folder,name),image(width))
  }
}

test('两组同版原件先整批验图再存入独占测试目录，第二组错档不得留下第一组，回读拒绝混图与多件',t=>{
  const area=fixture(t,'r7'),save=['--save-r7',...ids]
  stage(area,0)
  stage(area,1,true)
  assert.throws(()=>area.run(save))
  assert.equal(existsSync(area.output),false)
  stage(area,1)
  assert.deepEqual(area.run(save),ids)
  assert.deepEqual(area.run(['--check-r7']),ids)
  // 检查每个脱敏索引仅含固定文件，额外放入一张原本合格但属于另一场景的图也必须拒绝。
  for(const [index,id] of ids.entries()){
    const folder=join(area.base,'实装',id),files=pictures[modes[index]]
    assert.deepEqual(readdirSync(folder).sort(),[...files,'result.json','核验索引.json'].sort())
    const saved=JSON.parse(readFileSync(join(folder,'核验索引.json'),'utf8'))
    assert.equal(saved.截图数,files.length)
    assert.equal(saved.场景,modes[index])
  }
  writeFileSync(join(area.output,pictures[doc][0]),image(1440),{flag:'wx'})
  assert.throws(()=>area.run(['--check-r7']),/归档有额外文件/)
})

test('七版查阅页只统计原始十三笔，分别标注仅实传验证和真实传输，不补未知费用或本人操作',t=>{
  const {result,pin}=fixture(t,'r7'),selected={...selection(['--preview-r7']),pin}
  const rows=modes.map((mode,i)=>{
    const row=report(result,mode)
    const verified=JSON.parse(inspect(result,row))
    return {id:ids[i],mode,category:i?'T10':'T08',profiles:1,starts:1,count:pictures[mode].length,
      build:verified.原件.构建,time:'2030-01-01 00:00:00',附言:'禁止转录的虚构内容',...origins(verified)}
  })
  // 一题普通问答没有 Token 仍是一笔未知，不能把它跳过或误认作第九笔验证。
  assert.deepEqual(rows.map(r=>r.来源),['仅实传验证','真实传输'])
  assert.deepEqual(rows.map(r=>r.Codex),[{有量:3,未知:1,实报:9},{有量:8,未知:1,实报:40}])
  assert.equal(amount(rows.map(r=>r.Codex)),'11 笔，49 Token，另有 2 笔未知')
  assert.equal(amount(rows.map(r=>r.Antigravity)),'—')
  assert.deepEqual(distribution(rows).操作,{脚本代点:2,脚本及系统代输:0,本人输入:0})
  // 目录只在内存生成，检查第七候选专用链接、批次、费用口径与证据范围。
  const page=render(rows,selected).toString('utf8')
  for(const part of ['64-P4-W20第七候选同版验收.md','2 批、2 个新库、2 次启动、7 张脱敏图',
    '11 笔，49 Token，另有 2 笔未知','均无账单，费用未知','--check-r7','本人输入 0 批','仅实传验证 1 批',
    'evidence/p4-w20-r7/实装/test_001/result.json','evidence/p4-w20-r7/实装/test_002/核验索引.json'])
    assert.ok(page.includes(part))
  assert.doesNotMatch(page,/第六候选|禁止转录|请求字节|响应字节|题号/)
  assert.throws(()=>render([...rows,rows[0]],selected))
  assert.throws(()=>render([rows[0],{...rows[1],build:'d'.repeat(64)}],selected))
})

test('计量投影独立阻断错序、漏笔、冒认实传和旧决定，只有未知时不生成零用量',t=>{
  const {result}=fixture(t,'r7')
  for(const mode of modes){
    const row=report(result,mode),body=row.结果.结果
    const read=patch=>origins({...row,结果:{...row.结果,结果:{...body,...patch}}})
    const unknown=body.实传.map(line=>({...line,实报Token:null}))
    assert.equal(amount([read({实传:unknown}).Codex]),'未知 '+unknown.length+' 笔')
    assert.throws(()=>origins({...row,实际外发模式:false}))
    // 不依赖预先验过的报告来判断目录口径，测试最末归类也能拦截错误用途和旧按钮状态。
    const errors=mode===doc?[{过期后旧按钮可用:true},{旧提示仍在:true},{生成:1}]:
      [{旧发送可点:true},{原位到期:false},{本题:1}]
    for(const edit of errors)assert.throws(()=>read(edit))
    for(const 实传 of [unknown.slice(1),[...unknown,unknown[0]],[{...unknown[0],用途:'ask'},...unknown.slice(1)],
      [{...unknown[0],实报Token:0},...unknown.slice(1)]])assert.throws(()=>read({实传}))
  }
})
