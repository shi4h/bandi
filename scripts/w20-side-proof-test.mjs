import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,linkSync,mkdirSync,readFileSync,readdirSync,renameSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import test from 'node:test'
import {fixture,image} from './w20-archive-fixtures.mjs'
import {historyDigest} from './w20-doc-history-proof.mjs'
import {docsShots,docsStages} from './w20-docdesk-proof.mjs'
import {readSeal} from './w20-ownership-read.mjs'
import {groups,validate} from './w20-archive.mjs'
import {origins} from './w20-evidence-map.mjs'
import {ruleOrderDigest} from './w20-rule-order.mjs'
import {sideProof} from './w20-side-proof.mjs'
import {approved} from './win-accept-archive.mjs'
import {safeJson} from './win-report.mjs'

const owner='w20-ownership',doc='docdesk-full',rule='qrule',save='--save-r8',check='--check-r8',preview='--preview-r8'
const hash=data=>createHash('sha256').update(data).digest('hex')
const blank=new Map([1024,1280,1440].map(width=>[width,image(width)]))

/** 新建十一条虚构计量和本机完整三版交付。受测主归档须独立核对所有决定，不使用既有报告或真实附件。 */
function document(){
  const 实传=docsStages.map((用途,i)=>({用途,请求字节:10+i,响应字节:20+i,耗时毫秒:i,实报Token:30+i,费用:null}))
  const 截图=docsShots[doc].split(' ').map(name=>name+'.png')
  const 结果={路径:'完整草案',普通答复:1,自动建单:0,任务:1,生成:2,手工修改:1,交付历史:[[1,null,'引擎'],[2,1,'手工'],[3,2,'引擎']],
    独立线程:true,退回意见:2,日期意见已解决:1,拍板人未知已保留:1,原件覆盖变化已阻断:true,导出版本:3,导出字节:316,
    截图,选材:'本机系统选框',自建原件:2,三件选取:3,原生保存选址:3,取消未写:1,覆盖成功:1,验收:1,同库重开:1,
    回查原件:3,验收及导出新增计量:0,重开计量新增:0,额外窗口:0,实传}
  const report={操作:'脚本代点',来源:'真实第三方 Codex',结果}
  // 只有本次指定主报告的数字可用于验算，不能跨批借用环回或旧问答。
  const data={候选:8,场景:doc,操作:report.操作,来源:report.来源,计量摘要:historyDigest(实传),
    保稿:['引擎不支持','未选引用'],明确原因:2,原草案回查:2,自动切换引擎:0,保稿新增计量:0,
    三版未决数:[2,1],重开历史版:[1,2],当前目标与正文一致:4,服务拒绝:4,拒绝原因:'REVISION_CONFLICT',
    仅反例阻断保存框:true,临时拒绝已解除:4,反例保存框:0,反例写入:0,反例新增计量:0,正常导出版本:3,
    正常导出选址计数:3,重开选址计数:0}
  return {report,data,folder:'shots',names:截图,file:'doc-history-proof.json'}
}

/** 仅为合成主档创建普通双仓的审批、交接和第三方用量，冷启图用全零占位像素。 */
function ownership(batch,build){
  const 审批=structuredClone(approved())
  审批.结果.已完成步骤=1
  const shots=['首版退回意见','新版待补测','本版补测回执','独立复核回执','提交待验收','本版已验收']
  const 交付={宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,写入:1,命令启动:1,命令正常退出:1,
    用户备注保留:true,服务约定未变:true,虚构用例单独新增:true,首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{阶段:'已验收',先提交后验收:true,测试项:2,复核引擎:'Antigravity',复核次数:1,意见核对:['01','02']},
    计量:{尝试:3,额度:3,已用:3,占用:0,模拟事件:0},截图:shots.map(name=>'双仓交付-'+name+'-1280.png')}
  const 交接={开发用量:50,进度次数:2,响应字节:800,操作:'脚本代点',复核用量:[1,2,3],审批,交付,
    手动补样入口:true,仅核对一项时阻断提交:true,重开只展开第二项:true,首版只读可查:true}
  // 归属只核本机原回执。原生停止与续接仍然必须是未知。
  const 归属={开发在途绑定:true,开发候选同源:true,复核正文在途绑定:true,复核候选同源:true,
    本机尝试:3,同库冷启:1,原任务一致:true,原尝试一致:true,原复核回执一致:true,原交付已验收:true,
    冷启新增尝试:0,冷启新增投递:0,新增窗口:0,原生续接:null,原生停止:null}
  const 开发计量={状态:200,传输次数:1,请求字节:48,响应字节:800,耗时毫秒:550,实报Token:50,费用:null}
  const 截图=['T13-冷启原交付-1280.png']
  const report={来源:'本机 Codex 与已选第三方及 Antigravity',场景:'T13',交接,开发计量,归属,截图}
  const data={原复核可查:true,个人范围拒绝:true,异任务拒绝:true,异分工版拒绝:true,复查同一回执:true,原账未变:true,
    当批摘要:readSeal({batch,build,frames:交接.进度次数,image:hash(blank.get(1280))})}
  return {report,data,folder:'evidence-W17-'+'b'.repeat(16),names:[...审批.截图,...交付.截图,...截图],file:'T13-read.json'}
}

/** 用既有同版双仓夹具核对原生计时。独立观察应包含业务客户端调用，不可把队列落账的间隔当成客户端总时长。 */
function reviewTiming(t){
  const base=fixture(t,'r8').result
  const {report}=ownership('test_001',base.原件.构建)
  const steps=['空会话核验1','空会话核验2','二版独立复核']
  const 复核计时=steps.map((环节,i)=>({环节,毫秒:1200+i*10,实报Token:report.交接.复核用量[i],费用:null}))
  return {...base,场景:'w20-review-time',结果:{...report,复核计时,首次正文观察毫秒:889,复核观察总毫秒:1221}}
}

test('第八候选复核计时只列原三次，原交付校验与真实图数不变',t=>{
  const row=reviewTiming(t)
  validate(row,row.原件)
  const summary=origins(row)
  assert.deepEqual(summary.Antigravity,{有量:3,实报:6,未知:0})
  assert.deepEqual(summary.Codex,{有量:1,实报:50,未知:0})
  // 开发与复核计量不能重复。登录挑战仍入账，首帧时间和本机两次启动不增加任何传输。
  assert.equal(summary.来源,'真实传输')
  assert.equal(groups('',row,true)[0].names.length,11)
  const rounded=structuredClone(row)
  rounded.结果.复核观察总毫秒=1219
  validate(rounded,rounded.原件)
})

test('复核计时拒绝漏报、错序、覆盖未知、冒用历史、同号换答和落账时长冒充原生耗时',t=>{
  const row=reviewTiming(t)
  const broken=[
    data=>data.复核计时.pop(),data=>data.复核计时.reverse(),data=>data.复核计时[0].费用=0,
    data=>data.复核计时[1].实报Token++,data=>data.复核计时[2].毫秒=null,
    data=>data.复核观察总毫秒=2,data=>data.首次正文观察毫秒=-1,data=>data.首次正文观察毫秒=1222,
    data=>data.归属.原生续接=true,data=>data.复核计时[2].原号='不得保留',data=>data.交接.交付.二版.先提交后验收=false
  ]
  // 每次只改一处，防止非本项的错误先阻断而掩盖计量问题。原场景与新计时也不能相互改名。
  for(const change of broken){
    const copy=structuredClone(row)
    change(copy.结果)
    assert.throws(()=>validate(copy,copy.原件))
    assert.throws(()=>origins(copy))
  }
  assert.throws(()=>validate({...row,场景:'w20-ownership'},row.原件))
  assert.throws(()=>validate({...row,实际外发模式:false},row.原件))
  assert.throws(()=>origins({...row,原件:{...row.原件,starts:1}}))
  assert.throws(()=>origins({...row,原件:{...row.原件,安装:{产品:'Bandi W20 Candidate 7'}}}))
})

/** 只生成一库一启的合成组合五，先四验一答再确认第二单，最后一次同窗重载不得产生任何新计量。 */
function ruleOrder(){
  const 实传=Array.from('VVVVQVVVVQ',(op,i)=>({用途:op==='V'?'verify':'ask',请求字节:51+i,
    响应字节:83+i,耗时毫秒:13+i,实报Token:33+i,费用:null}))
  const 截图=['组合五-核对两项-1440.png','组合五-本次答复-1280.png','组合五-下次答复-1024.png']
  const report={操作:'脚本代点',来源:'真实第三方 Codex',主窗新增:0,项目规则分钟:10,本次分钟:5,后续分钟:10,
    后续引用:'本机核对后逐字选用',步骤引擎:['Codex','Codex'],任职默认:'Codex',独立已确认计划:2,项目调度:2,
    独立核验次数:8,本题答复:2,自动补发:0,截图,实传}
  // 主报告只含最终数，两次计划确认时点另由旁证保存。摘要必须对照本例实际十行重新计算。
  const data={候选:8,场景:rule,操作:report.操作,来源:report.来源,计量摘要:ruleOrderDigest(实传),
    已确认计划:[1,1,2,2,2],已签收答复:[0,1,1,2,2],实传累计:[0,5,5,10,10],首单签收后再拟定:true,
    首单结算早于第二单确认:true,同一任职规则分钟:10,显式逐字选用:1,本次例外分钟:5,后续分钟:10,
    确认前规则对照:2,输入答复逐字回查:2,同窗重载:1,重载新增计量:0,重载残留草稿:0}
  return {report,data,folder:'shots',names:截图,file:'rule-order-proof.json'}
}

/** 按本批测试夹具独占写入临时运行根，模拟 Windows 原件换行。只有实装主归档通过后才能另存旁证。 */
function sample(t,mode,alias){
  const f=fixture(t,'r8'),batch='test_001',root=dirname(dirname(dirname(f.base)))
  const item=mode===doc?document():mode===rule?ruleOrder():ownership(alias??batch,f.result.原件.构建)
  if(mode===rule)f.result.原件.starts=1
  const report={...f.result,场景:mode,结果:item.report}
  const folder=f.prepare(batch,report),shots=join(folder,item.folder)
  mkdirSync(shots)
  for(const name of item.names)writeFileSync(join(shots,name),blank.get(Number(name.slice(-8,-4))),{flag:'wx'})
  // 驱动写入 LF 原候选和旁证，Python 按 Windows 文本约定落 CRLF 主报告。
  const source=join(folder,item.file),output=join(f.base,item.file)
  writeFileSync(join(folder,'candidate.json'),safeJson(report.原件))
  writeFileSync(join(folder,'result.json'),safeJson(report).replaceAll('\n','\r\n'))
  writeFileSync(source,safeJson(item.data),{flag:'wx'})
  const run=(op,choice=mode,pin=f.pin)=>sideProof([op,choice,batch],root,pin)
  return {...item,source,output,folder,shots,run,batch,main:f.output,pin:f.pin,publish:()=>f.run([save,batch])}
}

for(const mode of [doc,owner,rule])test(mode+' 必须先归档主报告，旁证独立保存一次，撤掉运行目录后仍完整复查',t=>{
  const h=sample(t,mode)
  assert.throws(()=>h.run(save),/SIDE_/)
  assert.ok(!existsSync(h.output))
  h.publish()
  const files=readdirSync(h.main)
  // 只读预览不能落新证或替代首次保存。旧版只读入口也不能认领新旁证。
  assert.equal(h.run(preview),h.batch)
  assert.equal(existsSync(h.output),false)
  assert.throws(()=>h.run('--check-r7'),/SIDE_/)
  assert.throws(()=>h.run(save,mode===doc?owner:doc),/SIDE_CANDIDATE/)
  assert.throws(()=>h.run(save,mode,{...h.pin,manifest:'1'.repeat(64)}),/SIDE_CANDIDATE/)
  assert.equal(h.run(save),h.batch)
  const raw=readFileSync(h.output),saved=JSON.parse(raw)
  assert.equal(saved.候选,8)
  assert.deepEqual(saved.旁证,h.data)
  assert.equal(saved.核验索引摘要,hash(readFileSync(join(h.main,'核验索引.json'))))
  assert.equal(saved.旁证摘要,hash(readFileSync(h.source)))
  assert.equal(saved.候选原件摘要,hash(readFileSync(join(h.folder,'candidate.json'))))
  assert.equal(saved.原结果摘要,hash(readFileSync(join(h.folder,'result.json'))))
  assert.equal(saved.归档结果摘要,hash(readFileSync(join(h.main,'result.json'))))
  // 首次保存后既不能覆盖，也不能污染原实装目录或依赖原机工作区。
  assert.throws(()=>h.run(save),/SIDE_EXISTS/)
  assert.deepEqual(readFileSync(h.output),raw)
  assert.deepEqual(readdirSync(h.main),files)
  renameSync(h.folder,h.folder+'-gone')
  assert.equal(h.run(preview),h.batch)
  assert.equal(h.run(check),h.batch)
  writeFileSync(h.output,safeJson({...saved,旁证摘要:'a'.repeat(64)}))
  assert.throws(()=>h.run(check),/SIDE_MISMATCH/)
  writeFileSync(h.output,raw)
  writeFileSync(join(h.main,h.names[0]),'虚构坏图')
  assert.throws(()=>h.run(check),/SIDE_/)
})

test('首存拒绝跨批复制六项布尔、未知字段及无摘要旧旁证',t=>{
  const h=sample(t,owner,'test_002')
  h.publish()
  assert.throws(()=>h.run(save),/SIDE_/)
  const data=ownership(h.batch,'c'.repeat(64)).data
  for(const change of [{当批摘要:undefined},{异任务拒绝:false},{私有字段:'虚构'}]){
    writeFileSync(h.source,safeJson({...data,...change}))
    assert.throws(()=>h.run(save),/SIDE_/)
  }
  assert.equal(existsSync(h.output),false)
})

test('组合五只按本批十笔计量复算，先拟两单、重载重发或伪造旧版时序不能保存',t=>{
  const h=sample(t,rule)
  h.publish()
  const other=structuredClone(h.report.实传)
  other[9].耗时毫秒++
  const stale=ruleOrderDigest(other)
  for(const change of [{候选:6},{场景:'rules'},{已确认计划:[2,2,2,2,2]},{首单签收后再拟定:false},
    {实传累计:[0,5,5,10,11]},{重载新增计量:1},{后续分钟:5},{计量摘要:stale},{额外字段:'虚构'}]){
    writeFileSync(h.source,safeJson({...h.data,...change}))
    assert.throws(()=>h.run(save),/SIDE_/)
    assert.equal(existsSync(h.output),false)
  }
  // 若有人同步重算伪造旁证的外层哈希，复查仍要对照主档十笔计量，不能仅按摘要形状接收。
  writeFileSync(h.source,safeJson(h.data))
  assert.equal(h.run(save),h.batch)
  const record=JSON.parse(readFileSync(h.output))
  record.旁证.计量摘要=stale
  record.旁证摘要=hash(safeJson(record.旁证))
  writeFileSync(h.output,safeJson(record))
  assert.throws(()=>h.run(check),/SIDE_/)
})

test('组合五的同窗重载不能冒充二次启动，第二批核验不能提前到首答之前',t=>{
  const h=sample(t,rule)
  h.publish()
  const path=join(h.main,'核验索引.json'),raw=readFileSync(path),index=JSON.parse(raw)
  index.原件.starts=2
  writeFileSync(path,safeJson(index))
  assert.throws(()=>h.run(save),/SIDE_CANDIDATE/)
  writeFileSync(path,raw)
  // 总数相同也必须是两组先核验后提问，防止将并发分组套作同窗先后对照。
  const result=join(h.main,'result.json'),report=JSON.parse(readFileSync(result))
  report.结果.实传[4].用途='verify'
  report.结果.实传[5].用途='ask'
  writeFileSync(result,safeJson(report))
  // 索引和临时原件也同步伪造，确保失败来自主档的用途顺序检查，而非文件在途中改变。
  const changed=readFileSync(result),tampered=JSON.parse(raw)
  Object.assign(tampered.清单.at(-1),{字节:changed.length,摘要:hash(changed)})
  writeFileSync(path,safeJson(tampered))
  writeFileSync(join(h.folder,'result.json'),safeJson(report).replaceAll('\n','\r\n'))
  assert.throws(()=>h.run(save),/SIDE_/)
  assert.equal(existsSync(h.output),false)
})

test('文档换计量、伪造环回、额外写入、重复键、候选变更、非原换行或夹带截图均不接收',t=>{
  const h=sample(t,doc)
  h.publish()
  for(const change of [{计量摘要:'f'.repeat(64)},{场景:'docdesk-full-local'},{反例写入:1},{候选:6},{候选:7}]){
    writeFileSync(h.source,safeJson({...h.data,...change}))
    assert.throws(()=>h.run(save),/SIDE_/)
  }
  writeFileSync(h.source,safeJson(h.data).replace('{','{"候选":8,'))
  assert.throws(()=>h.run(save),/SIDE_/)
  writeFileSync(h.source,safeJson(h.data))
  for(const name of ['candidate.json','result.json']){
    const file=join(h.folder,name),raw=readFileSync(file)
    writeFileSync(file,name==='candidate.json'?'{}':raw.toString().replaceAll('\r\n','\n'))
    assert.throws(()=>h.run(save),/SIDE_ORIGINAL/)
    writeFileSync(file,raw)
  }
  writeFileSync(join(h.shots,'其他.png'),'占位')
  assert.throws(()=>h.run(save),/SIDE_LIST/)
  assert.equal(existsSync(h.output),false)
})

test('只读核验拒绝硬链接，首存拒绝原件链接及目录重定向',t=>{
  const h=sample(t,owner)
  h.publish()
  const extra=join(h.folder,'占位')
  linkSync(h.source,extra)
  assert.throws(()=>h.run(save),/SIDE_/)
  unlinkSync(extra)
  // 只在同一个本次合成根内建立目录联接。绝不选用已有目录作为测试对象。
  const moved=h.folder+'-temp'
  renameSync(h.folder,moved)
  symlinkSync(moved,h.folder,'junction')
  assert.throws(()=>h.run(save),/SIDE_/)
  unlinkSync(h.folder)
  renameSync(moved,h.folder)
  h.run(save)
  linkSync(h.output,extra)
  assert.throws(()=>h.run(check),/SIDE_/)
})

test('仅第八候选可新存，限定版本、固定场景和唯一短号，不能把参数拼作文件名',()=>{
  for(const args of [['--check-r6',doc,'test_001'],['--save-r7',doc,'test_001'],['--preview-r7',doc,'test_001'],[save,doc,'../12345'],[save,'docdesk-full-local','test_001'],
    [save,'constructor','test_001'],[save,owner],[],[check,doc,'test_001','test_002'],[save,owner,['test_001']]])
    assert.throws(()=>sideProof(args),/SIDE_REQUEST/)
})
