import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname,basename} from 'node:path'
import {test,type TestContext} from 'node:test'
import {inspectTarget,writeMarkdown} from '../desktop/exportFile'

const text='# 本周进度\r\n\r\n两个日期不一致，尚待确认。🌿\n'

/** 每例仅在新建目录中制造原件、同名竞争文件与临时链接。退出时不跟随可能被调换的测试根目录。 */
function fixture(t:TestContext) {
  const parent=fs.realpathSync.native(tmpdir())
  const root=fs.mkdtempSync(join(parent,'bandi-export-'))
  t.after(()=>{
    t.mock.restoreAll()
    // 只清理当前用例生成的临时目录，根目录失去原始位置时保留现场。
    assert.equal(fs.realpathSync.native(root),root)
    assert.equal(dirname(root),parent)
    assert.match(basename(root),/^bandi-export-[a-z0-9]{6}$/i)
    fs.rmSync(root,{recursive:true,force:true})
  })
  const dir=join(root,'指定目录')
  fs.mkdirSync(dir)
  return {root,dir,path:join(dir,'周报.md')}
}

/** 对照原始 UTF-8 字节核实回执，无换行统一、BOM 或内容替换。 */
function summary(content:string) {
  return {size:Buffer.byteLength(content),digest:createHash('sha256').update(content).digest('hex')}
}

test('DOC-03 预览无写入，新建、覆盖均只消费一次授权，回执与 UTF-8 字节一致',t=>{
  const {dir,path}=fixture(t)
  const first=inspectTarget(path)
  assert.equal(first.exists,false)
  assert.equal(first.size,0)
  assert.deepEqual(fs.readdirSync(dir),[])
  // 原件确认前不存在，临时写入和刷盘不应提前占用最终路径。
  let checks=0
  const made=writeMarkdown(first,text,()=>{checks++;assert.equal(fs.existsSync(path),false)})
  assert.equal(checks,1)
  assert.deepEqual(made,summary(text))
  assert.equal(fs.readFileSync(path,'utf8'),text)
  assert.throws(()=>writeMarkdown(first,'第二次'),{message:'EXPORT_FAILED'})
  const previous=fs.statSync(path,{bigint:true})
  const second=inspectTarget(path)
  assert.ok(second.exists && second.identity && second.stamp)
  assert.equal(second.digest,made.digest)
  assert.equal(fs.statSync(path,{bigint:true}).mtimeNs,previous.mtimeNs)
  // 覆盖只在最后一步更换完整对象。服务对象的浅拷贝不能取得相同的一次性写权限。
  assert.throws(()=>writeMarkdown({...second},'伪造'),{message:'EXPORT_FAILED'})
  // 覆盖移动原件前及即将发布时各查一次授权，第二次核实不从原路径重读已保留的文件。
  const updated=writeMarkdown(second,'新版',()=>{checks++})
  assert.equal(checks,3)
  assert.deepEqual(updated,summary('新版'))
  assert.equal(fs.readFileSync(path,'utf8'),'新版')
  assert.deepEqual(fs.readdirSync(dir),[basename(path)])
  assert.equal(fs.statSync(path).nlink,1)
})

test('DOC-03 非绝对路径、网络入口、备用数据流、路径跳转和设备名在访问文件系统前拒绝',t=>{
  const {dir}=fixture(t)
  const probe=t.mock.method(fs,'lstatSync',()=>{throw Error('不可访问')})
  const invalid=['报告.md','C:相对.md','\\\\虚构主机\\共享\\周报.md','//虚构主机/共享/周报.md',
    '\\\\?\\C:\\目录\\周报.md','\\\\.\\设备\\周报.md','file:///测试.md',dir+'\\..\\越界.md',
    dir+'\\周报.md:正文.md',dir+'\\周报.txt',dir+'\\尾随.\\周报.md',dir+'\\CON.md',dir+'\\LPT1.md',
    dir+'\\文档.md ',dir+'\\报告\0.md',dir+'\\*.md']
  if(process.platform==='darwin')invalid.push(dir+'/../越界.md',dir+'//周报.md',dir+'/./报告.md',dir+'/周报.md:正文.md')
  for (const path of invalid) assert.throws(()=>inspectTarget(path),{message:'EXPORT_FAILED'})
  assert.equal(probe.mock.callCount(),0)
})

test('DOC-03 目录、父级联接、硬链接、只读原件和缺失父目录都不授予覆盖权',t=>{
  const {root,dir,path}=fixture(t)
  const reject=(name:string)=>assert.throws(()=>inspectTarget(name),{message:'EXPORT_FAILED'})
  const folder=join(dir,'目录.md')
  fs.mkdirSync(folder)
  reject(folder)
  reject(join(dir,'不存在','周报.md'))
  // 父级联接故意指向同一个新测试目录，禁止仅核对最后的文件名。
  const alias=join(root,'目录联接')
  fs.symlinkSync(dir,alias,'junction')
  reject(join(alias,'目录.md','周报.md'))
  fs.unlinkSync(alias)
  fs.writeFileSync(path,text)
  const hard=join(dir,'同源.md')
  fs.linkSync(path,hard)
  reject(path)
  reject(hard)
  fs.unlinkSync(hard)
  // 只读测试仅修改本次刚创建的虚构文件，结束前恢复原权限便于清理。
  fs.chmodSync(path,0o444)
  try {reject(path)} finally {fs.chmodSync(path,0o600)}
  assert.equal(fs.readFileSync(path,'utf8'),text)
})

test('DOC-03 同名同内容替换、修改、删除或确认前新建均要求重新选择，不触碰新文件',t=>{
  const {dir,path}=fixture(t)
  const original=inspectTarget(path)
  fs.writeFileSync(path,'原文',{flag:'wx'})
  assert.throws(()=>writeMarkdown(original,text),{message:'SOURCE_CHANGED'})
  const replacement=inspectTarget(path)
  // 保留原身份并复制同样的字节，检测只比较大小和摘要而忽略身份的错误实现。
  const before=join(dir,'旧版本.md')
  fs.renameSync(path,before)
  fs.copyFileSync(before,path)
  assert.throws(()=>writeMarkdown(replacement,text),{message:'SOURCE_CHANGED'})
  const modified=inspectTarget(path)
  fs.writeFileSync(path,'改动')
  assert.throws(()=>writeMarkdown(modified,text),{message:'SOURCE_CHANGED'})
  assert.equal(fs.readFileSync(path,'utf8'),'改动')
  const removed=inspectTarget(path)
  fs.unlinkSync(path)
  assert.throws(()=>writeMarkdown(removed,text),{message:'SOURCE_CHANGED'})
  assert.deepEqual(fs.readdirSync(dir),['旧版本.md'])
})

test('DOC-03 父目录身份变化和权限复核期间的原件变化均不能继续提交',t=>{
  const {root,dir,path}=fixture(t)
  const old=inspectTarget(path)
  fs.renameSync(dir,join(root,'原目录'))
  fs.mkdirSync(dir)
  assert.throws(()=>writeMarkdown(old,text),{message:'SOURCE_CHANGED'})
  // 只有服务端复核结束后目标仍与预览相同，才允许临时版本替换原件。
  fs.writeFileSync(path,'初始')
  const target=inspectTarget(path)
  assert.throws(()=>writeMarkdown(target,text,()=>fs.writeFileSync(path,'用户修改')),{message:'SOURCE_CHANGED'})
  assert.equal(fs.readFileSync(path,'utf8'),'用户修改')
  assert.deepEqual(fs.readdirSync(dir),[basename(path)])
})

test('DOC-03 共享锁阻止打开时拒绝，暂存件被换掉时不能发布或误删替换内容',t=>{
  const {dir,path}=fixture(t)
  fs.writeFileSync(path,'旧文件')
  // 用本机文件接口替身模拟排他锁，不借用系统或业务文件制造锁冲突。
  const open=fs.openSync
  const locked=t.mock.method(fs,'openSync',(...args:Parameters<typeof open>)=>{
    if (args[0]===path) throw Object.assign(Error(path),{code:'EBUSY'})
    return open(...args)
  })
  assert.throws(()=>inspectTarget(path),{message:'EXPORT_FAILED'})
  locked.mock.restore()
  const original=inspectTarget(path)
  let switched=''
  // 只在当前测试目录寻找本轮暂存件。确认权限期间换掉它，清理逻辑不能依据路径删除新的文件。
  assert.throws(()=>writeMarkdown(original,text,()=>{
    switched=join(dir,fs.readdirSync(dir).find(name=>name.endsWith('.tmp'))!)
    fs.renameSync(switched,join(dir,'保留的临时样本'))
    fs.writeFileSync(switched,'其他进程写入',{flag:'wx'})
  }),{message:'SOURCE_CHANGED'})
  assert.equal(fs.readFileSync(path,'utf8'),'旧文件')
  assert.equal(fs.readFileSync(switched,'utf8'),'其他进程写入')
})

test('DOC-03 复核拒绝、刷盘失败和系统拒绝改名均保留原文且不暴露真实路径',t=>{
  const {dir,path}=fixture(t)
  fs.writeFileSync(path,'原件')
  const deny=()=>{throw Error('拒绝访问 '+path)}
  const first=inspectTarget(path)
  assert.throws(()=>writeMarkdown(first,text,deny),{message:'EXPORT_FAILED'})
  assert.throws(()=>writeMarkdown(first,text),{message:'EXPORT_FAILED'})
  // 在暂存和最后的原子替换两个不同位置模拟失败，不能降级成先删后写。
  for (const operation of ['fsyncSync','renameSync'] as const) {
    const target=inspectTarget(path)
    const blocked=t.mock.method(fs,operation,deny)
    assert.throws(()=>writeMarkdown(target,text),{message:'EXPORT_FAILED'})
    blocked.mock.restore()
    assert.equal(fs.readFileSync(path,'utf8'),'原件')
    assert.deepEqual(fs.readdirSync(dir),[basename(path)])
  }
})

test('DOC-03 末刻并发新建不能被覆盖，原子提交已生效却丢失回执时只报告待核实',t=>{
  const {dir,path}=fixture(t)
  const original=inspectTarget(path)
  const link=fs.linkSync
  // 故意在末次核验与系统提交之间抢先创建同名文件，只有独占提交能完整保留竞争方的内容。
  const conflict=t.mock.method(fs,'linkSync',(...args:Parameters<typeof link>)=>{
    fs.writeFileSync(path,'另一个窗口的内容',{flag:'wx'})
    link(...args)
  })
  assert.throws(()=>writeMarkdown(original,text),{message:'SOURCE_CHANGED'})
  conflict.mock.restore()
  assert.equal(fs.readFileSync(path,'utf8'),'另一个窗口的内容')
  const existing=inspectTarget(path)
  const exportId=randomUUID()
  // 真正发布发生在独占链接时。保留区改名成功不表示已写出新件，故障应注入在最终占位之后。
  t.mock.method(fs,'linkSync',(...args:Parameters<typeof link>)=>{
    link(...args)
    if (args[1]===path) throw Error('回执丢失 '+path)
  })
  assert.throws(()=>writeMarkdown(existing,text,undefined,exportId),{message:'OUTCOME_UNKNOWN'})
  assert.throws(()=>writeMarkdown(existing,'重发'),{message:'EXPORT_FAILED'})
  // 用户核实前保留新文件及先前原件。不得因回执缺失将新件删除或再写一次。
  assert.equal(fs.readFileSync(path,'utf8'),text)
  assert.equal(fs.readFileSync(join(dir,'.bandi-'+exportId,'原件.md'),'utf8'),'另一个窗口的内容')
})

test('DOC-03 多选区拼接的较大文档按块复核，预览不截断且后续可以完整覆盖',t=>{
  const {path}=fixture(t)
  const long=text.repeat(22000)
  const result=writeMarkdown(inspectTarget(path),long)
  assert.ok(result.size>1024*1024)
  // 摘要核验不一次性读取原件，内容超过单份来源限制仍可核对和另存。
  const read=t.mock.method(fs,'readSync')
  const target=inspectTarget(path)
  assert.ok(read.mock.callCount()>1)
  assert.equal(target.digest,summary(long).digest)
  assert.deepEqual(writeMarkdown(target,text),summary(text))
  assert.equal(fs.readFileSync(path,'utf8'),text)
})

test('DOC-03 末次核对后调换现有目标，移到保留区的替身必须原样恢复',t=>{
  const {dir,path}=fixture(t)
  fs.writeFileSync(path,'批准的原文')
  const target=inspectTarget(path)
  const alternate=join(dir,'另一窗口保留的旧稿.md')
  const rename=fs.renameSync
  t.mock.method(fs,'renameSync',(...args:Parameters<typeof rename>)=>{
    // 窗口在最后一次路径检查之后换掉同名文件。系统改名实际移动的对象不再是授权原件。
    if (args[0]===path) {
      rename(path,alternate)
      fs.writeFileSync(path,'未经批准的新原件',{flag:'wx'})
    }
    rename(...args)
  })
  assert.throws(()=>writeMarkdown(target,text),{message:'SOURCE_CHANGED'})
  assert.equal(fs.readFileSync(path,'utf8'),'未经批准的新原件')
  assert.equal(fs.readFileSync(alternate,'utf8'),'批准的原文')
  assert.equal(fs.readdirSync(dir).length,2)
})

test('DOC-03 成功移走原件但有人抢占最终位置时，原件能按核对号找回，后来者不被替换',t=>{
  const {dir,path}=fixture(t)
  fs.writeFileSync(path,'原件内容',{flag:'wx'})
  const target=inspectTarget(path)
  const exportId=randomUUID(),link=fs.linkSync
  t.mock.method(fs,'linkSync',(...args:Parameters<typeof link>)=>{
    // 只在最终占位前创建新文件。恢复也需独占位置，不得自动盖掉刚刚出现的另一份文件。
    if (args[1]===path && !fs.existsSync(path)) fs.writeFileSync(path,'竞争者后写入的文件',{flag:'wx'})
    link(...args)
  })
  assert.throws(()=>writeMarkdown(target,text,undefined,exportId),{message:'OUTCOME_UNKNOWN'})
  assert.equal(fs.readFileSync(path,'utf8'),'竞争者后写入的文件')
  const backup=join(dir,'.bandi-'+exportId,'原件.md')
  assert.equal(fs.readFileSync(backup,'utf8'),'原件内容')
  assert.equal(fs.statSync(backup).nlink,1)
})

test('DOC-03 不支持独占创建或暂存后超出等待时间均在移动原件前停止',t=>{
  const {dir,path}=fixture(t)
  fs.writeFileSync(path,'保留内容',{flag:'wx'})
  const denied=t.mock.method(fs,'linkSync',()=>{throw Error('模拟不支持独占链接')})
  const rename=t.mock.method(fs,'renameSync')
  assert.throws(()=>writeMarkdown(inspectTarget(path),text),{message:'EXPORT_FAILED'})
  denied.mock.restore()
  // 慢盘模拟只修改本用例的时钟，不等待真实超时，也不改变系统设置或读取大文件。
  const later=performance.now()+8000
  assert.throws(()=>writeMarkdown(inspectTarget(path),text,()=>{
    t.mock.method(performance,'now',()=>later)
  }),{message:'EXPORT_FAILED'})
  assert.equal(rename.mock.callCount(),0)
  assert.equal(fs.readFileSync(path,'utf8'),'保留内容')
  assert.deepEqual(fs.readdirSync(dir),[basename(path)])
})

test('DOC-03 已保留原件后发布失败，只恢复缺失位置，不遗留副本或预留目录',t=>{
  const {dir,path}=fixture(t)
  fs.writeFileSync(path,'先前正文')
  const original=fs.statSync(path,{bigint:true})
  const link=fs.linkSync
  t.mock.method(fs,'linkSync',(...args:Parameters<typeof link>)=>{
    if (args[1]===path && String(args[0]).endsWith('.tmp')) throw Error('模拟最终占位失败')
    link(...args)
  })
  // 恢复应使用原对象的独占目录项，复制正文会无故改变文件身份。
  assert.throws(()=>writeMarkdown(inspectTarget(path),text),{message:'EXPORT_FAILED'})
  assert.equal(fs.statSync(path,{bigint:true}).ino,original.ino)
  assert.equal(fs.readFileSync(path,'utf8'),'先前正文')
  assert.deepEqual(fs.readdirSync(dir),[basename(path)])
})
