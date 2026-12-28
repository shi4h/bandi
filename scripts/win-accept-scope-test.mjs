import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {linkSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {test} from 'node:test'
import {testArea} from './win-test-area.mjs'
import {preparePersonalFixture} from './live-window.mjs'
import {consumeAcceptance,consumeTrial,freshAcceptance,restrictTrialDialogs} from './win-trial-scope.mjs'

const windows={skip:process.platform!=='win32'}
const empty={canceled:true,filePaths:[]}
const directory={title:'选择虚构项目父目录',properties:['openDirectory','dontAddToRecent']}
const filters=[{name:'文本和表格',extensions:['md','txt','xlsx']}]
const pick={title:'选择本地资料（最多 8 份）',filters,properties:['openFile','multiSelections','dontAddToRecent']}
const source={title:'选择当时引用的原件，仅核对该版本和位置',filters,properties:['openFile','dontAddToRecent']}

/** 仅构造当前控制器接受的随机通道格式，不创建管道、服务或子进程。 */
function channel() {
  return randomBytes(24).toString('hex')+'.'+randomBytes(24).toString('hex')
}

/** 与旧试用夹具共用物理身份约束。只允许本例的新临时根，目录被同名替换时不能释放新对象。 */
function rootIdentity(root) {
  const stat=lstatSync(root,{bigint:true})
  assert.ok(stat.isDirectory()&&realpathSync.native(root)===root&&dirname(root)===realpathSync.native(tmpdir()))
  assert.match(basename(root),/^bandi-org-[a-z0-9]{6}$/i)
  return [stat.dev,stat.ino,stat.birthtimeNs]
}

/** 用例 t 只走无工具的正式签发入口，不创建 Git 检出或实际库。清理限于该次新建且身份未变的目录。 */
function sample(t,mode='base') {
  assert.ok(['base','p0','p1','p2','p4'].includes(mode))
  const trial=freshAcceptance({mode,channel:channel()})
  const {root}=trial,original=rootIdentity(root)
  t.after(()=>{
    // 所有重命名、目录联接及硬链接都在本例根内，不接收调用方指定的清理路径。
    assert.deepEqual(rootIdentity(root),original)
    rmSync(root,{recursive:true})
  })
  return trial
}

/** 只合并本次签发的随机号与夹具的最小环境，避免继承本机的用户配置。 */
function grant(trial) {
  return {...trial.env,...trial.authorize()}
}

/** 窗口就绪由本次新建的占位文件代表。只确认物理身份，禁止打开 SQLite 或触发恢复流程。 */
function opened(t) {
  const trial=sample(t)
  consumeAcceptance(grant(trial),trial.profile)
  writeFileSync(trial.database,'虚构原库',{flag:'wx'})
  trial.capture()
  return trial
}

test('用途互斥，错误并发档、非法通道和额外运行配置在造样前即拒绝',windows,()=>{
  for(const mode of ['trial','p3','base:bench','','P1'])
    assert.throws(()=>freshAcceptance({mode,channel:channel()}),/同窗宿主不符/)
  for(const input of ['',channel().slice(1),channel()+'.',channel().replace('.','-')])
    assert.throws(()=>freshAcceptance({mode:'base',channel:input}),/同窗宿主不符/)
  // 非双仓模式只允许固定空配置，不能通过另一个用途的配置进入模型入口。
  for(const runtime of [null,'','x'.repeat(8193),'{"sample":true}'])
    assert.throws(()=>freshAcceptance({mode:'p1',runtime,channel:channel()}),/同窗/)
})

for(const mode of ['base','p0','p1','p2','p4'])test(mode+' 首启只认原档、原通道和空配置，重复消费拒绝',windows,t=>{
  const trial=sample(t,mode),{profile,root,database}=trial
  assert.ok(trial.acceptance===mode&&!trial.git&&database===join(profile,'bandi-p3-review.sqlite'))
  assert.equal(readdirSync(profile).length,0)
  const env=grant(trial),key=env.BANDI_PROJECT_CHANNEL
  // 切换并发数和切换通道都会改变绑定，拒绝不能消耗这次正确的许可。
  const changed=key.replace(/^[^:]+/,mode==='base'?'p0':'base')
  for(const update of [{BANDI_PROJECT_CHANNEL:changed},{BANDI_PROJECT_CHANNEL:mode+':'+channel()},
    {BANDI_CODEX_RUNTIME:'{"sample":true}'},{BANDI_WORKBENCH_GIT:'虚构工具'},
    {BANDI_PROJECT_CHANNEL:key.replace(/^[^:]+/,'bench'),BANDI_WORKBENCH_GIT:'虚构工具'}])
    assert.throws(()=>consumeAcceptance({...env,...update},profile),/同窗|许可无效/)
  const scope=consumeAcceptance(env,profile)
  assert.ok(scope.root===root&&scope.acceptance===mode&&scope.database===database&&scope.sample===trial.sample)
  // 服务只拿到本轮工作位置和用途，不接收签发号、通道、Git 或配置原文。
  assert.deepEqual(Object.keys(scope).sort(),['acceptance','database','profile','root','sample'])
  assert.throws(()=>consumeAcceptance(env,profile),/许可无效/)
  assert.throws(()=>trial.capture(),/原库未核实/)
})

test('P2 与同版许可双向隔离，其他新根的随机号、错误位置、伪造号码均不得使用',windows,t=>{
  const old=testArea(t,'trial'),trial=sample(t),other=sample(t)
  const env=grant(trial),legacy=grant(old)
  assert.throws(()=>consumeTrial(env,trial.profile),/许可无效/)
  // 旧票据即使补齐所有同版环境字段，也没有同版交付库的启动权。
  const candidate={...legacy,BANDI_PROJECT_CHANNEL:env.BANDI_PROJECT_CHANNEL,BANDI_WORKBENCH_GIT:'',BANDI_CODEX_RUNTIME:'{}'}
  assert.throws(()=>consumeAcceptance(candidate,old.profile),/许可无效/)
  assert.throws(()=>consumeAcceptance({...env,PATH:other.root},trial.profile),/环境不匹配/)
  assert.throws(()=>consumeAcceptance(env,other.profile),/环境不匹配/)
  for(const nonce of [undefined,'0'.repeat(48),legacy.BANDI_W19_TRIAL,grant(other).BANDI_W19_TRIAL])
    assert.throws(()=>consumeAcceptance({...env,BANDI_W19_TRIAL:nonce},trial.profile),/缺少本次试验许可|许可无效/)
  // 各自原始许可仍能正常使用，排除“全部拒绝”掩盖通道判断失效。
  assert.ok(consumeTrial(legacy,old.profile).database===old.database)
  assert.ok(consumeAcceptance(env,trial.profile).database===trial.database)
})

test('重开须为已消费并确认的原库，每个号只消费一次，伪造已消费标记不会通过确认',windows,t=>{
  const trial=opened(t),env=grant(trial)
  assert.throws(()=>trial.authorize(),/尚未确认/)
  // 未消费时还没有改名后的标记目录，不能提前确认，也不能影响随后这一次有效消费。
  assert.throws(()=>trial.capture(),/试验目录形态异常/)
  const scope=consumeAcceptance(env,trial.profile)
  assert.ok(scope.database===trial.database)
  trial.capture()
  // 同库重开也不能复用第一份重开号；下一次以空目录伪造已消费标记仍然形态相同，身份却不匹配。
  const next=grant(trial)
  assert.ok(env.BANDI_W19_TRIAL!==next.BANDI_W19_TRIAL)
  assert.throws(()=>consumeAcceptance(env,trial.profile),/许可无效/)
  const marker=readdirSync(trial.root).find(name=>/^\.w19-[a-f0-9]{64}$/.test(name))
  assert.ok(marker)
  mkdirSync(join(trial.root,marker+'.used'))
  assert.throws(()=>trial.capture(),/启动凭据不符/)
  assert.throws(()=>consumeAcceptance(next,trial.profile),/许可无效/)
})

test('首次签发前有旧件、签发后填入同名交付库或残留恢复文件都不得进入业务处理',windows,t=>{
  const occupied=sample(t)
  writeFileSync(join(occupied.profile,'bandi-p2.sqlite'),'旧格式占位',{flag:'wx'})
  assert.throws(()=>occupied.authorize(),/非空/)
  for(const suffix of ['','-wal','-shm','-journal']) {
    const trial=sample(t),env=grant(trial),file=trial.database+suffix
    // 只写占位文字，拒绝后不能改写、清理或迁移预置内容。
    writeFileSync(file,'本例占位',{flag:'wx'})
    assert.throws(()=>consumeAcceptance(env,trial.profile),/许可无效|附属文件/)
    assert.equal(readFileSync(file,'utf8'),'本例占位')
  }
})

test('重开前、消费前和确认前更换等字节原库或虚构目录均失效，硬链接也不能借用原件',windows,t=>{
  for(const stage of ['授权前','消费前','确认前'])for(const folder of [false,true]) {
    const trial=opened(t),{database,profile}=trial
    const env=stage==='授权前'?undefined:grant(trial)
    if(stage==='确认前')consumeAcceptance(env,profile)
    // 在原根内保留旧对象，再放同名、同内容的新对象，确保核实的是物理身份。
    const file=folder?join(trial.sample,'服务'):database
    renameSync(file,join(trial.root,'原件留存'))
    if(folder)mkdirSync(file)
    else writeFileSync(file,'虚构原库',{flag:'wx'})
    // 每个阶段只调用一次下一步，不能换号或重建后再次尝试。
    if(stage==='授权前')assert.throws(()=>trial.authorize(),/已替换/)
    if(stage==='消费前')assert.throws(()=>consumeAcceptance(env,profile),/许可无效/)
    if(stage==='确认前')assert.throws(()=>trial.capture(),/启动凭据不符|原库未核实/)
  }
  const linked=opened(t)
  linkSync(linked.database,join(linked.root,'虚构别名'))
  assert.throws(()=>linked.authorize(),/库形态/)
})

/** 单测只模拟已完成消费后的选框入参。双仓选框不需要初始化 Git，也不能向应用或服务签发双仓启动许可。 */
function dialogs(t,mode='bench') {
  const trial=sample(t),scope=consumeAcceptance(grant(trial),trial.profile)
  const fail=()=>assert.fail('不能调用原生选框')
  const dialog={showOpenDialog:fail,showSaveDialog:fail,showOpenDialogSync:fail,showSaveDialogSync:fail}
  restrictTrialDialogs(dialog,{...scope,acceptance:mode})
  // 真实选区在启动之后才创建。只给虚构固定文件，不允许测试传入外部目录。
  const folder=join(trial.root,'personal-question'),file=join(folder,'灯会清单.md')
  const choose=options=>dialog.showOpenDialog({},options)
  return {trial,dialog,folder,file,choose}
}

test('四个选框入口均须锁定，基础及并发即使存在同名选段也只能选虚构项目父目录',windows,async t=>{
  for(const mode of ['base','p0','p1','p2','p4']) {
    const {trial,dialog,folder,file,choose}=dialogs(t,mode)
    mkdirSync(folder)
    writeFileSync(file,'虚构灯会',{flag:'wx'})
    const reply=await choose(directory)
    assert.ok(!reply.canceled&&reply.filePaths.length===1&&reply.filePaths[0]===trial.sample)
    // 后置替换、同步入口和另存均不能绕过用途隔离。
    for(const name of Object.keys(dialog)) {
      assert.throws(()=>{dialog[name]=()=>{}},TypeError)
      assert.throws(()=>Object.defineProperty(dialog,name,{configurable:true}),TypeError)
    }
    for(const options of [pick,source])assert.ok((await choose(options)).canceled)
    assert.deepEqual(await dialog.showSaveDialog({},pick),{canceled:true})
    assert.equal(dialog.showOpenDialogSync({},directory),undefined)
    assert.equal(dialog.showSaveDialogSync({},pick),undefined)
  }
})

test('双仓只认实际单窗选段和出处请求，缺少记录保护、错标题、错类型或混入文件夹均取消',windows,async t=>{
  const {choose,folder,file}=dialogs(t)
  assert.deepEqual(await choose(pick),empty)
  mkdirSync(folder)
  writeFileSync(file,'虚构灯会',{flag:'wx'})
  // 同一句标题也不允许请求额外路径、多种过滤器或隐式写入最近记录。
  const bad=[source,{...pick,title:'重选本次任务引用的全部原件'},{...pick,properties:['openFile','multiSelections']},
    {...pick,filters:[...filters,...filters]},{...pick,properties:'openFile'},
    {...pick,filters:[{name:'文本和表格',extensions:['md']}]},{...source,properties:pick.properties},
    {...pick,properties:['openFile','openDirectory','dontAddToRecent']}]
  for(const options of bad)assert.ok((await choose(options)).canceled)
  // 初选、历史回查和重复查看必须返回同一份已核实文件，不得重新打开系统选择框。
  for(const options of [pick,source,source]) {
    const answer=await choose(options)
    assert.ok(!answer.canceled&&answer.filePaths.length===1&&answer.filePaths[0]===file)
  }
})

test('实装手动入口预置当批两段，不能重复生成、借用其他位置或带改写后的原件重开',windows,async t=>{
  const {trial,file,choose}=dialogs(t)
  assert.throws(()=>preparePersonalFixture(trial.profile))
  const check=preparePersonalFixture(trial.root)
  assert.doesNotThrow(check)
  // 第 1 段专作排除对照，选第 2 段才有两笔虚构数量，选框不能另开系统位置。
  assert.match(readFileSync(file,'utf8'),/^未选站点 X[a-f0-9]+，独立统计。\n\n虚构灯会站点 L[A-F0-9]+，上午收到 \d+ 箱灯具，下午又收到 \d+ 箱。$/)
  assert.deepEqual(await choose(pick),{canceled:false,filePaths:[file]})
  assert.throws(()=>preparePersonalFixture(trial.root))
  // 即使还保持原文件号，内容已变化也不能沿用旧的手动重开约束。
  writeFileSync(file,'本例改写')
  assert.throws(check)
})

for(const change of ['同名新原件','同名新目录','硬链接','目录联接','项目目录替换'])
  test('选段回查拒绝'+change,windows,async t=>{
    const {trial,folder,file,choose}=dialogs(t)
    mkdirSync(folder)
    writeFileSync(file,'虚构灯会',{flag:'wx'})
    assert.ok(!(await choose(pick)).canceled)
    // 所有替身与原件均在本轮临时根内。联接仍指向原目录，不能因内容相同误判安全。
    const saved=join(trial.root,'本例原件')
    if(change==='硬链接')linkSync(file,saved)
    else if(change==='同名新原件') {
      renameSync(file,saved)
      writeFileSync(file,'虚构灯会',{flag:'wx'})
    } else if(change==='项目目录替换') {
      // 独立资料目录未动，但项目范围已变化，之前的选框限制也须一起失效。
      const front=join(trial.sample,'小程序')
      renameSync(front,saved)
      mkdirSync(front)
      assert.ok((await choose(directory)).canceled)
    } else {
      renameSync(folder,saved)
      if(change==='目录联接')symlinkSync(saved,folder,'junction')
      else {
        // 保留同一文件身份，只更换父目录，排除仅靠文件号就接受重建目录的情况。
        mkdirSync(folder)
        renameSync(join(saved,'灯会清单.md'),file)
      }
    }
    const reply=await choose(source)
    assert.ok(reply.canceled&&reply.filePaths.length===0)
    // 即使重新点击初选，也不能让已替换件借先前的选择改写约束。
    assert.ok((await choose(pick)).canceled)
  })
