import assert from 'node:assert/strict'
import {existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {fixture,image} from './w20-archive-fixtures.mjs'
import {approved} from './win-accept-archive.mjs'

const blank=new Map()
const normal='VVVVQ',pair=normal.repeat(2),parallel='VVVVVVVVQ'

/** 只在进程中复用全零占位图。图名取本文件的封闭样本，反例改写的名字永不用于定位文件。 */
function pictures(folder,names){
  mkdirSync(folder)
  for(const name of names){
    const width=Number(name.slice(-8,-4))
    assert.ok([1024,1280,1440].includes(width))
    if(!blank.has(width))blank.set(width,image(width))
    writeFileSync(join(folder,name),blank.get(width))
  }
}

/** 从明确的核验、实际提问顺序生成虚构用量。已知与未知各留一例，不以空值或零互相替换。 */
function ledger(order){
  return Array.from(order,(op,i)=>({用途:op==='V'?'verify':'ask',耗时毫秒:20,请求字节:100,
    响应字节:120,实报Token:i?30:null,费用:null}))
}

/** 按驱动的结构构造单窗与同库重开记录。字段值均来自本测试的虚构常量，不读任何实装产物。 */
function question(mode,fields,names,order,{wrapped=false,paper=false,r2=false}={}){
  const rows=paper?'传输':'实传'
  const files=names.split(' ').map(name=>name+'.png')
  const body={...fields,截图:files,[rows]:ledger(order)}
  const result={操作:'脚本代点',来源:'真实第三方 Codex',...(wrapped?{结果:body}:{主窗新增:0,...body})}
  return {mode,r2,files,result,rows,wrapped}
}

/** 同一批合成原件先存一个有效对照，后续逐项改坏另一副本。每次都要拒绝整批且不能落下归档残件。 */
function checkBatch(t,sample,changes){
  const {mode,r2=false,files,folder='shots',wrapped=false,rows}=sample
  const {result,run,prepare,base}=fixture(t,r2)
  result.场景=mode
  result.结果=sample.result
  result.原件.starts=wrapped?2:1
  // 所有入口都经夹具绑定临时根。错误的报告即便提交到新档，也不得污染已核对的对照组。
  const save=r2?'--save-r2':'--save',check=r2?'--check-r2':'--check'
  const good='test_001',bad='test_002'
  for(const id of [good,bad])pictures(join(prepare(id),folder),files)
  run([save,good])
  // 双名额打断即使未收到答复也可能有完整的两次用量，只有超出本轮最大许可次数才算多发。
  const cases=new Map(Object.entries(changes))
  if(rows){
    cases.set('缺截图声明',s=>s.截图.pop())
    cases.set('超过允许题数',s=>s[rows].push(...ledger(mode==='qhold'&&s[rows].length===9?'QQ':'Q')))
    // 同样的请求数也可能把核验计作问答，或者让尚无回执的用量变成零。
    cases.set('遗漏核验',s=>s[rows].shift())
    cases.set('用途不符',s=>{s[rows][0].用途='ask'})
    cases.set('未知伪零',s=>{s[rows][0].实报Token=0})
  }
  for(const [label,change] of cases){
    const invalid=structuredClone(result),data=invalid.结果
    change(wrapped?data.结果:data)
    assert.notDeepEqual(invalid,result,label)
    prepare(bad,invalid)
    // 禁止把非法送存当作成功，或在复查时才发现并留下一份无法核验的半成品。
    assert.throws(()=>run([save,bad]),label)
    assert.equal(existsSync(join(base,'实装',bad)),false)
  }
  // 在完全相同的位置恢复合法内容，排除前面的拒绝来自批号、目录或图片本身。
  prepare(bad)
  run([save,bad])
  assert.deepEqual(run([check]),[good,bad])
}

/** 新旧安装各自使用同版本的合成静态清单，确保旧档不能靠新模式的合法回执冒领本轮资格。 */
function onlySecond(t,sample){
  const {result,prepare,run,output}=fixture(t)
  result.原件.starts=sample.wrapped?2:1
  result.场景=sample.mode
  result.结果=sample.result
  pictures(join(prepare(),sample.folder??'shots'),sample.files)
  assert.throws(()=>run(['--save','test_001']),/首包无此交付能力/)
  assert.equal(existsSync(output),false)
}

/** 同一份过期记录同时覆盖空资料和明确选材，验证剩余时间与实等时长均须来自原时钟。 */
function expiry(file,r2){
  return question(file?'qgate-file':'qgate',{场景:'T08 同一核对自然过期',组别:file?'虚构选区':'纯文字',资料段数:Number(file),
    验证时限毫秒:120000,核对时剩余毫秒:90000,自然等待毫秒:90001,原预览自动失效:true,同库重开:1,原稿逐字相同:true,
    原资格复用:false,原题外发:0,受理:0,重开计量新增:0,新增主窗:0},
  'T08-待确认-1440 T08-到期保稿-1280 T08-无客户端重开-1024','VVVV',{wrapped:true,r2})
}

for(const [file,r2] of [[false,false],[true,false],[true,true]]){
  test('第'+(r2?2:1)+'档核对到期保稿，'+(file?'带选区':'纯文字')+'不能外发原题或沿用资格',t=>{
    checkBatch(t,expiry(file,r2),{
      材料数错:s=>{s.资料段数=Number(!file)},重开复用:s=>{s.原资格复用=true},原题外发:s=>{s.原题外发=1},
      等待不足:s=>{s.自然等待毫秒=89899},伪造余量:s=>{s.核对时剩余毫秒=true},
      等待缺测:s=>{s.核对时剩余毫秒=80;s.自然等待毫秒=null},
    })
  })
}

test('总管提出首版时只能保存方案，另题答复与确认不得自动启动',t=>{
  const sample=question('qhead',{首版提议:'AI 总管',交付:'小林',步骤:2,依赖:1,保存后任务:0,问答后任务:0,
    普通答复:1,重载原稿:true,确认版本:1,唯一交付:true,队列尝试:0,操作审批:0},
  'T04-总管首版草稿-1440 T04-另题发送前-1280 T04-原稿重载核对-1024 T04-已确认未执行-1280',normal)
  checkBatch(t,sample,{问答建单:s=>{s.问答后任务=1},重载失稿:s=>{s.重载原稿=false},自动启动:s=>{s.队列尝试=1}})
})

test('项目临时五分钟只覆盖一次，后续仍按十分钟且重新核验',t=>{
  const sample=question('qrule',{项目规则分钟:10,本次分钟:5,后续分钟:10,后续引用:'本机核对后逐字选用',步骤引擎:['Codex','Codex'],
    任职默认:'Codex',独立已确认计划:2,项目调度:2,独立核验次数:8,本题答复:2,自动补发:0},
  '组合五-核对两项-1440 组合五-本次答复-1280 组合五-下次答复-1024',pair)
  checkBatch(t,sample,{覆盖默认:s=>{s.后续分钟=5},冒认外发:s=>{s.项目调度=0},复用前题核验:s=>{s.独立核验次数=4}})
})

test('末次额度并发决定只能扣一次，追加后不得自动领用',t=>{
  const sample=question('qquota',{场景:'最后一次额度',方式:'原窗协议并发提交',任务:1,步骤:2,名额:2,独立会话:2,
    依赖:0,初始额度:1,独立核验次数:8,并发决定:2,先占步骤:2,被阻步骤:1,已预留:1,实际启动:1,已收件:1,
    等待额度:1,重开已用:1,重开逐字一致:1,追加额度:1,追加后新增调用:0,操作授权:0,自动补发:0,额外窗口:0},
  '额度-两步待发-1440 额度-仅一项收件-1280 额度-重开保留已用-1024 额度-追加仍待核对-1024',parallel,{wrapped:true})
  checkBatch(t,sample,{同一步重复:s=>{s.先占步骤=1},追加自发:s=>{s.追加后新增调用=1},重开未扣:s=>{s.重开已用=0}})
})

const dependency={项目:2,任务:2,步骤:3,依赖:1,循环阻断:true,确认前执行:0,等待依赖:1,B1:'已完成',自动补发:0,远端停止:null}

/** 有无首题计量都是独立可能的打断结果。没有首题用量时只能保留空缺，不允许填充或篡改完成状态。 */
function chain(cut,missing){
  const names=cut?'依赖-打断保留占用-1280 依赖-独立任务完成-1024':'依赖-等待名额-1280 依赖-三步完成-1024'
  return question(cut?'qcut':'qchain',{...dependency,场景:cut?'前序打断':'前序通过',等待名额:1,启动:cut?2:3,完成:cut?1:3,
    A1:cut?'待核实':'已完成',A2:cut?'已暂停':'已完成',A2调用:cut?0:1,最终占用:cut?1:0,验证:cut?8:12,A1计量缺失:missing},
  '依赖-等待前序-1440 '+names,cut?(missing?parallel:pair):normal.repeat(3))
}

for(const [cut,missing] of [[false,false],[true,false],[true,true]]){
  test('三步依赖'+(cut?missing?'打断且首题计量缺失':'打断且保留首题计量':'正常完成')+'，逐项核对占用和签收',t=>{
    checkBatch(t,chain(cut,missing),{
      前序未完就启动:s=>{s.等待依赖=0},计量错配:s=>{s.A1计量缺失=!missing},自动补发:s=>{s.自动补发=1},
      占用不符:s=>{s.最终占用=Number(!cut)},越权宣称远端停止:s=>{s.远端停止=true},
    })
  })
}

/** 并发竞态保留已完成和未知两条分支。底层有重叠不代表原窗抓到了两个状态同时执行。 */
function hold(cut,observed,r2){
  const screen=r2?{双卡同时执行:true,打断后乙仍在执行:observed}:{}
  return question('qhold',{...dependency,...screen,场景:'并行打断',名额:2,启动:2,验证:8,共同执行:true,打断时B1执行中:cut,
    结论:observed?'已观测':'未观测',A1:cut?'待核实':'已完成',A2:cut?'已暂停':'可核对',A2调用:0,最终占用:cut?1:0,
    完成:cut?1:2,重开逐字一致:cut?1:2,重开新增计量:0,额外窗口:0},
  '依赖-双名额待发-1440 依赖-并行后核对-1280 依赖-重开原状态-1024',parallel+(cut&&observed?'':'Q'),{wrapped:true,r2})
}

for(const [cut,observed,r2] of [[false,false,false],[true,true,false],[true,true,true],[true,false,true]]){
  test('第'+(r2?2:1)+'档并行打断'+(cut?observed?'命中':'界面未观测':'前已经完成')+'，不能根据传输猜测时序',t=>{
    const ui=r2?{缺原窗证据:s=>{delete s.双卡同时执行},观测相悖:s=>{s.打断后乙仍在执行=!observed}}:{}
    checkBatch(t,hold(cut,observed,r2),{...ui,
      误领下游:s=>{s.A2调用=1},重开自发:s=>{s.重开新增计量=1},
      无重叠却命中:s=>{s.共同执行=false;s.结论='已观测'},
      矛盾事件:s=>{s.打断时B1执行中=true;s.共同执行=false;s.结论='未观测'},
    })
  })
}

/** 三种分支共用同一份全新虚构开发计量，只有拒测发生在写入之后，只有撤销可以出现第二份写入回执。 */
function block(action,title){
  const writes=Number(action==='test')
  const refusal={写入:writes,命令:0,拒绝:1,回执:writes,结算:'stopped',旧待办失效:true,重交冲突:true,并发批准请求:writes*2}
  const undo={写入:2,命令:0,回执:2,独立反向许可:true,原操作及时间可查:true,原备注保留:true,并发批准请求:4,原回合待核实:true}
  const files=['待批写入',title].map(name=>'实提议-'+name+'-1280.png')
  return {mode:'w20-block-'+action,files,result:{操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,
    开发用量:150,进度次数:1,请求字节:400,响应字节:600,耗时毫秒:721,费用:null,额外窗口:0,截图:files,
    结果:action==='undo'?undo:refusal}}
}

for(const [action,name] of [['write','拒绝写入'],['test','拒绝测试'],['undo','单独撤销']]){
  test('双仓'+name+'核对实际动作和独立许可，不能以命令或虚假进度替代',t=>{
    const additional=action==='undo'?{无许可:s=>{s.结果.独立反向许可=false}}:{旧待办生效:s=>{s.结果.旧待办失效=false}}
    checkBatch(t,block(action,name),{...additional,
      误启命令:s=>{s.结果.命令=1},回执不符:s=>{s.结果.回执++},进度越界:s=>{s.进度次数=33},伪造进度:s=>{s.进度次数=true},
    })
  })
}

/** 真实记忆同库发生六次取样，按驱动记录的有效数量核对各自撤销时机，不能用最后一帧覆盖早期串用。 */
function memory(){
  return question('qmemory',{场景:'T11 同库多范围',同一公共身份:true,本人新对话:3,个人有效索引:[0,0,1,0,0,0],
    甲有效索引:[1,1,1,1,0,0],乙有效索引:[0,0,0,0,0,0],索引与全表一致:true,原预览失效:true,已用甲规则:1,
    乙选入规则:0,乙答复排除:true,原稿保留:true,原对话可查:6,原资格复用:false,同库重开:1,重开计量新增:0,
    本地聊天独立:4,回合独立:4,新增主窗:0},
  'T11-甲已选-1440 记忆核对-1-1440 记忆核对-2-1280 T11-乙无选区-1280 记忆核对-3-1024 T11-甲已撤销-1280 T11-同库重开-1024',
  'VVVVQVVVVQQQVVVVQQ',{r2:true,wrapped:true})
}

test('同库记忆不能跨范围、提前生效、撤销后残留或重开继承资格',t=>{
  const sample=memory()
  checkBatch(t,sample,{
    取消已生效:s=>{s.个人有效索引[1]=1},撤销后残留:s=>{s.甲有效索引[4]=1},跨范围串用:s=>{s.乙有效索引[2]=1},
    原文与索引不符:s=>{s.索引与全表一致=false},原核对未失效:s=>{s.原预览失效=false},冒认空选:s=>{s.乙选入规则=1},
    未排除:s=>{s.乙答复排除=false},重开复用:s=>{s.原资格复用=true},合并会话:s=>{s.本地聊天独立=3},
  })
  onlySecond(t,sample)
})

test('任职仅转入一份定稿，不自动启动，复核步骤的覆盖不能延续到下一份',t=>{
  const sample=question('qtransfer',{场景:'T03',普通答复:2,转入前任务:0,选入定稿:1,确认任务:1,步骤:2,独立复核:true,
    本次引擎:['Codex','Antigravity'],下份默认:['Codex','Codex'],原稿回查:true,执行尝试:0},
  'T03-任职记录单选-1440 T03-仅复核步骤覆盖-1280 T03-回查首版定稿-1024 T03-下份仍用默认-1280',pair,{r2:true})
  checkBatch(t,sample,{
    自动启动:s=>{s.执行尝试=1},改默认:s=>{s.下份默认=s.本次引擎},误选整组:s=>{s.选入定稿=2},覆盖错步:s=>{s.本次引擎.reverse()},
  })
  onlySecond(t,sample)
})

test('补充先签收再确认纳入，仅核验规则原文，不能代替开发交付或确认远端停止',t=>{
  const sample=question('qreceive',{任务:3,原版:1,新版:2,已记录:true,只读签收:true,单独确认纳入:true,仅规则原文核验:true,
    逐项依据:2,已核实停止:0,任务计次:2,其余任务未变:2,开发交付已验:false},
  'T05-记录-1440 T05-接收-1280 T05-纳入-1280 T05-文字核验-1024',pair,{r2:true})
  checkBatch(t,sample,{
    无签收:s=>{s.只读签收=false},自动纳入:s=>{s.单独确认纳入=false},代开发验收:s=>{s.开发交付已验=true},
    误报停止:s=>{s.已核实停止=1},旁支受影响:s=>{s.其余任务未变=1},漏计:s=>{s.任务计次=1},
  })
  onlySecond(t,sample)
})

/** 冲突两组各自采用一种合法的非首段顺序。两版必须保留原顺序，第三版按退回意见把工作表放在首段。 */
function paper(native){
  const previous=native?[1,3,2]:[1,2,3]
  const fields={路径:'完整草案原冲突',选材:native?'本机系统选框':'本批固定原件',普通答复:1,自动建单:0,任务:1,生成:2,
    手工修改:1,交付历史:[[1,null,'引擎'],[2,1,'手工'],[3,2,'引擎']],独立线程:true,退回意见:2,原条件保留:true,
    前两版引用顺序:[previous,[...previous]],第三版引用顺序:native?[3,2,1]:[3,1,2],
    首项依据段号:1,拍板人依据段号:null,待本人核对:2,验收:0,导出:0}
  const steps=['本次选区-1440','无接收方保稿-1024','本次核对-1280','首版-1440','手工比较-1024','退回核对-1280','第三版待核对-1440','逐项依据-1280']
  return question(native?'paper-native':'paper-conflict',fields,steps.map(step=>'T10-原冲突-'+step).join(' '),pair+'Q',{paper:true,r2:true})
}

for(const native of [false,true]){
  test((native?'系统选框':'固定原件')+'的冲突只能待本人核对，保留原条件、真实调用和逐版依据',t=>{
    const sample=paper(native)
    checkBatch(t,sample,{
      错选来源:s=>{s.选材=native?'本批固定原件':'本机系统选框'},原条件丢失:s=>{s.原条件保留=false},
      跳过手改:s=>{s.交付历史[2][1]=1},手改换序:s=>{s.前两版引用顺序[1]=native?[1,2,3]:[1,3,2]},
      原冲突未改:s=>{s.第三版引用顺序=[1,2,3]},重复引用:s=>{s.第三版引用顺序=[3,1,1]},
      虚构依据:s=>{s.拍板人依据段号=2},代为验收:s=>{s.验收=1},提前导出:s=>{s.导出=1},
    })
    onlySecond(t,sample)
  })
}

/** 工作区双仓完成的是同一计划的一个步骤，审批前不能借用该完成数。所有图片和回执均为虚构占位。 */
function acceptance(){
  const approval=structuredClone(approved())
  approval.结果.已完成步骤=1
  const stages=['首版退回意见','新版待补测','本版补测回执','独立复核回执','提交待验收','本版已验收']
  const delivered={宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,写入:1,命令启动:1,命令正常退出:1,
    用户备注保留:true,服务约定未变:true,虚构用例单独新增:true,首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{阶段:'已验收',先提交后验收:true,测试项:2,复核引擎:'Antigravity',复核次数:1,意见核对:['01','02']},
    计量:{尝试:3,额度:3,已用:3,占用:0,模拟事件:0},截图:stages.map(s=>'双仓交付-'+s+'-1280.png')}
  // 审批阶段、补样入口、二版提交及验收必须指向同一份回执，不能分别套用首包和二包的状态。
  const result={开发用量:100,进度次数:1,响应字节:200,操作:'脚本代点',复核用量:[1,2,3],审批:approval,交付:delivered,
    手动补样入口:true,仅核对一项时阻断提交:true,重开只展开第二项:true,首版只读可查:true}
  return {mode:'w20-desk-accept',result,r2:true,files:[...approval.截图,...delivered.截图],folder:'evidence-W17-'+'a'.repeat(16)}
}

test('工作区双仓仅在命令完成后记一步，核对下游未启动和二版提交顺序',t=>{
  const sample=acceptance()
  checkBatch(t,sample,{
    复用旧版:s=>{s.审批.结果.已完成步骤=0},提前完成:s=>{s.审批.命令待批.已完成步骤=1},下游提前启动:s=>{s.审批.结果.下游未启动=0},
    二版未核对全:s=>{s.交付.二版.意见核对.pop()},冒认提交:s=>{s.交付.二版.先提交后验收=false},
    复核用量缺项:s=>{s.复核用量.pop()},进度越界:s=>{s.进度次数=33},
  })
  onlySecond(t,sample)
})
