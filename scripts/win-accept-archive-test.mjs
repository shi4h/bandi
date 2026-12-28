import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {closeSync,copyFileSync,existsSync,fstatSync,linkSync,lstatSync,mkdirSync,openSync,readdirSync,readFileSync,
  readSync,realpathSync,symlinkSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {crc32,deflateSync} from 'node:zlib'
import {archive,validateReport} from './win-accept-archive.mjs'
import {inventory} from './win-accept-index.mjs'
import {testArea} from './win-test-area.mjs'

const evidence=join(dirname(dirname(fileURLToPath(import.meta.url))),'docs','evidence')
const msi='p4-win-msi-accept-checked',state='p4-win-accept-state'
const registration=JSON.parse(readFileSync(join(evidence,state,'安装核对.json'),'utf8'))
const currentBuild=JSON.parse(readFileSync(join(evidence,msi,'静态核验.json'),'utf8')).构建.sha256
const batch='test_001',record=['--record','a08-stop',batch],images=['同库重开-1280.png','停止提议-1280.png','项目进度-1280.png']

/** 只用已有脱敏静态信息填入实装身份，时间、计数及回执均为内存占位，不读本机登记或实际运行目录。 */
function report() {
  return {时间:'2026-12-28T12:34:56.222222+00:00',场景:'stop',实际外发模式:true,
    原件:{来源:'当前用户实装',安装:structuredClone(registration.实装),包:registration.包,清单:registration.清单,
      构建:currentBuild,profiles:1,starts:2,原件复核:true},结果:{来源:'真实中转',实收字节:32,重开待核实:1,占用保留:true}}
}

/** 按类型和数据重算 CRC，即使伪造的颜色配置也应先通过结构校验，确保测试触及内容限制。 */
function block(name,bytes) {
  const chunk=Buffer.alloc(12+bytes.length)
  chunk.writeUInt32BE(bytes.length)
  chunk.write(name,4)
  bytes.copy(chunk,8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4)
  return chunk
}

/** 在内存造 RGB 纯色占位 PNG。反例可单独改变图头、像素分块或前后附块，避免误以 CRC 拒绝代替内容检查。 */
function picture({width=1280,before=[],after=[],format=[8,2,0,0,0],streams}={}) {
  const header=Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(900,4)
  header.set(format,8)
  // 对齐本批 RGB 颜色配置。每像素三字节，每行一个滤波标志，全部用零填充，不使用实际屏幕像素。
  const pixels=streams??[deflateSync(Buffer.alloc((width*3+1)*900))]
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),block('IHDR',header),...before,
    ...pixels.map(bytes=>block('IDAT',bytes)),...after,block('IEND',Buffer.alloc(0))])
}

/** 只读已归档图片中紧跟 IHDR 的固定 RGB 配置，核对物理原件和已登记摘要，绝不读取像素或任意扩展块。 */
function colorProfile() {
  const path=join(evidence,'p4-win-accept','a05-basic','实窗包-中文草稿-1440.png')
  const original=lstatSync(path,{bigint:true})
  assert.ok(original.isFile()&&original.nlink===1n&&realpathSync.native(path)===path)
  const fd=openSync(path,'r')
  try {
    const same=stat=>['dev','ino','birthtimeNs','mtimeNs','size','nlink'].every(key=>stat[key]===original[key])
    assert.ok(same(fstatSync(fd,{bigint:true})))
    // PNG 签名加首块固定占 33 字节。仅在下一个块的类型、长度均匹配时读取固定的配置片段。
    const head=Buffer.alloc(8),profile=Buffer.alloc(295)
    assert.equal(readSync(fd,head,0,head.length,33),head.length)
    assert.equal(head.toString('latin1',4),'iCCP')
    assert.equal(head.readUInt32BE(0),profile.length)
    assert.equal(readSync(fd,profile,0,profile.length,41),profile.length)
    // 只将原始配置送到新根的合成图。错误时不输出片段或路径，也不能从其他实窗回退取样。
    assert.ok(same(fstatSync(fd,{bigint:true}))&&same(lstatSync(path,{bigint:true})))
    assert.equal(createHash('sha256').update(profile).digest('hex'),'f4decb3af0e2fbac21d7309677985ead8fabc9998bda2f134f1b7f81e04a6d0d')
    return profile
  }finally{closeSync(fd)}
}

/** 在测试专属空根模拟仓库布局。注入的目标路径始终位于临时根，绝不在真实证据目录执行写入。 */
function fixture(t) {
  const {root}=testArea(t,'win-report'),local=join(root,'docs','evidence')
  const source=join(root,'release','bandi-accept-'+batch),shots=join(source,'workbench')
  const output=join(local,'p4-win-accept'),result=join(source,'result.json')
  for(const file of [join(state,'安装核对.json'),join(msi,'静态核验.json'),join(msi,'manifest.json')]){
    mkdirSync(dirname(join(local,file)),{recursive:true})
    copyFileSync(join(evidence,file),join(local,file))
  }
  // 测试样本均为自己新建的普通文件。额外文件不得被移动、枚举入结果或覆盖。
  mkdirSync(shots,{recursive:true})
  writeFileSync(result,JSON.stringify(report()),{flag:'wx'})
  const bytes=picture()
  for(const name of [...images,'其他.png'])writeFileSync(join(shots,name),bytes,{flag:'wx'})
  return {root,local,source,shots,output,result,run:args=>archive(args,root)}
}

test('只收白名单三图与标准报告，归档后验证独立于原临时输入，重写拒绝',t=>{
  const {run,output,result}=fixture(t)
  assert.equal(run(record),1)
  const target=join(output,'a08-stop')
  assert.deepEqual(readdirSync(target).sort(),[...images,'result.json'].sort())
  assert.deepEqual(JSON.parse(readFileSync(join(target,'result.json'),'utf8')),report())
  // 二次归档不能覆盖首次已成功的原件。复查时不依赖 release 下的输入文件。
  assert.throws(()=>run(record))
  writeFileSync(result,'{}')
  assert.equal(run(['--check']),1)
  assert.equal(run(['--check','a08-stop']),1)
  writeFileSync(join(target,'额外.txt'),'虚构')
  assert.throws(()=>run(['--check']))
})

test('单批可复查也不能当作全套，完整检查不能由参数缩小范围',t=>{
  const {run,local}=fixture(t)
  assert.equal(run(record),1)
  assert.equal(run(['--check']),1)
  for(const op of ['--full','--index']){
    assert.throws(()=>run([op]),/缺少本轮指定场景/)
    assert.throws(()=>run([op,'a08-stop']),/归档参数不符/)
  }
  assert.equal(existsSync(join(local,state,'归档索引.json')),false)
})

test('索引分开输入树与实装，停在半途只记一次未知，重载重复用量和本机补测不另计',()=>{
  // 仅验证汇总，不把合成数据交给正式文件写入或认证入口。
  const files=new Map([['result.json',Buffer.from('{}')],['对照图.png',Buffer.from('样例')]])
  const rows=[{slug:'a08-stop',report:report(),files},{slug:'a07-native',report:pair(),files}]
  const delivery=report()
  delivery.场景='verify'
  delivery.结果={开发用量:30,个人验证及实答用量:[1,2,3,4,5],复核用量:[10,20,30],同窗个人问答:{tokens:[1,2,3,4,5]}}
  rows.push({slug:'a06-verify',report:delivery,files})
  // 相同计量分属独立来源。离线组即使有工作卡和占位字段也不计入真实请求。
  const stage=pair()
  stage.原件.来源='安装输入树'
  rows.push({slug:'a02-two',report:stage,files},{slug:'a02-command',report:{...stage,实际外发模式:false},files})
  const original=JSON.parse(inventory(rows,[]))
  assert.deepEqual(original.合计.当前用户实装,{报告:3,截图:3,新库:3,启动:5,Codex请求:9,Codex已知Token:285,
    Codex用量未知次数:1,Antigravity请求:3,Antigravity已知Token:60})
  assert.equal(original.合计.安装输入树.Codex请求,2)
  assert.equal(original.合计.安装输入树.Codex已知Token,240)
  // 即使同名且字节长度相同，图片被调换也应反映在索引。
  files.set('对照图.png',Buffer.from('另例'))
  assert.notDeepEqual(original.文件SHA256,JSON.parse(inventory(rows,[])).文件SHA256)
})

test('全套可在隔离根重建索引，换同尺寸合法图或借其他轮的关窗计数均拒绝',t=>{
  // 先在仓内只读核实原件，复制对象限已通过白名单的两层扁平目录，测试只在临时根更改副本。
  assert.equal(archive(['--full']),26)
  const {run,local,output}=fixture(t)
  const index=join(state,'归档索引.json'),folder='p4-win-accept'
  const list=JSON.parse(readFileSync(join(evidence,index),'utf8')).文件SHA256
  assert.equal(Object.keys(list).length,94)
  for(const name of Object.keys(list)){
    // 再限制文件名、层数与扩展名。绝不把索引中的任意路径作为文件系统写入目标。
    assert.match(name,/^(p4-win-accept\/a\d\d-[a-z0-9-]+|p4-win-accept-state|p4-win-msi-accept-checked)\/[\w\u4e00-\u9fff-]+\.(png|json)$/)
    const target=join(local,name)
    if(existsSync(target))continue
    mkdirSync(dirname(target),{recursive:true})
    copyFileSync(join(evidence,name),target)
  }
  assert.equal(output,join(local,folder))
  assert.equal(run(['--index']),26)
  assert.ok(readFileSync(join(local,index)).equals(readFileSync(join(evidence,index))))
  assert.throws(()=>run(['--index']))
  assert.equal(run(['--full']),26)
  // 分批结构仍合法，整套复核必须能识别图片内容已变。图片控制在测试副本内。
  const stop=join(output,'a08-stop')
  copyFileSync(join(stop,'停止提议-1280.png'),join(stop,'同库重开-1280.png'))
  assert.equal(run(['--check','a08-stop']),1)
  assert.throws(()=>run(['--full']),/实际原件与索引不符/)
  // 即使图片摘要还没核对，关窗计数也须与原始输入报告完整对应。
  const file=join(local,state,'选词后复查.json')
  const drafts=JSON.parse(readFileSync(file,'utf8'))
  drafts.两组[1].报告SHA256=drafts.两组[0].报告SHA256
  writeFileSync(file,JSON.stringify(drafts))
  assert.throws(()=>run(['--full']),/关窗后的选词和原项不符/)
})

test('场景、后缀和参数不可决定文件位置，重复键和身份附加字段在创建目标前即拒绝',t=>{
  const {run,output,result}=fixture(t)
  for(const args of [['--record','../a08-stop',batch],['--record','a08-stop','../abcde'],[...record,'--replace'],['--record'],[]])
    assert.throws(()=>run(args))
  const text=JSON.stringify(report())
  writeFileSync(result,'{"实际外发模式":false,'+text.slice(1))
  assert.throws(()=>run(record))
  // 未认领的附加字段即使不命中通用认证关键词，也不得进入正式报告。
  const extra=report()
  extra.结果.原题='虚构原题'
  writeFileSync(result,JSON.stringify(extra))
  assert.throws(()=>run(record))
  assert.equal(existsSync(output),false)
})

test('只接受本轮组件和核实的安装原件，不借用同名包、其他用途或错误的启动次数',t=>{
  const {run,local}=fixture(t)
  for(const change of [row=>row.原件.安装.组件标记--,row=>row.原件.构建='0'.repeat(64),row=>row.原件.清单='1'.repeat(64),
    row=>row.原件.包='2'.repeat(64),row=>row.原件.starts--,row=>row.原件.原件复核=false,row=>row.结果.占用保留=false]){
    const item=report()
    change(item)
    assert.throws(()=>validateReport('a08-stop',item))
  }
  // 固定摘要不能代替复验清单本身的字节。
  writeFileSync(join(local,msi,'manifest.json'),'{}')
  assert.throws(()=>run(record))
})

test('报告硬链接、同名截图目录联接均不能通过物理身份核实',t=>{
  const first=fixture(t)
  linkSync(first.result,join(first.root,'副本'))
  assert.throws(()=>first.run(record))
  const second=fixture(t)
  // 另起一个批次目录，用本例同一新根下的另一批截图做联接，不能把重定向当成本批次的图。
  const swapped=join(second.root,'release','bandi-accept-test_002')
  mkdirSync(swapped)
  symlinkSync(second.shots,join(swapped,'workbench'),'junction')
  copyFileSync(second.result,join(swapped,'result.json'))
  assert.throws(()=>second.run(['--record','a08-stop','test_002']))
  assert.equal(existsSync(second.output),false)
})

test('尺寸不符、图片附加正文、校验损坏和拼接数据均在归档前拒绝',t=>{
  const {shots,run,output}=fixture(t)
  const corrupt=picture()
  corrupt[corrupt.length-16]^=1
  const comment=block('tEXt',Buffer.from('note\0unapproved'))
  for(const bytes of [picture({width:1024}),picture({before:[comment]}),corrupt,Buffer.concat([picture(),Buffer.from('附加')])]){
    writeFileSync(join(shots,images[0]),bytes)
    assert.throws(()=>run(record))
    assert.equal(existsSync(output),false)
  }
})

test('固定 iCCP 只允许出现一次且须在像素之前，拒绝伪造、截短和重复色块',t=>{
  const {shots,run,output}=fixture(t)
  const file=join(shots,images[0]),profile=colorProfile(),original=block('iCCP',profile)
  const forged=Buffer.from(profile)
  forged[forged.length-1]^=1
  // 修改原配置一字节并重算 CRC，不能只按长度或 PNG 校验码放行。同一份真配置重复出现也不能通过。
  for(const options of [{before:[block('iCCP',forged)]},{before:[block('iCCP',profile.subarray(1))]},
    {before:[original,original]},{after:[original]}]){
    writeFileSync(file,picture(options))
    assert.throws(()=>run(record),/颜色配置/)
    assert.equal(existsSync(output),false)
  }
  // 最后验证单一原件确实可用，以免误将所有带色块的合法截图一起拒绝。
  writeFileSync(file,picture({before:[original]}))
  assert.equal(run(record),1)
  assert.equal(run(['--check']),1)
  // 归档后替换原件同样需要复查数据块，不能沿用写入时的判断。
  writeFileSync(join(output,'a08-stop',images[0]),picture({before:[block('iCCP',forged)]}))
  assert.throws(()=>run(['--check']),/颜色配置/)
})

test('固定图头拒绝不同位深、颜色类型、压缩、滤波及交错方法，不允许其他辅助块携带内容',t=>{
  const {shots,run,output}=fixture(t),file=join(shots,images[0])
  const streams=[deflateSync(Buffer.alloc((1280*3+1)*900))]
  // 保留相同宽高和正确 CRC。任一字段的改变都可能使原行长核对失去意义。
  for(const format of [[16,2,0,0,0],[8,6,0,0,0],[8,2,1,0,0],[8,2,0,1,0],[8,2,0,0,1]]){
    writeFileSync(file,picture({format,streams}))
    assert.throws(()=>run(record),/图头/)
  }
  // 旧实现只看类型，允许某些元数据块带入任意数据。即使块内容仅为一个正常色彩参数，也超出本批白名单。
  for(const name of ['sRGB','gAMA','cHRM','pHYs','PLTE','tRNS','sBIT','bKGD']){
    const extra=block(name,name==='sRGB'?Buffer.of(0):Buffer.from('虚构附注'))
    writeFileSync(file,picture({streams,before:[extra]}))
    assert.throws(()=>run(record),/非预期数据块/)
  }
  assert.equal(existsSync(output),false)
})

test('IDAT 只允许一个连续完整的压缩流，拒绝空块、截断、超量、尾随和额外压缩流',t=>{
  const {shots,run,output}=fixture(t),file=join(shots,images[0])
  const size=(1280*3+1)*900,packed=deflateSync(Buffer.alloc(size))
  const damaged=Buffer.from(packed)
  damaged[damaged.length-1]^=1
  // 每次均重算外层 CRC，包括内层压缩流校验失效、合法流但行长度不符、合法流附加零字节三种情况。
  for(const streams of [[Buffer.alloc(0),packed],[packed,Buffer.alloc(0)],[packed.subarray(0,-1)],[damaged],
    [deflateSync(Buffer.alloc(size-1))],[deflateSync(Buffer.alloc(size+1))],[Buffer.concat([packed,Buffer.of(0)])],
    [packed,Buffer.from('附带内容')],[packed,deflateSync(Buffer.from('第二段'))]]){
    writeFileSync(file,picture({streams}))
    assert.throws(()=>run(record),/压缩流|非预期数据块/)
    assert.equal(existsSync(output),false)
  }
  // 非空块切分可以发生在压缩头内部，不应拒绝已经证明完整的合法分块。
  writeFileSync(file,picture({streams:[packed.subarray(0,1),packed.subarray(1,-3),packed.subarray(-3)]}))
  assert.equal(run(record),1)
  assert.equal(run(['--check']),1)
})

test('逐行核对固定 RGB 结构，最后一行也不可使用未定义的滤波标志',t=>{
  const {shots,run,output}=fixture(t),file=join(shots,images[0])
  const stride=1280*3+1,rows=Buffer.alloc(stride*900)
  // 每一种合法滤波值都覆盖，普通像素允许高字节。只检查行首，不能错把色彩数据当成标志。
  for(let i=0;i<900;i++){
    rows[i*stride]=i%5
    rows[i*stride+1]=255
  }
  writeFileSync(file,picture({streams:[deflateSync(rows)]}))
  assert.equal(run(record),1)
  // 修改已归档图的末行，重新压缩并生成校验码，要求只读复验同样定位到行结构异常。
  rows[899*stride]=5
  writeFileSync(join(output,'a08-stop',images[0]),picture({streams:[deflateSync(rows)]}))
  assert.throws(()=>run(['--check']),/滤波标记/)
})

/** 合成最小零任务输入组，模拟 A09 所需的六次读回和空客户端状态，不启动程序或输入法。 */
function idle() {
  const row=report()
  row.场景='load'
  row.实际外发模式=false
  row.原件.starts=1
  const queue={tasks:0,capacity:0,occupied:0,matching:true,started:0,done:0,simulated:0}
  // 零组没有实传或本机客户端样本。只构造应用侧三类基本进程及输入原稿证据。
  const input={startMs:11,firstMs:2,keysMs:[2,1,1,1,1,1],readMs:7,savedMs:835,retained:true,focused:true,unsent:true,
    dirty:true,persisted:true,synthetic:true}
  const processes=['Browser','Tab','本地服务'].map(role=>({role,cpuPercent:0,workingSetKiB:1,peakKiB:2}))
  row.结果={window:{launchMs:991,extraWindows:0,running:queue,complete:queue,input,timing:[],samples:[{atMs:104,intervalMs:100,processes,valid:true}]},
    clients:{source:'idle',intervalMs:100,cores:4,samples:[],coverage:[],complete:null},clockBoundMs:1,
    transmission:{source:'idle',count:0,requests:0,peak:0,inFlightMs:0,overlapMs:0,lanes:[]}}
  return row
}

test('A09 档位绑定队列与输入事件，不能补记同步、借用旧组或重复测量',t=>{
  assert.doesNotThrow(()=>validateReport('a09-01-0',idle()))
  assert.throws(()=>validateReport('a09-02-1',idle()))
  for(const invalid of [{dirty:false},{persisted:false},{firstMs:1},{keysMs:[1,1,1,1,1,1]},{unsent:false}]){
    const row=idle()
    Object.assign(row.结果.window.input,invalid)
    assert.throws(()=>validateReport('a09-01-0',row))
  }
  // 同名输入和不同时间都不应改变测量内容相同这一事实，分批复查时仍按实测去重。
  const {source,result,run,output}=fixture(t)
  writeFileSync(result,JSON.stringify(idle()))
  writeFileSync(join(source,'只读回报-1280.png'),picture())
  assert.equal(run(['--record','a09-01-0',batch]),1)
  assert.throws(()=>run(['--record','a09-06-0',batch]))
  assert.equal(existsSync(join(output,'a09-06-0')),false)
  // 将一份不同的临时计时记录归档后，再替换成重复回执，复验也必须能发现。
  const other=idle()
  other.结果.window.launchMs++
  writeFileSync(result,JSON.stringify(other))
  assert.equal(run(['--record','a09-06-0',batch]),1)
  copyFileSync(join(output,'a09-01-0','result.json'),join(output,'a09-06-0','result.json'))
  assert.throws(()=>run(['--check']))
})

/** 内存构造双路结构用于验证字段契约。数字均为测试常量，不以模拟值进入任何档案。 */
function pair() {
  const row=idle(),{window,clients,transmission}=row.结果
  row.场景='ime'
  row.实际外发模式=true
  window.running={tasks:2,capacity:2,occupied:2,matching:true,started:2,done:0,simulated:0}
  window.complete={...window.running,occupied:0,done:2}
  // 双卡同屏和独立回报须与两笔真实计量一一对应，预编辑结果只留标志。
  window.input={预编辑开始:1,预编辑更新:3,预编辑结束:1,独立回报:2,Chromium合成:false,本人输入模式:true,
    同一原窗:true,原生焦点:true,原收件对象:true,预编辑保持:true,光标保持:true,双卡同屏:true,已同步:true,未发送:true,persisted:true,
    结束事件可信:false,最终输入可信:true,宽度:1280,高度:900}
  Object.assign(transmission,{source:'live',count:2,requests:2,peak:2,inFlightMs:400,overlapMs:300})
  Object.assign(clients,{source:'live',complete:true})
  for(const index of [0,1]){
    window.timing.push({index,queueMs:10,reservedMs:11,startedMs:15,answerMs:540,shownMs:550,visibleMs:10})
    transmission.lanes.push({index,startedMs:10,requestMs:20,permittedMs:22,releasedMs:25,barrierMs:3,sentMs:100,
      firstByteMs:400,receivedMs:500,endedMs:570,tokens:120,requestBytes:180,responseBytes:990})
    // 基线没有 CPU 差值，下一条有效样本形成共同在途间隔。
    clients.samples.push({index,atMs:200,workingSetKiB:2,peakKiB:3,intervalMs:null,cpuMs:null,cpuPercent:null},
      {index,atMs:300,workingSetKiB:2,peakKiB:3,intervalMs:100,cpuMs:0,cpuPercent:0})
    clients.coverage.push({index,samples:2,intervals:1,activeSamples:2,activeIntervals:1,sharedSamples:2,sharedIntervals:1,failures:[]})
  }
  return row
}

test('本人预编辑须回查新库，合成、重复路次、错误外发数均不能冒充本人模式',()=>{
  assert.doesNotThrow(()=>validateReport('a07-ime',pair()))
  for(const change of [r=>delete r.window.input.persisted,r=>r.window.input.Chromium合成=true,r=>r.window.input.独立回报--,
    r=>r.window.input.最终输入可信=false,r=>delete r.window.input.结束事件可信,r=>r.window.input.高度=0,
    r=>r.transmission.requests--,r=>r.transmission.lanes[1].index=0,r=>r.clients.coverage[0].sharedIntervals=0]){
    const item=pair()
    change(item.结果)
    assert.throws(()=>validateReport('a07-ime',item))
  }
})

test('系统按键代输须独立证明原面板和两次上屏，不能冒充本人或合成，也不能混入离线',()=>{
  const row=pair()
  row.场景='native'
  const input=row.结果.window.input
  input.本人输入模式=false
  input.Windows按键代输=true
  input.系统候选={输入法:'WeType',初始隐藏:true,原面板可见:true,简体中文前台:true,选词后隐藏:true,
    可见采样:80,上屏采样序号:[70,80],最大采样间隔毫秒:24}
  assert.doesNotThrow(()=>validateReport('a07-native',row))
  // 改写场景名、漏记观察器或丢失可信写入都不足以证明操作来源。
  for(const [slug,mode] of [['a07-ime','ime'],['a07-live-compose','compose-live'],['a07-native-offline','native-offline']])
    assert.throws(()=>validateReport(slug,{...row,场景:mode}))
  for(const change of [{本人输入模式:true},{Chromium合成:true},{Windows按键代输:false},{系统候选:null},
    {persisted:false},{最终输入可信:false},{原生焦点:false},{预编辑结束:2}]){
    const item=structuredClone(row)
    Object.assign(item.结果.window.input,change)
    assert.throws(()=>validateReport('a07-native',item))
  }
  // 重复、错序和早于许可的观测不能冒充两张完成卡；拒绝额外文字、未关闭或切窗后的状态。
  for(const change of [{上屏采样序号:[80,80]},{上屏采样序号:[2,80]},{上屏采样序号:[70,79]},{初始隐藏:false},
    {原面板可见:false},{简体中文前台:false},{选词后隐藏:false},{标题:'禁止保存'},{最大采样间隔毫秒:0}]){
    const item=structuredClone(row)
    Object.assign(item.结果.window.input.系统候选,change)
    assert.throws(()=>validateReport('a07-native',item))
  }
})

test('安装输入树只认可指定探针构建，旧版和本轮双路不能互相借用',()=>{
  const row=pair()
  row.场景='probe'
  row.原件={来源:'安装输入树',构建:currentBuild,profiles:1,starts:1,原件复核:true}
  row.结果.window.input={startMs:115,readMs:17,savedMs:878,synthetic:true}
  assert.doesNotThrow(()=>validateReport('a02-two',row))
  assert.throws(()=>validateReport('a02-four',row))
  // 仅替换构建摘要，测试要求更早探针与本轮交付明确区分。
  assert.throws(()=>validateReport('a02-first-two',row))
  row.原件.构建='21b3e05f1282dfc9dc58ca8ff219ca61f52cffe54bd35b465c0de1efec413be9'
  assert.doesNotThrow(()=>validateReport('a02-first-two',row))
  assert.throws(()=>validateReport('a02-two',row))
})
