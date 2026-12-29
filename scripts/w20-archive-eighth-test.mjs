import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {groups,validate} from './w20-archive.mjs'
import {eighthResult,fixture,image} from './w20-archive-fixtures.mjs'

const modes=['w20-desk-undo','w20-desk-decline','w20-refusal-keep','w20-refusal-undo','w20-refusal-command',
  'org-expire','export-expire','qchat-one','qchat-two']
const counts=[4,4,5,5,5,3,10,4,4]

/** 固定一库一启或主聊组同一库两启。模拟临时目录的登记与报告相互独立，每个反例都从干净样本开始。 */
function row(result,mode){
  return {...result,场景:mode,原件:{...result.原件,starts:mode.startsWith('qchat-')?2:1},结果:eighthResult(mode)}
}

/** 不把启窗计数夹在原件证明中，防止同一项错误数据同时冒充实际观察与应有值。 */
function verify(report){
  const {profiles,starts,...proof}=report.原件
  return JSON.parse(validate(report,proof))
}

test('第八候选九项均可独占归档并只读重核，固定四十四图与两组同库重开',t=>{
  const {prepare,result,output,run}=fixture(t,'r8'),root=dirname(output)
  const batches=modes.map((mode,index)=>'test_00'+(index+1))
  const blank=new Map([1024,1280,1440].map(width=>[width,image(width)]))
  for(const [index,mode] of modes.entries()){
    const report=row(result,mode)
    assert.deepEqual(verify(report),report)
    const file=join(prepare(batches[index],report),'shots')
    mkdirSync(file)
    // 所有图片只按白名单写到本轮临时根。缺图时整批先检查后写入，不得保存前半批。
    const names=report.结果.截图??report.结果.结果.截图
    assert.deepEqual(groups('',report,false),[{folder:'shots',names}])
    assert.equal(names.length,counts[index])
    for(const name of names){
      if(index===modes.length-1&&name===names.at(-1)){
        assert.throws(()=>run(['--save-r8',...batches]))
        assert.equal(existsSync(root),false)
      }
      writeFileSync(join(file,name),blank.get(Number(name.slice(-8,-4))),{flag:'wx'})
    }
  }
  assert.deepEqual(run(['--save-r8',...batches]),batches)
  assert.throws(()=>run(['--save-r8',batches[0]]),/已存在/)
  assert.deepEqual(run(['--check-r8']),batches)
  assert.deepEqual(run(['--check-r8',batches[6]]),[batches[6]])
  let pictures=0
  for(const [index,id] of batches.entries()){
    const dir=join(root,id),report=JSON.parse(readFileSync(join(dir,'result.json'),'utf8'))
    const ledger=JSON.parse(readFileSync(join(dir,'核验索引.json'),'utf8'))
    // 保存并核实未给出的实报用量仍为空，而非零或被过滤。开发单笔与逐题计量不能互相覆盖。
    assert.deepEqual(report,row(result,modes[index]))
    assert.equal(ledger.截图数,counts[index])
    assert.equal(readdirSync(dir).length,counts[index]+2)
    assert.equal(ledger.原件.starts,index>=7?2:1)
    pictures+=ledger.截图数
  }
  assert.equal(pictures,44)
})

test('未登记的占位值即使满足十六进制长度也不可归档，测试旧包目录仍可复算',t=>{
  const {pin,prepare,output,run}=fixture(t,'r8')
  prepare()
  for(const key of ['package','manifest'])for(const repeated of ['0','1']){
    const saved=pin[key]
    pin[key]=repeated.repeat(64)
    for(const op of ['--save-r8','--check-r8'])assert.throws(()=>run([op,'test_001']),/候选尚未登记/)
    assert.equal(existsSync(output),false)
    pin[key]=saved
  }
  // 仿真第七候选只在独立样本根创建。新命令禁止指定旧版身份或拼接多个版本后缀。
  const old=fixture(t,'r7')
  old.prepare()
  assert.deepEqual(old.run(['--save-r7','test_001']),['test_001'])
  assert.throws(()=>old.run(['--check-r8','test_001']))
  assert.throws(()=>old.run(['--check-r7-r8','test_001']))
  assert.deepEqual(old.run(['--check-r7']),['test_001'])
})

test('只接收九项本版实装，拒绝跨版、伪造启动次数、环回、错误外发和未知字段',t=>{
  const current=fixture(t,'r8'),old=fixture(t,'r7')
  for(const mode of modes){
    const report=row(current.result,mode)
    assert.throws(()=>verify(row(old.result,mode)),/缺少第八候选/)
    assert.throws(()=>verify({...report,实际外发模式:false}))
    assert.throws(()=>verify({...report,原件:{...report.原件,profiles:2}}))
    assert.throws(()=>verify({...report,原件:{...report.原件,starts:3-report.原件.starts}}))
    // 正确图名不能掩盖来源错误或增加未核准正文。使用其他场景的末图同样无效。
    const top=report.结果,data=top.结果
    for(const value of [{来源:'原生客户端环回合成答复'},{操作:'本人输入'},{费用:0},{结果:{...data,文字:'虚构'}}])
      assert.throws(()=>verify({...report,结果:{...top,...value}}))
    const images=top.截图??data.截图
    images[0]='错用原图-1280.png'
    assert.throws(()=>verify(report))
  }
})

test('撤销失联与抢点、旧拒绝沿用、过期按钮残留和第四句错记到队列均不可转为通过',t=>{
  const {result}=fixture(t,'r8')
  const changes=[{原尝试:'待核实',故障:'预览即失联'},{反向回执:1},{原命令领取:1},{静置毫秒:1199},{旧号拒绝冲突:0},
    {换规则后仍勾选:true},{过期后确认可用:true},{普通问题队列记录:1},{首组重叠:false}]
  for(const [index,mode] of modes.entries()){
    const report=row(result,mode)
    Object.assign(report.结果.结果,changes[index])
    assert.throws(()=>verify(report))
    // 计量层另有严格的长度和来源判断。费用保持未知，组织资格不能偷偷投递一次，文档三轮历史不能删去一项。
    const bad=row(result,mode),top=bad.结果
    if(index<5)top.开发用量=null
    else if(mode==='org-expire')top.结果.实传[0].用途='ask'
    else top.结果.实传.pop()
    assert.throws(()=>verify(bad))
  }
})

test('第七、八候选三档规则对照图及原版无图分别复查，不借用相邻包图名',t=>{
  const names=['组合五-本次对照-1440.png','组合五-本次对照-1024.png','组合五-默认对照-1280.png']
  const data={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,项目规则分钟:10,本次分钟:5,后续分钟:10,
    后续引用:'本机核对后逐字选用',步骤引擎:['Antigravity','Codex'],任职默认:'Codex',独立已确认计划:2,项目调度:0}
  for(const edition of ['r6','r7','r8']){
    const {result}=fixture(t,edition),paired=edition!=='r6'
    const report={...result,场景:'rules',实际外发模式:false,原件:{...result.原件,starts:1},
      结果:paired?{...data,同任职规则对照:2,截图:names}:data}
    assert.deepEqual(verify(report),report)
    assert.deepEqual(groups('',report,true),paired?[{folder:'shots',names}]:[])
    if(paired)assert.throws(()=>groups('',{...report,结果:data},true))
  }
})
