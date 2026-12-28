import {before,test} from 'node:test'
import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {join,relative} from 'node:path'
import {emptyStage,invoke} from './win-msi.mjs'
import {fileDigest,manifestOf,verifySummary} from './win-msi-files.mjs'

const windows={skip:process.platform!=='win32'||process.arch!=='x64'}
const product='Bandi-W19-preview.msi',list='manifest.json'

/** 在新建测试根里造不可执行的文本。单件覆盖系统工具的重命名分支，三件覆盖子目录、许可证和多块压缩。 */
function fixture(single=false) {
  const {root,finish}=emptyStage(),bin=join(root,'Bandi'),licenses=join(bin,'licenses')
  const names=single?['Bandi.exe']:['Bandi.exe','LICENSE','licenses/@xterm-addon-fit.txt']
  mkdirSync(bin)
  mkdirSync(licenses)
  const identity=lstatSync(bin,{bigint:true})
  try {
    for(const name of names)writeFileSync(join(bin,name),single?'sample':('虚构测试文本'+name).repeat(2000),{flag:'wx'})
    const manifest={version:'0.1.0',files:manifestOf(bin)}
    writeFileSync(join(root,list),JSON.stringify(manifest),{flag:'wx'})
    // 生成一次全新样本，保存内存快照后即可释放所有构建副本。反例只在各自新目录里得到新文件。
    invoke(root,false)
    assert.deepEqual(manifestOf(bin),manifest.files)
    return {manifest,bytes:readFileSync(join(root,product)),cabinet:fileDigest(join(root,'msi-work','Bandi.cab'))}
  } finally {
    // 清理仅限新建目录和已知普通文件。目录更换或未知内容一律停止，不做递归删除。
    const now=lstatSync(bin,{bigint:true})
    assert.ok(now.isDirectory()&&now.ino===identity.ino&&now.dev===identity.dev&&!relative(bin,realpathSync.native(bin)))
    assert.ok(lstatSync(licenses).isDirectory()&&!relative(licenses,realpathSync.native(licenses)))
    for(const name of names) {
      const file=join(bin,name),entry=lstatSync(file,{throwIfNoEntry:false})
      if(!entry)continue
      assert.ok(entry.isFile()&&entry.nlink===1&&!relative(file,realpathSync.native(file)))
      unlinkSync(file)
    }
    rmdirSync(licenses)
    rmdirSync(bin)
    finish()
  }
}

let sample
before(()=>{if(!windows.skip)sample=fixture()})

/** 每个用例只写一次输入。无论预期成功还是拒绝，都核对原件、清单未被改写且没有留下展开副本。 */
function check({manifest=sample.manifest,bytes=sample.bytes,cabinet=sample.cabinet,phase}={}) {
  const {root,finish}=emptyStage()
  try {
    const text=JSON.stringify(manifest),file=join(root,product)
    writeFileSync(file,bytes,{flag:'wx'})
    writeFileSync(join(root,list),text,{flag:'wx'})
    const {size:msiBytes,sha256:msiSha256}=fileDigest(file)
    // 反例必须在预期的检查点失败，不接受进程异常或工具缺失造成的假通过。
    if(phase)assert.throws(()=>invoke(root,true),new RegExp('Windows 测试包静态核验失败（'+phase+'）'))
    else {
      const ok=invoke(root,true)
      verifySummary({ok,files:manifest.files,digest:{msiBytes,msiSha256}})
      assert.deepEqual({size:ok.cabinetBytes,sha256:ok.cabinetSha256},cabinet)
    }
    // 解压出的临时成员只属于验包器本轮调用，不得混入用于交付的两个产物。
    assert.deepEqual(readdirSync(root).sort(),[product,list])
    assert.deepEqual(fileDigest(file),{size:msiBytes,sha256:msiSha256})
    assert.equal(readFileSync(join(root,list),'utf8'),text)
  } finally {finish()}
}

/** 仅在虚构样本的内存副本中替换唯一等长片段，保留数据库结构，避免把损坏文件误当成业务规则已生效。 */
function altered(token,replacement) {
  const bytes=Buffer.from(sample.bytes)
  const start=bytes.indexOf(token,'ascii')
  assert.ok(start>=0&&start===bytes.lastIndexOf(token,'ascii')&&token.length===replacement.length)
  Buffer.from(replacement,'ascii').copy(bytes,start)
  return bytes
}

test('只凭新建包与清单核对全部表、摘要、内嵌柜和展开文件',windows,()=>check())
test('仅一个六字节文件时必须实际展开至固定编号',windows,()=>check(fixture(true)))

// 各层独立失败，未启动任何安装会话。压缩成员只替换成错误编号，不在测试中实际写入任何越界路径。
for(const [title,token,next,phase] of [
  ['平台被替换','x64;1033','x86;1033','产品与安装范围'],
  ['媒体改为外部文件','#Bandi.cab','XBandi.cab','媒体与允许动作'],
  ['标准动作换成未知动作','InstallFiles','UnknownEntry','媒体与允许动作'],
  ['安装位置被替换','BandiW19Preview','BandiX19Preview','目录与空目录回收'],
  ['子目录改成可由命令行覆盖的公有属性','d000001','D000001','目录与组件'],
  ['组件标记改写应用设置','W19Preview\\Components','W19Preview\\AppOptions','当前用户组件标记'],
  ['非本包空目录编号','E000001','E009999','目录与空目录回收'],
  ['压缩成员重号','F000001\0','F000002\0','压缩成员与分块']
])test('拒绝'+title,windows,()=>check({bytes:altered(token,next),phase}))

test('注册表逐行限定 HKCU，不允许仅一个组件改用 HKLM',windows,()=>{
  // 三个组件的 Root 短整数按列存放，MSI 以 0x8000 为偏移。样本必须能唯一定位该列，才改最后一项。
  const current=Buffer.from([1,128,1,128,1,128])
  const machine=Buffer.from([1,128,1,128,2,128])
  check({bytes:altered(current,machine),phase:'当前用户组件标记'})
})

/** 两个回收目标的列依次为主键、组件、空文件名、目录属性及模式，只允许改动内存副本中的一处。 */
function removalChange(column) {
  const bytes=Buffer.from(sample.bytes),modes=Buffer.from([2,128,2,128])
  const index=bytes.indexOf(modes)
  assert.ok(index>=16&&index===bytes.lastIndexOf(modes))
  // 在写入前核实空文件名及不同的两个目录编号，避免改动无关字节后误判为命中了业务校验。
  assert.equal(bytes.readUInt32LE(index-8),0)
  const root=bytes.readUInt16LE(index-4)
  assert.ok(root&&bytes.readUInt16LE(index-2)&&root!==bytes.readUInt16LE(index-2))
  if(column==='FileName')bytes.writeUInt16LE(root,index-6)
  else if(column==='DirProperty')bytes.writeUInt16LE(root,index-2)
  else bytes.writeUInt16LE(0x8003,index+2)
  return bytes
}

for(const [title,column] of [
  ['空目录回收行出现文件名称','FileName'],
  ['回收子目录时错指根目录','DirProperty'],
  ['空目录改为安装时也回收','InstallMode']
])test('拒绝'+title,windows,()=>check({bytes:removalChange(column),phase:'目录与空目录回收'}))

test('清单漏掉一个文件时不能接受额外的安装媒体成员',windows,()=>{
  const manifest=structuredClone(sample.manifest)
  manifest.files.pop()
  check({manifest,phase:'媒体与允许动作'})
})

test('文件名与尺寸相同仍须核对全部展开字节',windows,()=>{
  const manifest=structuredClone(sample.manifest)
  manifest.files.at(-1).sha256='0'.repeat(64)
  check({manifest,phase:'展开文件逐项核对'})
})
