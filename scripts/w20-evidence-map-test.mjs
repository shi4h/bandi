import assert from 'node:assert/strict'
import {test} from 'node:test'
import {basename,join} from 'node:path'
import {w20Package as fourthPackage} from './w20-fourth.mjs'
import {w20Package as fifthPackage} from './w20-fifth.mjs'
import {w20Package,seventhPackage} from './w20-candidate.mjs'
import {w20Package as sixthPackage} from './w20-sixth.mjs'
import {amount,distribution,origins,render,selection,units} from './w20-evidence-map.mjs'

/** 只构造已经过逐批校验后的计量投影。不引用实际工作区或原始传输，不会触发本人入口。 */
function live(场景,结果) {
  return units({场景,结果,实际外发模式:true})
}

/** 为已核实的验证序列准备可计量笔数。不模拟正文、登录或权限，只验证已知和未知的归类。 */
function meters(count) {
  return Array.from({length:count},()=>({实报Token:7}))
}

test('独立复核的两份挑战单列，开发提议和归属重查只计一次',()=>{
  const 交接={开发用量:9,复核用量:[11,12,13]}
  const source={交接,开发计量:{实报Token:9}}
  const data=live('w20-ownership',source)
  assert.deepEqual(data.Codex,{有量:1,未知:0,实报:9})
  assert.deepEqual(data.Antigravity,{有量:3,未知:0,实报:36})
  assert.deepEqual(live('w20-changed',交接),data)
  // 同一题的镜像数不同不能静默取大或取小，缺少一份验证也不算复核完整。
  assert.throws(()=>live('w20-ownership',{...source,开发计量:{实报Token:10}}))
  assert.throws(()=>live('w20-changed',{开发用量:9,复核用量:[11,13]}))
})

test('四证不算本题成功，缺少本题计量时只能注明未知',()=>{
  const 验证=meters(4)
  assert.deepEqual(live('qgate-file',{结果:{实传:验证}}).Codex,{有量:4,未知:0,实报:28})
  const ask={实传:{验证,普通题:null}}
  const stopped=live('qstop',{结果:ask}).Codex
  assert.deepEqual(stopped,{有量:4,未知:1,实报:28})
  assert.deepEqual(live('asklost',ask).Codex,stopped)
  // 成功收到原始计量的未决项可以据实统计，不以服务是否采纳倒推用量。
  ask.实传.普通题={实报Token:8}
  assert.deepEqual(live('asklost',ask).Codex,{有量:5,未知:0,实报:36})
})

test('打断前九笔和完整十笔各自计量，未知状态不重复计算',()=>{
  for(const n of [9,10]){
    const input={实传:meters(n)}
    assert.deepEqual(live('qcut',input).Codex,{有量:n,未知:10-n,实报:7*n})
    assert.deepEqual(live('qhold',{结果:input}).Codex,live('qcut',input).Codex)
  }
  const pair=live('w20-pair',{两路:[{tokens:null},{tokens:71}]})
  assert.deepEqual(pair.Codex,{有量:1,未知:1,实报:71})
  assert.equal(amount([live('disconnect',{}).Codex,live('stop',{}).Codex]),'未知 2 笔')
})

test('附带的无关任务和原提议有独立计量，不从界面进度或名额推算',()=>{
  assert.deepEqual(live('w20-desk-fail',{开发用量:12,实传:meters(5)}).Codex,{有量:6,未知:0,实报:47})
  assert.equal(live('w20-login',{逐题传输:meters(2)}).Codex.实报,14)
  assert.equal(live('docdesk',{结果:{实传:meters(11)}}).Codex.实报,77)
  assert.equal(live('paper-native',{传输:meters(11)}).Codex.有量,11)
  assert.equal(live('w20-cut-before',{开发用量:77,进度次数:2}).Codex.有量,1)
  assert.equal(live('load',{transmission:{lanes:[{tokens:11}]}}).Codex.实报,11)
})

test('仅本机、模拟和空载不计量，错误分类或未知数填零立即中止',()=>{
  for(const [场景,方式] of [['basic','本机功能'],['qscope','本机隔离反例'],['w20-replay','本机模拟'],['w20-recovery','合成提议'],['load','空载']]){
    const data=units({场景,结果:{transmission:{count:0}},实际外发模式:false})
    assert.equal(data.方式,方式)
    assert.equal(amount([data.Codex]),'—')
    assert.equal(data.Antigravity.实报,null)
  }
  // 离线批次误报实传必须先由归档器阻断，汇总器也拒绝未知模式或不完整的计量。
  assert.throws(()=>units({场景:'qplan',结果:{},实际外发模式:false}))
  assert.throws(()=>live('未来模式',{}))
  for(const bad of [0,-1,true,'3',undefined])assert.throws(()=>live('w20-visit',{开发用量:bad}))
  assert.throws(()=>amount([{有量:0,未知:1,实报:0}]))
  assert.equal(amount([{有量:2,未知:1,实报:56},{有量:0,未知:1,实报:null}]),'2 笔，56 Token，另有 2 笔未知')
})

test('第四至第七候选只读复算，第八候选独占目录且不借用旧版',()=>{
  const old=selection(['--check'])
  assert.strictEqual(old.pin,fourthPackage)
  assert.equal(old.check,'--check-r4')
  assert.equal(basename(old.destination),'W20-第四候选实测目录.md')
  assert.deepEqual(selection(['--check-r4']),old)
  for(const op of ['preview','check']){
    const fifth=selection(['--'+op+'-r5'])
    assert.strictEqual(fifth.pin,fifthPackage)
    assert.equal(fifth.check,'--check-r5')
    assert.ok(fifth.base.endsWith(join('docs','evidence','p4-w20-r5','实装')))
    assert.equal(basename(fifth.destination),'W20-第五候选实测目录.md')
  }
  for(const op of ['preview','check']){
    const selected=selection(['--'+op+'-r6'])
    assert.strictEqual(selected.pin,sixthPackage)
    assert.equal(selected.op,op)
    assert.equal(selected.check,'--check-r6')
    assert.ok(selected.base.endsWith(join('docs','evidence','p4-w20-r6','实装')))
    assert.equal(basename(selected.destination),'W20-第六候选实测目录.md')
  }
  for(const op of ['preview','check']){
    const selected=selection(['--'+op+'-r7'])
    assert.strictEqual(selected.pin,seventhPackage)
    assert.equal(selected.op,op)
    assert.equal(selected.check,'--check-r7')
    assert.ok(selected.base.endsWith(join('docs','evidence','p4-w20-r7','实装')))
    assert.equal(basename(selected.destination),'W20-第七候选实测目录.md')
  }
  for(const op of ['preview','check','save']){
    const selected=selection(['--'+op+'-r8'])
    assert.strictEqual(selected.pin,w20Package)
    assert.equal(selected.op,op)
    assert.equal(selected.check,'--check-r8')
    assert.ok(selected.base.endsWith(join('docs','evidence','p4-w20-r8','实装')))
    assert.equal(basename(selected.destination),'W20-第八候选实测目录.md')
  }
  // 未登记或多余参数都不能选库，旧版即使阅读页丢失也不恢复写入。
  for(const args of [[],['--save'],['--save-r4'],['--save-r5'],['--save-r6','旧版'],['--check','--check-r5'],['--save-r6'],['--save-r7','旧版'],['--save-r7'],['--save-r8','其他'],['--preview-r9']])
    assert.throws(()=>selection(args))
})

/** 最小输入投影只用于分类，不依赖现有实测回执。本人、按键代输和合成负载都走与归档器一致的标记。 */
function input(场景,count=2){
  const live=count>0&&场景!=='native-offline'
  const source=live?'live':count?'offline':'idle'
  const transmission={source,count,requests:live?count:0,lanes:Array.from({length:count},()=>({tokens:live?7:null}))}
  const input=场景==='load'?{synthetic:true}:{Chromium合成:false,本人输入模式:场景==='ime',最终输入可信:true,
    ...(场景==='ime'?{}:{Windows按键代输:true})}
  return {场景,实际外发模式:live,结果:{transmission,window:{input}}}
}

test('系统代输和 Chromium 合成不算本人输入，实传仍只计同批真实用量',()=>{
  const rows=[input('ime'),input('native'),input('native-offline'),input('load',0),input('load',4)]
    .map((report,id)=>({id,...origins(report)}))
  const result=distribution(rows)
  assert.deepEqual(result.操作,{脚本代点:2,脚本及系统代输:2,本人输入:1})
  assert.deepEqual(result.来源,{真实传输:2,仅实传验证:0,实传含局部模拟:1,本机模拟:1,合成提议:0,本机功能:0,本机隔离反例:0,空载:1})
  assert.equal(amount(rows.map(row=>row.Codex)),'8 笔，56 Token')
  // 一个批次即使兼有实传与本机操作，同一统计口径也不能重复列出。
  assert.throws(()=>distribution([...rows,rows[0]]))
  assert.throws(()=>distribution([{...rows[0],操作:'误标本人'}]))
  assert.throws(()=>distribution([{...rows[0],来源:'未登记'}]))
})

test('冒认本人或空载、合成冒充实传、验证使用量缺失都拒绝',()=>{
  const human=input('ime'),assisted=input('native'),zero=input('load',0)
  human.结果.window.input.Windows按键代输=true
  assisted.结果.window.input.本人输入模式=true
  zero.结果.transmission.requests=1
  for(const report of [human,assisted,zero,input('load',2),input('ime',1)])assert.throws(()=>origins(report))
  assert.throws(()=>origins({场景:'brief',实际外发模式:true,结果:{实传:meters(1)}}))
  assert.throws(()=>origins({场景:'qgate',实际外发模式:true,结果:{实传:[{}]}}))
})

test('真实登录和旧版展示明确局部模拟，四证和无量的停止尝试不算普通题完成',()=>{
  const reports=[
    ['w20-login',{逐题传输:meters(2)}],['w20-stale',{开发用量:9,复核用量:[11,12,13]}],
    ['qgate-file',{实传:meters(4)}],['stop',{}]
  ].map(([场景,结果])=>origins({场景,结果,实际外发模式:true}))
  assert.deepEqual(reports.map(row=>row.来源),['实传含局部模拟','实传含局部模拟','仅实传验证','真实传输'])
  assert.equal(amount(reports.map(row=>row.Codex)),'7 笔，51 Token，另有 1 笔未知')
  assert.equal(amount(reports.map(row=>row.Antigravity)),'3 笔，36 Token')
})

test('仅在内存生成五版查阅页，使用同一构建和独立链接，不输出报告附带正文',()=>{
  const selected={...selection(['--preview-r5']),pin:{package:'a'.repeat(64)}}
  const report={场景:'basic',结果:{附加:'不应显示的文字'},实际外发模式:false}
  const row={id:'12345678',mode:'basic',category:'T01、T08',count:2,profiles:5,starts:9,time:'2030-01-01 00:00:00',
    build:'b'.repeat(64),...origins(report)}
  const page=render([row],selected).toString('utf8')
  assert.ok(page.includes('62-P4-W20第五候选同版验收.md')&&page.includes('evidence/p4-w20-r5/实装/12345678/result.json'))
  assert.ok(page.includes('不证明业务通过')&&page.includes('本人输入 0 批')&&page.includes('--check-r5'))
  assert.ok(!page.includes('第四候选')&&!page.includes('不应显示的文字'))
  // 同一场景可多批，但不同构建不能放在同一页，即使各自都有完整计量。
  assert.throws(()=>render([row,{...row,id:'abcdefgh',build:'c'.repeat(64)}],selected))
})

test('六版仅对已收录场景说明进程 PATH，无引擎选材零投，真实成文及系统代输独立计量',()=>{
  const selected={...selection(['--preview-r6']),pin:{package:'a'.repeat(64)}}
  const local={场景:'desk-material',实际外发模式:false,结果:{来源:'独立工作区入口',同一引用原件:true,外发:0,受理:0,任务:0}}
  const docs={场景:'docdesk-nogit',实际外发模式:true,结果:{结果:{实传:meters(11),首启及重开无Git:true,原生角色:'desktext',双仓机会:0}}}
  const rows=[local,docs,input('native')].map((report,index)=>({
    mode:report.场景,category:['T08','T10','输入'][index],id:'test_00'+index,time:'2030-01-01 00:00:00',
    build:'b'.repeat(64),count:0,profiles:1,starts:index===2?1:2,...origins(report)
  }))
  // 无引擎选区不产生问答，系统代输跟随两项实传，但不得计入本人输入组。
  assert.equal(amount([rows[0].Codex]),'—')
  assert.deepEqual(rows.map(row=>row.来源),['本机功能','真实传输','真实传输'])
  assert.deepEqual(rows.map(row=>row.操作),['脚本代点','脚本代点','脚本及系统代输'])
  assert.equal(amount(rows.map(row=>row.Codex)),'13 笔，91 Token')
  const page=render(rows,selected).toString('utf8')
  assert.ok(page.includes('63-P4-W20第六候选同版验收.md')&&page.includes('evidence/p4-w20-r6/实装/test_001/result.json'))
  assert.ok(page.includes('本次进程的 PATH')&&page.includes('普通工作区无引擎')&&page.includes('Windows 系统按键代输'))
  assert.ok(page.includes('本人输入 0 批')&&page.includes('--check-r6')&&!page.includes('第五候选'))
  assert.ok(!render(rows.slice(0,1),selected).toString('utf8').includes('本次进程的 PATH'))
  // 不允许空引擎夹带投递或无 Git 组缺题时，仅凭场景名获得相同的计量归类。
  for(const edit of [{外发:1},{受理:1},{同一引用原件:false},{实传:meters(1)}])
    assert.throws(()=>origins({...local,结果:{...local.结果,...edit}}))
  for(const edit of [{实传:meters(10)},{原生角色:'desk'},{首启及重开无Git:false},{双仓机会:1}])
    assert.throws(()=>origins({...docs,结果:{结果:{...docs.结果.结果,...edit}}}))
  assert.throws(()=>origins({...docs,实际外发模式:false}))
})

test('普通工作区资料移位和项目隔离仅计一次本机操作，不能混入文档投递或缺 Git 组',()=>{
  const selected={...selection(['--preview-r6']),pin:{package:'a'.repeat(64)}}
  const report={场景:'desk-relocate',实际外发模式:false,结果:{来源:'独立工作区入口',同一引用原件:true,
    任务:0,外发:0,受理:0,原生角色:'desk',有Git:true,双仓绑定:0,同一公共身份:true,项目带入附件:0,
    原选段回查:2,移动原件:1,原位置失效:true,原段与版本保留:true,核对已阻断:true}}
  const row={mode:report.场景,category:'T10、T02',id:'test_003',time:'2030-01-01 00:00:00',
    build:'b'.repeat(64),count:3,profiles:1,starts:1,...origins(report)}
  assert.equal(row.来源,'本机功能')
  assert.equal(amount([row.Codex]),'—')
  const page=render([row],selected).toString('utf8')
  assert.ok(page.includes('未生成文档，未外发')&&page.includes('T10、T02')&&!page.includes('本次进程的 PATH'))
  // 移位、跨范围和阻断证据必须同时具备，不能用另一种本地保稿的回执替代。
  for(const edit of [{有Git:false},{原生角色:'desktext'},{双仓绑定:1},{项目带入附件:1},{同一公共身份:false},
    {原选段回查:1},{原位置失效:false},{原段与版本保留:false},{核对已阻断:false},{移动原件:0},{实传:[]}])
    assert.throws(()=>origins({...report,结果:{...report.结果,...edit}}))
  assert.throws(()=>origins({...report,实际外发模式:true}))
})
