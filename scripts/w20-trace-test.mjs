import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {checkTrace,traceR8} from './w20-trace.mjs'
import {fixture} from './w20-archive-fixtures.mjs'

const one='test_001',two='test_002'
/** 反例只更换明示的标签、批次或版本。无路径读取，不能借伪链接访问任何真实目录。 */
function link(id,target=id,edition=8){
  return '['+id+'](evidence/p4-w20-r'+edition+'/实装/'+target+'/result.json)'
}

/** 临时根内的虚构安装登记和脱敏报告。仅在内存形成索引，由真实目录复核函数检查报告字节和元数据。 */
function sample(t){
  const {result,pin}=fixture(t,'r8')
  const reads=[]
  const id=(type,n)=>type+String(n).padStart(2,'0')
  const matrix=Array.from({length:13},(_,i)=>[id('R',i+1),'功能'+(i+1),id('T',i+1)+(i<2?'、'+id('T',i+14):'')])
  const md=cells=>'| '+cells.join(' | ')+' |'
  const head=names=>[md(names),md(names.map(()=>'---'))]
  const source=[...head(['编号','功能','核心规则','验收']),...matrix.map(([r,name,tasks])=>md([r,name,'本地核对',tasks]))].join('\n')
  // 受阻可以已经有部分实装结果，未测和失败保留缺证说明。仅测试四态与行列关系，不模拟实际业务决定。
  const status=i=>({3:'受阻',4:'失败',5:'未测'})[i]??'通过'
  const proof=i=>i===4?'已保留故障':i===5?'等待实装':i===3?link(one)+' 仍缺本人操作':link(i===2?two:one)
  const names=['安装包','业务构建','清单'],files=['静态核验.json','构建输入.json','manifest.json']
  const registration=[result.原件.包,result.原件.构建,result.原件.清单].map((hash,i)=>
    md(['['+names[i]+'](evidence/p4-w20-r8-msi-checked/'+files[i]+')','`'+hash+'`','临时登记']))
  const cases=Array.from({length:15},(_,index)=>{
    const n=index+1,key=id('T',n),r=id('R',n>13?n-13:n)
    return md([key,r,'核对',status(n),proof(n)])
  })
  const pairs=Array.from({length:6},(_,i)=>md([i+1,'核对组合',status(i+1),proof(i+1)]))
  const req=matrix.map(([r,name,tasks],index)=>md([r,name,tasks,status(index+1),'按表追踪']))
  const chapter=[...head(['原件','SHA-256','核对结果']),...registration,'',
    ...head(['编号','需求','操作及预期','状态','实际结果']),...cases,'',
    ...head(['组合','操作及预期','状态','实测与边界']),...pairs,'',
    ...head(['编号','功能','对应场景','状态','简述']),...req,'',
    '## 既往失败及回归',md(['旧记录',link(one,one,7)]),'```md',cases[0],'```'].join('\r\n')
  /** 同一批次即使多行引用也只读一次。缺失或任意错误路径由本地断言处理，不提供真实文件后备。 */
  function lookup(batch){
    reads.push(batch)
    assert.ok([one,two].includes(batch))
    const bytes=Buffer.from(JSON.stringify(result))
    const index={批次:batch,实际外发模式:result.实际外发模式,场景:result.场景,原件:structuredClone(result.原件),
      截图数:0,清单:[{文件:'result.json',字节:bytes.length,摘要:createHash('sha256').update(bytes).digest('hex')}]}
    return {index,bytes}
  }
  return {source,chapter,pin,lookup,reads}
}

test('仅核对三组表的实际引用，保留四态、历史说明和已受阻的同版实装结果',t=>{
  const data=sample(t),result=traceR8(data)
  assert.deepEqual(result,{需求场景关联:15,原件引用:17,独立批次:2,文中状态:{
    需求:{未测:1,受阻:1,失败:1,通过:10},场景:{未测:1,受阻:1,失败:1,通过:12},组合:{未测:1,受阻:1,失败:1,通过:3}}})
  assert.deepEqual(data.reads,[one,two])
  // 更保守的需求状态不应被脚本强行改判。通过场景也可列同版其他旁证，绝不追读它们。
  const changed=data.chapter.replace('T01、T14 | 通过','T14、T01 | 受阻').replace(link(one),
    link(one)+' [补充核对](evidence/p4-w20-r8/旁证.json)')
  assert.equal(traceR8({...data,chapter:changed}).文中状态.需求.受阻,2)
  // 与真实矩阵一样，同一场景可以承担多项需求。两个方向都必须补齐，编号次序不影响映射。
  const more={source:data.source.replace('T01、T14','T01、T02、T14'),
    chapter:data.chapter.replace('T01、T14','T02、T01、T14').replace('T02 | R02','T02 | R02、R01')}
  assert.equal(traceR8({...data,...more}).需求场景关联,16)
})

test('需求、场景和组合必须逐一存在且双向对应，不得借重复编号、错误四态或需求汇总掩盖未通过',t=>{
  const data=sample(t)
  const changes=[['| R13 | 功能13','| R12 | 功能13'],['| T15 | R02','| T16 | R02'],
    ['| 6 | 核对组合','| 5 | 核对组合'],['| R03 | 功能3','| R03 | 另一个功能'],
    ['T01、T14 | 通过','T01、T01 | 通过'],['T01、T14 | 通过','T01 | 通过'],
    ['T09 | R09','T09 | R08'],['T09 | R09','T09 | R09、R09'],['| 受阻 |','| 待完成 |'],
    ['| T03 | 受阻 | 按表追踪','| T03 | 通过 | 按表追踪'],['| T04 | 失败 | 按表追踪','| T04 | 通过 | 按表追踪'],
    ['| T05 | 未测 | 按表追踪','| T05 | 通过 | 按表追踪'],['核对组合 | 失败','核对组合 | 完成'],
    ['| 功能8 | T08 | 通过 |','| 功能8 | T08 | 局部通过 |'],['| 核对 | 通过 |','|  | 通过 |']]
  for(const [from,to] of changes){
    const chapter=data.chapter.replace(from,to)
    assert.notEqual(chapter,data.chapter)
    assert.throws(()=>traceR8({...data,chapter}))
  }
  // 整行删除与错号分别覆盖。检查行列失败不能提前读取实装原件。
  for(const prefix of ['| R01 |','| T14 |','| 3 |']){
    const chapter=data.chapter.split('\r\n').filter(line=>!line.startsWith(prefix)).join('\n')
    assert.throws(()=>traceR8({...data,chapter}),/缺少对应行/)
  }
  assert.throws(()=>traceR8({...data,source:data.source.replace('T01、T14','T01、T01')}))
  assert.deepEqual(data.reads,[])
})

test('拒绝通过项缺原件、错短号、跨版、编码路径和所有替代目标，解析阶段零文件查找',t=>{
  const data=sample(t)
  for(const replacement of ['只有结论',link(one,two),link(one,one,7),link('abc1234'),link('test_00A'),
    '`'+link(one)+'`','!'+link(one),'\\'+link(one),'<!--'+link(one)+'-->',
    link(one).replace('/实装/','/实装/../'),link(one).replace('/实装/','/%E5%AE%9E%E8%A3%85/'),
    link(one).replace('evidence/','https://example.invalid/'),link(one).replace('result.json','核验索引.json'),
    link(one)+' [旧回查](evidence/p4-w20-r5/T13.json)',link(one)+' [未分版](evidence/p4-w20/旁证.json)']){
    assert.throws(()=>traceR8({...data,chapter:data.chapter.replace(link(one),replacement)}))
  }
  assert.throws(()=>traceR8({...data,chapter:data.chapter.replace('核对组合 | 通过 | '+link(one),'核对组合 | 通过 | 略')}))
  assert.deepEqual(data.reads,[])
  for(const args of [[],['--check-r7'],['--save-r8'],['--check-r8','其他位置']])assert.throws(()=>checkTrace(args),/参数/)
})

test('三摘要逐件核实，拒绝旧候选、伪来源、索引换件与同名报告改写，并屏蔽底层异常原文',t=>{
  const data=sample(t)
  for(const hash of [data.pin.package,data.pin.manifest,'c'.repeat(64)])
    assert.throws(()=>traceR8({...data,chapter:data.chapter.replace(hash,'e'.repeat(64))}))
  assert.throws(()=>traceR8({...data,chapter:data.chapter.replace('r8-msi-checked','r7-msi-checked')}))
  for(const change of [x=>x.index.批次=two,x=>x.index.原件.安装.产品='Bandi W20 Candidate 7',
    x=>x.index.原件.来源='临时预检',x=>x.index.原件.原件复核=false,x=>x.index.清单.push(x.index.清单[0]),
    x=>x.index.原件.构建='a'.repeat(64),x=>x.index.清单[0].字节++,x=>x.bytes=Buffer.concat([x.bytes,Buffer.from(' ')]),
    ()=>{throw Error('禁止输出此处的原始异常')}]){
    const lookup=id=>{const copy=data.lookup(id);change(copy);return copy}
    assert.throws(()=>traceR8({...data,lookup}),/^Error: 65 第\d+行 test_001 本批索引或原件不符$/)
  }
})
