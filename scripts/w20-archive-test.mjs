import assert from 'node:assert/strict'
import {existsSync,linkSync,mkdirSync,readFileSync,readdirSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {approved} from './win-accept-archive.mjs'
import {fixture,image} from './w20-archive-fixtures.mjs'

const first='test_001',second='test_002',saved=['--save',first],check=['--check']
const shotNames=['独立草案-1440','三项已确认-1440','项目并发与排队-1440','普通问题单独受理-1440','含糊追问待指定-1024','结束占用归零-1280']
  .map(name=>'T06-'+name+'.png')

/** 两个档位故意使用同一批文件名。测试必须分别核图和存档，不能借第一份替代第二份。 */
function schedule(t){
  const scope=fixture(t),{result,prepare}=scope
  const runs=[1,2].map(名额=>({名额,新增窗口:0,截图:shotNames}))
  result.原件.profiles=2
  Object.assign(result,{场景:'w20-schedule',实际外发模式:false,结果:{操作:'脚本代点',来源:'本机模拟队列',外发:0,结果:{结果:runs}}})
  const source=prepare()
  for(const slot of ['1名额','2名额']){
    const folder=join(source,'shots',slot)
    mkdirSync(folder,{recursive:true})
    for(const name of shotNames)writeFileSync(join(folder,name),image(Number(name.slice(-8,-4))))
  }
  return {...scope,source}
}

for(const n of [5,6,7,8])test('候选 '+n+' 的产品、安装位置和保存目录必须同版且独占',t=>{
  const version='r'+n,save='--save-'+version
  const {result,prepare,run,output}=fixture(t,version)
  prepare()
  // 只污染第二份回执。发现前一版身份时，连同本次正确的第一份也不能归档。
  for(const key of ['产品','安装位置']){
    const other=structuredClone(result)
    other.原件.安装[key]=other.原件.安装[key].replace(String(n),String(n-1))
    prepare(second,other)
    assert.throws(()=>run([save,first,second]))
    assert.equal(existsSync(output),false)
  }
  // 旧开关、后继产品与混合参数都不能匹配本批，实仓的首次归档只允许最新候选。
  for(const flag of ['--save','--save-r2','--save-r3','--save-r4','--save-r5','--save-r6','--save-r7','--save-r8','--save-r9',save+'-r'+(n-1)]){
    if(flag!==save)assert.throws(()=>run([flag,first]))
  }
  assert.deepEqual(run([save,first]),[first])
  assert.throws(()=>run([save,first]))
  assert.deepEqual(run(['--check-'+version]),[first])
})

test('第四版独占保存与复验，拒绝上一包原件和混合登记',t=>{
  const {result,prepare,run,output}=fixture(t,'r4')
  prepare()
  // 旧产品名、旧目录、试验包路径任一错配，都不能因版本和件数相同直接进入第四版。
  for(const key of ['产品','安装位置']){
    const other=structuredClone(result)
    other.原件.安装[key]=other.原件.安装[key].replace('4','3')
    prepare(second,other)
    assert.throws(()=>run(['--save-r4',first,second]))
    assert.equal(existsSync(output),false)
  }
  for(const op of ['--save','--save-r2','--save-r3','--save-r4-r3','--save-r5'])
    assert.throws(()=>run([op,first]))
  // 原件齐全时只能签收一次，回查不需要触碰安装或临时业务库。
  assert.deepEqual(run(['--save-r4',first]),[first])
  assert.throws(()=>run(['--save-r4',first]))
  assert.deepEqual(run(['--check-r4']),[first])
})

test('同号第三产品必须有独立登记，前两版和合并的开关均不能写到第三版',t=>{
  const {result,prepare,run,output}=fixture(t,'r3')
  prepare()
  for(const op of ['--save','--save-r2','--save-r3-r2','--save-r3 ']){
    assert.throws(()=>run([op,first]))
    assert.equal(existsSync(output),false)
  }
  // 同一批测量改成上一代产品，无论其他字段是否一致都不能送存。
  const swapped=structuredClone(result)
  swapped.原件.安装.产品='Bandi W20 Candidate 2'
  prepare(second,swapped)
  assert.throws(()=>run(['--save-r3',first,second]))
  assert.equal(existsSync(output),false)
  assert.deepEqual(run(['--save-r3',first]),[first])
  assert.deepEqual(run(['--check-r3']),[first])
})

test('第三版须查到原帧解析和重开唯一事件，旧版仅断管不算本轮迟到归属',t=>{
  const {result,prepare,run}=fixture(t,'r3')
  const 原窗={已核验后打断:true,原管道首次交接:1,服务关闭:true,完成结算:0,待核实:1,占用:1,启动:1,
    已用:1,审批:0,重开:true,原尝试一致:true,重开新增启动:0,自动补发:0,额外窗口:0,服务拒绝原因:'已请求打断',
    原帧已解析:true,迟到未采纳:1,重开原事件一致:true}
  result.场景='w20-late'
  result.结果={来源:'已选第三方',操作:'脚本代点',外发:1,HTTP状态:200,请求字节:10,响应字节:12,耗时毫秒:50,实报Token:8,费用:null,原窗}
  // 真实服务的原管道写成功并不足以证明消费了回包。只留空原因或补一条其他任务事件都应失败。
  for(const changed of [{服务拒绝原因:null},{原帧已解析:false},{迟到未采纳:2},{重开原事件一致:false},{占用:0},{自动补发:1}]){
    const invalid=structuredClone(result)
    Object.assign(invalid.结果.原窗,changed)
    prepare(first,invalid)
    assert.throws(()=>run(['--save-r3',first]))
  }
  prepare()
  assert.deepEqual(run(['--save-r3',first]),[first])
  assert.deepEqual(run(['--check-r3']),[first])
})

test('只保存明确指定的批次，未知用量保留空值，归档后复查不依赖来源',t=>{
  const {prepare,run,output}=fixture(t)
  const folder=prepare()
  writeFileSync(join(folder,'无关.png'),'不可复制')
  assert.deepEqual(run(saved),[first])
  assert.deepEqual(readdirSync(output).sort(),['result.json','核验索引.json'])
  const report=JSON.parse(readFileSync(join(output,'result.json')))
  assert.equal(report.结果.结果.实传[0].实报Token,null)
  // 即使来源已经变化，既有报告仍可复核，也不可被再次送存覆盖。
  assert.throws(()=>run(saved))
  writeFileSync(join(folder,'result.json'),'{}')
  assert.deepEqual(run(check),[first])
  assert.deepEqual(run([...check,first]),[first])
  report.结果.结果.实传[0].实报Token=123
  writeFileSync(join(output,'result.json'),JSON.stringify(report,null,2)+'\n')
  assert.throws(()=>run(check),/核验索引不符/)
})

test('批次必须八位且不可重复，第二批缺件时第一批尚未写入',t=>{
  const {prepare,run,output}=fixture(t)
  prepare()
  for(const args of [['--save'],['--save','../abcde'],['--check','ABCDEFGH'],[...saved,first],[...saved,second]]){
    assert.throws(()=>run(args))
    assert.ok(!existsSync(output))
  }
  prepare(second)
  assert.deepEqual(run([...saved,second]),[first,second])
  assert.deepEqual(run(check),[first,second])
})

test('拒绝目录预检、借用安装登记、改构建、改回执及重复字段',t=>{
  const {prepare,result,run,output}=fixture(t),folder=prepare()
  for(const item of [{来源:'安装输入树'},{构建:'f'.repeat(64)},{安装:{...result.原件.安装,当前用户:1}},{starts:1},{原件复核:false}]){
    prepare(first,{...result,原件:{...result.原件,...item}})
    assert.throws(()=>run(saved))
  }
  prepare()
  writeFileSync(join(folder,'candidate.json'),'{}')
  assert.throws(()=>run(saved))
  prepare()
  writeFileSync(join(folder,'result.json'),JSON.stringify(result).replace('{','{"场景":"qread",'))
  assert.throws(()=>run(saved))
  assert.ok(!existsSync(output))
})

test('静态清单字节、已验文件数、安装记录和登记摘要必须全部吻合',t=>{
  const {prepare,result,run,receipt,staticDir,pin,base}=fixture(t)
  prepare()
  const digest=pin.package
  pin.package=null
  assert.throws(()=>run(saved))
  pin.package=digest
  writeFileSync(join(base,'安装核对.json'),JSON.stringify({...result.原件.安装,文件数:2}))
  assert.throws(()=>run(saved))
  writeFileSync(join(base,'安装核对.json'),JSON.stringify(result.原件.安装))
  writeFileSync(join(staticDir,'静态核验.json'),JSON.stringify({...receipt,校验:{...receipt.校验,verified:0}}))
  assert.throws(()=>run(saved))
  writeFileSync(join(staticDir,'静态核验.json'),JSON.stringify(receipt))
  writeFileSync(join(staticDir,'manifest.json'),'\n',{flag:'a'})
  assert.throws(()=>run(saved))
})

test('拒绝模拟回执串入实传、额外原文或题号、空账本和新增费用',t=>{
  const {prepare,run,result}=fixture(t)
  const item=result.结果.结果
  for(const shape of [{来源:'原生客户端环回合成答复'},{结果:{...item,正文:'私密示例'}},{结果:{...item,项目:'私密示例'}},
    {结果:{...item,实传:[]}},{结果:{...item,截图:['私密示例-1280.png']}},{结果:{...item,实传:item.实传.map(row=>({...row,费用:0}))}}]){
    prepare(first,{...result,结果:{...result.结果,...shape}})
    assert.throws(()=>run(saved),error=>!error.message.includes('私密示例'))
  }
})

test('同名截图按一二名额分别存档，拒绝归档附尾与硬链接',t=>{
  const {run,output}=schedule(t)
  run(saved)
  assert.deepEqual(readdirSync(output).sort(),['1名额','2名额','result.json','核验索引.json'])
  assert.equal(JSON.parse(readFileSync(join(output,'核验索引.json'))).截图数,12)
  for(const slot of ['1名额','2名额'])assert.deepEqual(readdirSync(join(output,slot)).sort(),[...shotNames].sort())
  const path=join(output,'2名额',shotNames[0]),original=readFileSync(path)
  writeFileSync(path,Buffer.concat([original,Buffer.from([1])]))
  assert.throws(()=>run(check))
  writeFileSync(path,original)
  assert.deepEqual(run(check),[first])
  linkSync(path,join(output,'..','第二链接.png'))
  assert.throws(()=>run(check))
})

test('已归档的名额目录也拒绝无关附件',t=>{
  const {run,output}=schedule(t)
  run(saved)
  writeFileSync(join(output,'1名额','无关.txt'),'不应存在')
  assert.throws(()=>run(check),/额外文件/)
})

test('不读联接替身或硬链接结果，不记录其他目录的不可控文字',t=>{
  const {run,prepare,output}=fixture(t)
  const firstRoot=prepare()
  symlinkSync(firstRoot,join(firstRoot,'..','bandi-w20-'+second),process.platform==='win32'?'junction':'dir')
  assert.throws(()=>run(['--save',second]))
  linkSync(join(firstRoot,'result.json'),join(firstRoot,'关联.json'))
  assert.throws(()=>run(saved))
  assert.ok(!existsSync(output))
})

test('双仓仅认唯一合规目录中的审批四图和原件变化两图，题号不带入存档',t=>{
  const {run,prepare,result,output}=fixture(t),approval=approved()
  const names=['服务变化拒绝验收','变更后保留旧回执'].map(s=>'双仓交付-'+s+'-1280.png')
  const delivered={宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,写入:1,命令启动:1,命令正常退出:1,
    用户备注保留:true,服务约定未变:false,用户修改保留:true,虚构用例单独新增:true,
    首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{阶段:'旧依据失效',测试项:2,复核引擎:'Antigravity',复核次数:1,意见核对:['01','02'],已提交:true,已验收:false,
      旧验收已拒绝:true,原测试和复核保留:true,重新核对无可用决定:true},计量:{尝试:3,额度:3,已用:3,占用:0,模拟事件:0},截图:names}
  // 仅在测试空目录构造审批与退回回执；不调用引擎、脚本代点或原始窗口。
  result.原件.starts=1
  result.场景='w20-changed'
  result.结果={开发用量:100,进度次数:1,响应字节:200,操作:'脚本代点',复核用量:[1,2,3],审批:approval,交付:delivered,
    手动补样入口:true,仅核对一项时阻断提交:true,重开只展开第二项:true,首版只读可查:true}
  const root=prepare(),folder=join(root,'evidence-W17-'+'f'.repeat(16))
  mkdirSync(folder)
  assert.throws(()=>run(saved))
  for(const name of [...approval.截图,...names,'其他.png'])writeFileSync(join(folder,name),image(1280))
  run(saved)
  assert.deepEqual(readdirSync(output).sort(),['result.json','核验索引.json',...approval.截图,...names].sort())
  assert.ok(!readFileSync(join(output,'核验索引.json'),'utf8').includes('W17-'))
  const extra=prepare(second)
  for(const id of ['f','e'])mkdirSync(join(extra,'evidence-W17-'+id.repeat(16)))
  assert.throws(()=>run(['--save',second]),/来源不唯一/)
  assert.deepEqual(run(check),[first])
})

test('一名额和二名额均需二十条原始传输，换序、少一条或把重开算新库都拒绝',t=>{
  const {run,prepare,result}=fixture(t)
  for(const [id,mode,n] of [[first,'qone',1],[second,'qtwo',2]]){
    const figures=['组合一-已占用'+n+'名额-1440.png','组合一-三任务一问答归零-1280.png','组合一-重开原答复-1024.png']
    const order=n===1?'VVVVQ'.repeat(4):'VVVVVVVVQQ'.repeat(2)
    const rows=Array.from(order,kind=>({用途:kind==='V'?'verify':'ask',耗时毫秒:2,请求字节:3,响应字节:4,实报Token:null,费用:null}))
    const timing=Array.from({length:4},(_,i)=>({开始毫秒:Math.floor(i/n)*10,结束毫秒:Math.floor(i/n)*10+8}))
    // 只记录重开后的有限状态，不为第四个普通问题创建额外任务或审批。
    const data={场景:'组合一',名额:n,任务数:3,普通问题:1,普通问题新增任务:0,确认前执行:0,独立核验次数:16,本题答复:4,首组等待名额:true,
      均无前序:true,含糊追问待指定:true,重开逐字一致:4,未自动补发:true,额外窗口:0,顺序:['登录','翻页','个人清单','普通问题'],
      相对时间:timing,截图:figures,实传:rows}
    result.场景=mode
    result.结果.结果=data
    const source=prepare(id),folder=join(source,'shots')
    mkdirSync(folder)
    for(const name of figures)writeFileSync(join(folder,name),image(Number(name.slice(-8,-4))))
    // 每次只更换一个条件，避免因缺图或前一批未通过产生假阳性。
    for(const mutation of [{名额:3-n},{实传:rows.slice(1)},{实传:[...rows].reverse()},{未自动补发:false}]){
      result.结果.结果={...data,...mutation}
      prepare(id)
      assert.throws(()=>run(['--save',id]))
    }
    result.结果.结果=data
    prepare(id,{...result,原件:{...result.原件,profiles:2}})
    assert.throws(()=>run(['--save',id]))
    prepare(id)
    run(['--save',id])
  }
  assert.deepEqual(run(check),[first,second])
})

test('登录追加两组只记模拟表单与独立改派，不可把模拟验证记作实传成果',t=>{
  const {run,prepare,result}=fixture(t)
  const before=['写入申请','写入回执','命令待批'].map(name=>'登录-'+name+'-1280.png')
  const after=['新版分工','分页原状'].map(name=>'登录-'+name+'-1280.png')
  for(const [id,live] of [[first,false],[second,true]]){
    const count=live?2:0
    const meters=Array.from({length:count},()=>({状态:200,传输次数:1,请求字节:10,响应字节:20,耗时毫秒:3,实报Token:10,费用:null}))
    const datum={来源:live?'本机 Codex 与已选第三方':'本机合成对照',操作:'脚本代点写入并单独确认新版',外发:count,逐题传输:meters,
      用途:['表头准备提议','独立回合接收登录补充'],原任务:{before:{截图:before},after:{截图:after}},同一进度:['主会话','任务详情','项目会话'],
      本机规则检查:6,计划成果验证:0,调用短信服务:0,额外窗口:0,
      模拟表单:{版本:2,检查:11,已验证:'仅模拟',原命令仍失效:true,新增执行:0,截图:['登录-模拟表单-1280.png']},
      改派:{原交付:'小林',现任:'小禾',改派版:3,旧命令:'已失效未领取',旧回执保留:true,私聊排除:true,沿用验证:0,新增调用:0,
        截图:['登录-独立改派-1280.png','登录-原版历史-1280.png']}}
    result.原件.starts=1
    Object.assign(result,{场景:live?'w20-login':'w20-login-offline',实际外发模式:live,结果:datum})
    const dir=join(prepare(id),'shots')
    mkdirSync(dir)
    for(const name of [...before,...after,...datum.模拟表单.截图,...datum.改派.截图])writeFileSync(join(dir,name),image(1280))
    // 表单和改派均应保留原授权的失效事实，不能恢复执行。真实传输也不改变这两项边界。
    for(const change of [{计划成果验证:1},{模拟表单:{...datum.模拟表单,新增执行:1}},{改派:{...datum.改派,沿用验证:1}}]){
      prepare(id,{...result,结果:{...datum,...change}})
      assert.throws(()=>run(['--save',id]))
    }
    prepare(id)
    run(['--save',id])
  }
  assert.deepEqual(run(check),[first,second])
})
