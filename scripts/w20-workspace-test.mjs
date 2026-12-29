import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {workspace} from './w20-workspace.mjs'
import {consumeAcceptance,freshAcceptance} from './win-trial-scope.mjs'

/** 每例只在当前测试进程切入全新临时父根。恢复环境后不遍历或清理任何样本，失败现场也不作后续输入。 */
function isolate(t) {
  const parent=fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'bandi-first-'))
  const {TEMP,TMP,PATH}=process.env
  t.after(()=>Object.assign(process.env,{TEMP,TMP,PATH}))
  process.env.TEMP=process.env.TMP=parent
  assert.equal(tmpdir(),parent)
  return {marker:join(parent,'.w20-created'),index:join(parent,'workspace-w20.json')}
}

/** 在本进程消费本次权限，确认原件身份与独占分支真实执行。没有启动客户端或读取任何配置。 */
function consume(scope) {
  const env={...scope.env,...scope.authorize()}
  consumeAcceptance(env,scope.profile,true)
}

/** SQLite 只在内存创建一张虚构表和版本，以真实二进制头检验登记。不传文件名，不访问任何现有资料。 */
function sample() {
  return execFileSync('python',['-I','-B','-c',[
    'import sqlite3,sys',
    'db=sqlite3.connect(":memory:")',
    'db.executescript("BEGIN; CREATE TABLE sample(k INTEGER); PRAGMA application_id=0x42445233; PRAGMA user_version=1; COMMIT;")',
    'sys.stdout.buffer.write(db.serialize())'
  ].join('\n')],{windowsHide:true,stdio:['ignore','pipe','ignore']})
}

test('普通工作区缺 Git 仍可登记与重开，双仓用途和伪造工具各自拒绝',t=>{
  const {index}=isolate(t),bytes=sample()
  // 仅本例移除子进程搜索路径。原来的双仓入口仍应拒绝无工具授权，不能为文档方便降级。
  process.env.PATH=''
  const channel='2'.repeat(48)+'.'+'3'.repeat(48)
  assert.throws(()=>freshAcceptance({mode:'desk',channel},true),/同窗用途不符/)
  const first=workspace()
  assert.equal(first.git,false)
  assert.equal(first.acceptance,'desktext')
  assert.equal(first.freshDesk,true)
  // 双仓身份、外加 Git、W19 旧票据和普通资料入口均不能互换。拒绝项不得预先消费正确许可。
  const start={...first.env,...first.authorize()}
  assert.equal(start.BANDI_WORKBENCH_GIT,'')
  assert.throws(()=>consumeAcceptance({...start,BANDI_WORKBENCH_GIT:'虚构工具'},first.profile,true),/同窗用途不符/)
  assert.throws(()=>consumeAcceptance(start,first.profile,false),/同窗宿主不符/)
  const bound={...start,BANDI_PROJECT_CHANNEL:start.BANDI_PROJECT_CHANNEL.replace('desktext:','desk:')}
  assert.throws(()=>consumeAcceptance(bound,first.profile,true),/同窗用途不符/)
  // 本次身份只用于个人工作区。核对系统选材所需目录和导出区，第三方账号和原库均未访问。
  assert.equal(consumeAcceptance(start,first.profile,true).desk,true)
  assert.throws(()=>consumeAcceptance(start,first.profile,true),/无效或已使用/)
  assert.deepEqual(fs.readdirSync(join(first.root,'虚构资料')).sort(),['周一例会.md','周三评审.md','本周任务清单.xlsx','不可读.md'].sort())
  assert.deepEqual(fs.readdirSync(join(first.root,'文档导出')),[])
  // 用刚在内存生成的合法库头绑定新库。重开必须保留原件身份，缺 Git 不能重复造样、换库或取得新项目资格。
  fs.writeFileSync(first.database,bytes,{flag:'wx'})
  assert.equal(first.registerDesk(),true)
  const snapshot=fs.readFileSync(index)
  const second=workspace()
  assert.equal(second.freshDesk,false)
  assert.equal(second.git,false)
  assert.equal(second.acceptance,'desktext')
  assert.equal(second.database,first.database)
  consume(second)
  second.capture()
  assert.deepEqual(fs.readFileSync(index),snapshot)
  assert.deepEqual(fs.readFileSync(second.database),bytes)
})

test('无效启动项和造样中途失败不会永久抢占新工作区',t=>{
  const {marker}=isolate(t),before=process.env.PATH
  process.env.PATH=''
  assert.throws(()=>workspace(''),/DESK_OPTIONS/)
  assert.equal(fs.existsSync(marker),false)
  process.env.PATH=before
  assert.throws(()=>workspace(''),/DESK_OPTIONS/)
  assert.equal(fs.existsSync(marker),false)
  // 在独占后模拟系统无法建立临时样本，避免通过修改真实安装和文件权限来制造异常。
  const create=fs.mkdtempSync
  try {
    fs.mkdtempSync=()=>{throw Error('本例造样中断')}
    syncBuiltinESMExports()
    assert.throws(()=>workspace(),/同窗样本创建失败/)
  } finally {fs.mkdtempSync=create; syncBuiltinESMExports()}
  assert.equal(fs.existsSync(marker),false)
})

test('首次未建库且启动失败可交还空标记，双击和旧回调均不可接管下一次',t=>{
  const {marker}=isolate(t),first=workspace()
  assert.throws(()=>workspace(),{code:'EEXIST'})
  first.authorize()
  assert.equal(first.releaseUnstarted(),true)
  assert.equal(fs.existsSync(marker),false)
  // 旧启动器不再拥有创建权，既不能重复清理也不能再签发。新控制器仍能签发和消费。
  const next=workspace()
  assert.equal(first.releaseUnstarted(),false)
  assert.throws(()=>first.authorize(),/DESK_OCCUPIED/)
  consume(next)
  assert.equal(next.releaseUnstarted(),true)
})

test('同名新建的独占不得释放',t=>{
  const {marker}=isolate(t),scope=workspace()
  fs.renameSync(marker,marker+'-old')
  fs.mkdirSync(marker)
  assert.equal(scope.releaseUnstarted(),false)
  assert.equal(fs.existsSync(marker),true)
})

test('非空独占必须保留，不清理其中的物件',t=>{
  const {marker}=isolate(t),scope=workspace()
  fs.mkdirSync(join(marker,'保留'))
  assert.equal(scope.releaseUnstarted(),false)
  assert.equal(fs.existsSync(join(marker,'保留')),true)
})

test('库刚创建、部分写入、回滚日志、错版本和截短均不登记，正常交付库仅登记一次',t=>{
  const {index,marker}=isolate(t),scope=workspace(),path=scope.database
  consume(scope)
  assert.equal(scope.registerDesk(),false)
  fs.writeFileSync(path,'',{flag:'wx'})
  assert.equal(scope.releaseUnstarted(),false)
  assert.equal(scope.registerDesk(),false)
  // 仅修改本例独占的新文件。错误场景都必须在首次登记前识别，不能等下一次重开发现。
  const valid=sample()
  for(const offset of [0,16,24,28,40,60,68,92]){
    const bad=Buffer.from(valid)
    bad[offset]^=1
    if(offset===40)bad.writeUInt32BE(0,40)
    fs.writeFileSync(path,bad)
    assert.equal(scope.registerDesk(),false)
  }
  for(const bytes of [1,99,valid.length-1]){
    fs.writeFileSync(path,valid.subarray(0,bytes))
    assert.equal(scope.registerDesk(),false)
  }
  // 活动日志、未完成事务不作为成功信号，也不能通过二次签发切换原件。
  fs.writeFileSync(path,valid)
  fs.writeFileSync(path+'-journal','',{flag:'wx'})
  assert.equal(scope.registerDesk(),false)
  assert.throws(()=>scope.authorize(),/DESK_UNINITIALIZED/)
  assert.equal(fs.existsSync(index),false)
  fs.renameSync(path+'-journal',path+'-ended')
  assert.equal(scope.registerDesk(),true)
  assert.equal(scope.releaseUnstarted(),false)
  assert.equal(fs.existsSync(marker),true)
  // 同驱动再次启动和独立启动器重开必须复用原物理件，索引不能被重复写入。
  const recorded=fs.readFileSync(index,'utf8')
  consume(scope)
  scope.capture()
  const next=workspace()
  assert.equal(next.freshDesk,false)
  assert.equal(next.database,path)
  consume(next)
  next.capture()
  assert.equal(fs.readFileSync(index,'utf8'),recorded)
})

test('原生选框所需桌面只建在隔离用户根，同名换件不得继续签发',t=>{
  isolate(t)
  const scope=workspace(),desktop=join(scope.root,'Desktop')
  assert.equal(scope.env.USERPROFILE,scope.root)
  assert.deepEqual(fs.readdirSync(desktop),[])
  // 仅在本例专有目录里替换空占位，原目录仍保留。控制器不能为同路径的其他对象派发原许可。
  fs.renameSync(desktop,desktop+'-first')
  fs.mkdirSync(desktop)
  assert.throws(()=>scope.authorize(),/DESK_CHANGED/)
})

test('隔离桌面改为本批另一目录的联接时拒绝，原库、目标和登记保持不变',t=>{
  const {index}=isolate(t),scope=workspace()
  consume(scope)
  fs.writeFileSync(scope.database,sample(),{flag:'wx'})
  assert.equal(scope.registerDesk(),true)
  const desktop=join(scope.root,'Desktop'),target=join(scope.root,'临时对照')
  const bytes=fs.readFileSync(index)
  // 目标也是本次新建空目录。禁止制造指向真实用户桌面的链接，即使只为验证拒绝分支。
  fs.mkdirSync(target)
  fs.renameSync(desktop,desktop+'-first')
  fs.symlinkSync(target,desktop,'junction')
  assert.throws(()=>workspace(),/DESK_DIRECTORY/)
  assert.deepEqual(fs.readFileSync(index),bytes)
  assert.deepEqual(fs.readdirSync(target),[])
})

test('未消费许可或轮询中同名换库均不能登记，原件与标记保留',t=>{
  const {index,marker}=isolate(t),scope=workspace(),path=scope.database
  const env={...scope.env,...scope.authorize()}
  fs.writeFileSync(path,sample(),{flag:'wx'})
  assert.throws(()=>scope.registerDesk(),/试验目录形态异常/)
  fs.renameSync(path,path+'-other')
  consumeAcceptance(env,scope.profile,true)
  // 首次看到非空页后应固定物理身份，后来换上的同名合规库仍须拒绝。
  fs.writeFileSync(path,'未提交',{flag:'wx'})
  assert.equal(scope.registerDesk(),false)
  fs.renameSync(path,path+'-first')
  fs.renameSync(path+'-other',path)
  assert.throws(()=>scope.capture(),/工作区尚未认领/)
  assert.equal(scope.releaseUnstarted(),false)
  assert.equal(fs.existsSync(index),false)
  assert.equal(fs.existsSync(marker),true)
})
