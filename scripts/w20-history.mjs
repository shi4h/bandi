import assert from 'node:assert/strict'
import crypto,{randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {seal} from './w20-history-probe.mjs'

const names=['Mira','Orca','CLI']

/** 只按本批固定路径核实物理对象。已有目录联接、同名文件替换和硬链接都不能用来读取别的资料。 */
function identity(path,file=false) {
  const info=lstatSync(path,{bigint:true})
  assert.ok(info.ino>0n&&(file?info.isFile()&&info.nlink===1n:info.isDirectory()))
  assert.ok(realpathSync.native(path)===path)
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 仅接受当前 roots 角色的新交付库和 prepareFileSample 给出的三个文件，不探测历史存放位置。 */
function scope({root,profile,database,sample,paths,git}) {
  assert.ok(git===true&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&dirname(root)===realpathSync.native(tmpdir()))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite')&&sample===join(root,'商城研发'))
  assert.ok(paths.external===join(root,'外部历史'))
  const folders=names.map(name=>join(paths.external,name))
  assert.ok(isDeepStrictEqual(paths.histories,folders.map(folder=>join(folder,'旧记录.txt'))))
  // 整条链上的对象都在原位置才可继续。只检查隔离 PATH 中的已知固定命令，不查机器上安装了什么。
  const ids=[root,profile,sample,paths.external,...folders].map(dir=>identity(dir))
  // Windows 忽略大小写，隔离根的 Orca 虚构历史目录与无扩展名命令同名。普通目录不构成客户端，链接仍拒绝。
  for(const suffix of ['','.exe','.cmd','.bat','.com']){
    const entry=lstatSync(join(root,'orca'+suffix),{throwIfNoEntry:false})
    assert.ok(!entry||!suffix&&entry.isDirectory()&&!entry.isSymbolicLink())
  }
  return [...ids,identity(database,true)]
}

/** 每份虚构线程使用新编号，内容和身份都只在内存核对。时间戳不变不能推断没有读取过。 */
function compareFile(file,text) {
  const id=identity(file,true),created=lstatSync(file,{bigint:true})
  assert.ok(created.size===BigInt(Buffer.byteLength(text))&&readFileSync(file,'utf8')===text)
  // 只读比对本次原件和原字节。重建同名文件或把内容先改动再还原也须重新核对。
  return ()=>{
    assert.ok(identity(file,true)===id)
    const now=lstatSync(file,{bigint:true})
    assert.ok(now.size===created.size&&now.mtimeNs===created.mtimeNs&&readFileSync(file,'utf8')===text)
  }
}

/** 在已核实主进程里用只读连接查本产品的新库。只传回判断结果，不能把会话、文件名或标记交给页面和报告。 */
async function emptyHistory({app,root,profile,database},projects) {
  const verified=await app.evaluate(({app},{root,profile,database,projects})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)return false
    const isolated=['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','PATH','TEMP','TMP']
    if(!isolated.every(key=>process.env[key]===root))return false
    // 仅用于从无目录到已有目录的手选项目组，过程中不应出现任何回答、受理、资料导入或执行许可。
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1)return false
      const tables=['chat_history','chat_events','attempts','sources','org_grants','org_rules']
      // 任职回答只在有该能力的角色建表，不能借空表前提迁移既有演练库。
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='organization_answers'").get())
        tables.push('organization_answers')
      if(tables.some(table=>db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get()))return false
      const chats=db.prepare("SELECT count(*) n FROM chats WHERE title IN ('主会话','资料 Bot') AND body=''").get()
      // 项目及文件索引必须来自实际选择的两个项目，不能通过提前跳过全部操作取得空历史结论。
      return chats.n===2&&db.prepare('SELECT count(*) n FROM chats').get().n===2&&
        db.prepare("SELECT count(*) n FROM org_scopes WHERE kind='project'").get().n===projects&&
        db.prepare("SELECT count(*) n FROM org_posts WHERE draft<>''").get().n===0
    }finally{db.close()}
  },{root,profile,database,projects})
  assert.equal(verified,true)
}

/** 等待本批固定回执文件完全写入。链接、错名替换、越界内容及超时均属缺证，不能凭文件存在就认定通过。 */
async function receipt(path,token,check) {
  const until=performance.now()+5000
  while(performance.now()<until){
    check()
    const stat=lstatSync(path,{throwIfNoEntry:false})
    if(!stat||stat.size===0){await delay(35);continue}
    // 只取固定长度的本批签名，不输出实际内容及期望值，错误信息也不能含签名。
    assert.ok(stat.size===64)
    const id=identity(path,true)
    assert.ok(readFileSync(path,'utf8')===token&&identity(path,true)===id)
    return id
  }
  throw Error('历史观察回执未到')
}

/** 先验签启动时的正控，再用一次性随机挑战核实收尾。不同进程、目录、批次均不可以互用或重放回执。 */
async function observeProcess({root,profile},channel,role) {
  const dir=join(profile,'t13-'+role),ready=join(dir,'ready'),done=join(dir,'done'),request=join(dir,'request')
  const ids=()=>[identity(root),identity(profile),identity(dir)]
  const source=ids(),tag=seal(crypto,channel,role,source)
  const check=()=>assert.ok(isDeepStrictEqual(source,ids()))
  const first=await receipt(ready,tag('ready'),check)
  // 正常完成必须由控制器在全部实窗动作之后主动发起。事先放入的请求或完成标记即使大小相同也拒绝。
  function fresh(){
    check()
    assert.ok(!lstatSync(request,{throwIfNoEntry:false})&&!lstatSync(done,{throwIfNoEntry:false}))
  }
  fresh()
  return async()=>{
    fresh()
    const nonce=crypto.randomBytes(16).toString('hex')
    writeFileSync(request,nonce+tag('request',nonce),{flag:'wx'})
    const challenge=identity(request,true)
    // 收尾时仍须是同一个目录、原来的启动凭据和本次挑战，避免途中调包。
    await receipt(done,tag('done',nonce),check)
    assert.ok(identity(request,true)===challenge&&readFileSync(request,'utf8')===nonce+tag('request',nonce))
    assert.ok(first===await receipt(ready,tag('ready'),check))
  }
}

/** 仅从已核实的隔离角色调用。主进程看不到本地服务的项目枚举，两个进程均须独立交回开头和结束正控。 */
export async function observeHistory(ui,channel) {
  assert.ok(typeof channel==='string'&&/^[0-9a-f]{48}\.[0-9a-f]{48}$/.test(channel))
  const checks=await Promise.all(['main','service'].map(role=>observeProcess(ui,channel,role)))
  return async()=>{
    await Promise.all(checks.map(check=>check()))
    // 所有数字均为签名约定的判断；进程之外的系统读取、原生扩展和独立 Git 进程仍不可推断。
    return {主进程阳性:7,服务阳性:7,已选目录枚举阳性:true,已选文件打开阳性:true,
      外部读取尝试:0,外部枚举尝试:0,外部其他访问:0,两进程签收:true}
  }
}

/** T13 跟随 T01 同一实装窗口。启动前已有三份虚构历史，手选前再加入三笔随机标记，最后只回查一次。 */
export async function beforeHistory(ui,channel) {
  const ids=scope(ui)
  // 旧离线替身没有真实进程，仅复用前后比对。任何实窗都必须提供当批通道，不允许未签收时退回替身路径。
  const monitor=ui.child||ui.app.process||channel!==undefined?await observeHistory(ui,channel):null
  const checks=ui.paths.histories.map((file,i)=>compareFile(file,'虚构外部历史 · '+names[i]))
  await emptyHistory(ui,0)
  assert.ok(isDeepStrictEqual(ids,scope(ui)))
  // 不碰真实历史、新库内容或任何配置。独占新增标记可防止把上次跑过的样本当成本轮对照。
  for(const file of ui.paths.histories){
    const trial=join(dirname(file),'本轮虚构线程.jsonl')
    const text=JSON.stringify({thread:randomUUID(),message:'虚构历史 '+randomUUID()})+'\n'
    writeFileSync(trial,text,{flag:'wx'})
    checks.push(compareFile(trial,text))
  }
  let used=false
  /** 原件和本地库、应用层调用、系统级读取分别计量。操作系统没有观测源，仍为未知。 */
  return async function afterHistory(){
    assert.ok(!used&&isDeepStrictEqual(ids,scope(ui)))
    used=true
    await emptyHistory(ui,2)
    assert.ok(isDeepStrictEqual(ids,scope(ui)))
    for(const check of checks)check()
    const proof=monitor?{应用层观察:await monitor()}:{}
    return {来源:'本批隔离实窗',模拟来源:names.slice(),启动已有文件:3,手选前随机记录:3,原件一致:checks.length,
      隔离搜索路径无Orca入口:true,手选后项目:2,本地问答记录:0,实窗读取次数:null,实窗枚举次数:null,...proof}
  }
}
