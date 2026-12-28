import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs,{linkSync,mkdirSync,realpathSync,renameSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {dirname,join,sep} from 'node:path'
import {test} from 'node:test'
import {terminalFiles} from './terminal-runtime.mjs'
import {previewModules,runtimeFiles} from './win-portable.mjs'
import {testArea} from './win-test-area.mjs'
import {verifyInstalledFiles} from './win-installed-files.mjs'

/** 按两套已登记运行时列出最小实窗产品，全部文件只写虚构文字。测试根由当前用例 t 独占，不访问安装位置。 */
function sample(t) {
  const {root:area}=testArea(t,'msi'),root=join(area,'虚构安装父目录','BandiW19Trial')
  const names=['Bandi.exe',...runtimeFiles,'locales/zh-CN.pak','licenses/node-pty.txt',
    ...previewModules.map(name=>'licenses/'+name.replace('/','-')+'.txt')]
  // 仅构造必需的页面、服务和终端文件名，不读取也不复制真实程序。
  for(const name of ['package.json','entry.mjs','main.cjs','preload.cjs','service.cjs','ui/index.html','ui/assets/app.js'])
    names.push('resources/app/'+name)
  for(const name of terminalFiles('x64'))names.push('resources/app/node_modules/node-pty/'+name)
  // 占位摘要由写入前的固定字节计算，独立于待测的文件读取和统计过程。
  const data=Buffer.from('虚构'),sha256=createHash('sha256').update(data).digest('hex')
  const files=names.sort().map(path=>{
    const file=join(root,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,data,{flag:'wx'})
    return {path,size:data.length,sha256}
  })
  return {area,root,manifest:{version:'0.1.0',files}}
}

test('独立实窗安装文件按实际清单核对件数和字节，不借用 MSI 表中的固定数字',t=>{
  const {root,manifest}=sample(t)
  const count=manifest.files.length
  assert.deepEqual(verifyInstalledFiles(root,manifest),{files:count,bytes:count*6})
})

/** 公开入口拒绝时仅比较固定文案，未知文件名、系统路径及底层文件异常都不能随错误返回。 */
function reject(root,manifest) {
  assert.throws(()=>verifyInstalledFiles(root,manifest),error=>
    error.message==='安装文件核验失败'&&error.cause===undefined&&error.path===undefined)
}

test('安装根混入额外文件，或已知深层目录多出空目录，都拒绝且不透露名称',t=>{
  const extra=sample(t)
  writeFileSync(join(extra.root,'陌生文件.txt'),'虚构附加内容',{flag:'wx'})
  reject(extra.root,extra.manifest)
  // 多余空目录也会改变加载边界，不允许只比较全部预期文件的摘要。
  const nested=sample(t)
  mkdirSync(join(nested.root,'resources','app','ui','assets','未登记目录'))
  reject(nested.root,nested.manifest)
})

test('只能使用完整实窗清单，不接受外来版本、附加字段、重复件或非法摘要',t=>{
  const {root,manifest}=sample(t)
  const {files}=manifest,first=files[0]
  reject(root,{...manifest,version:'0.0.0'})
  reject(root,{...manifest,extra:'虚构额外信息'})
  // 无论实物是否存在，不能根据不完整的清单降级为普通预览或任意文件核对。
  reject(root,{...manifest,files:files.filter(file=>!file.path.includes('node-pty'))})
  reject(root,{...manifest,files:[...files,first]})
  for(const change of [{extra:1},{size:0},{sha256:'未知'},{path:'../越界.txt'}])
    reject(root,{...manifest,files:[{...first,...change},...files.slice(1)]})
})

test('安装根必须是已确定的产品绝对路径，拒绝同名目录链接及祖先重定向',t=>{
  const {root,area,manifest}=sample(t)
  // 用同一份真样本检查路径规则，确保拒绝原因不会被文件本身缺失掩盖。
  reject(root+sep+'..'+sep+'BandiW19Trial',manifest)
  const alias=join(area,'BandiW19Trial'),parent=join(area,'父目录替身')
  symlinkSync(root,alias,'junction')
  symlinkSync(dirname(root),parent,'junction')
  reject(alias,manifest)
  reject(join(parent,'BandiW19Trial'),manifest)
  assert.equal(verifyInstalledFiles(root,manifest).files,manifest.files.length)
})

test('产品名称不能换成普通预览，已知子目录联接到同内容的原件也必须拒绝',t=>{
  const {area,root,manifest}=sample(t)
  const replacement=join(area,'原语言目录'),folder=join(root,'locales')
  // 两端都限定到本例刚建的临时根，保留真实原件，单独改变访问方式。
  assert.equal(realpathSync.native(area),area)
  assert.equal(realpathSync.native(folder),folder)
  renameSync(folder,replacement)
  symlinkSync(replacement,folder,'junction')
  reject(root,manifest)
  // 另用未做任何改动的完整样本，排除上个目录联接导致的拒绝。
  const other=sample(t),preview=join(other.area,'BandiW19Preview')
  assert.equal(realpathSync.native(other.root),other.root)
  renameSync(other.root,preview)
  reject(preview,other.manifest)
})

test('名称清单未变时仍拒绝硬链接、同长度不同内容和错误字节数',t=>{
  const {area,root,manifest}=sample(t)
  const file=join(root,'resources','app','ui','assets','app.js'),alias=join(area,'虚构别名')
  // 别名位于本例安装树外，不能靠目录多一件而使检查碰巧失败。
  linkSync(file,alias)
  reject(root,manifest)
  unlinkSync(alias)
  assert.equal(verifyInstalledFiles(root,manifest).files,manifest.files.length)
  // 改动最后一层的文件，分别验证安装后核对能发现错误摘要、字节数和漏装。
  writeFileSync(file,'占位')
  reject(root,manifest)
  writeFileSync(file,'虚构')
  const files=manifest.files.map(item=>item.path.endsWith('/app.js')?{...item,size:7}:item)
  reject(root,{...manifest,files})
  unlinkSync(file)
  reject(root,manifest)
})

/** 仅在本例同步核验期间观察读取顺序，沿用双引擎探针的本进程文件观察方式。无论断言是否通过都还原入口。 */
function rejectedReads({root,manifest},observe) {
  const {openSync,readdirSync}=fs,files=[],dirs=[]
  try {
    // 只在真实读取前触发一次本例回调，不改动目录返回值、文件句柄或读取结果。
    fs.openSync=(file,flags,...args)=>{
      if(flags==='r'){files.push(file);observe?.(file)}
      return openSync(file,flags,...args)
    }
    fs.readdirSync=(dir,...args)=>{dirs.push(dir);return readdirSync(dir,...args)}
    // 核对器的静态导入也使用以上观察入口，测试本身不依赖其他进程或定时等待。
    syncBuiltinESMExports()
    reject(root,manifest)
  } finally {
    fs.openSync=openSync
    fs.readdirSync=readdirSync
    syncBuiltinESMExports()
  }
  return {files,dirs}
}

test('安装根出现陌生目录时只核对此层名称，不进入陌生目录或读取文件',t=>{
  const trial=sample(t),extra=join(trial.root,'未登记资料')
  mkdirSync(extra)
  writeFileSync(join(extra,'虚构内容.txt'),'仅供测试',{flag:'wx'})
  const {dirs,files}=rejectedReads(trial)
  assert.ok(dirs.length===1&&dirs[0]===trial.root,'出现未知项后不应继续查找子目录')
  assert.equal(files.length,0)
})

test('核对最后一件时，已验原件被改写或根内新增文件均不能返回整批通过',t=>{
  for(const replace of [true,false]) {
    const trial=sample(t),{root,manifest}=trial
    const first=join(root,manifest.files[0].path),last=join(root,manifest.files.at(-1).path)
    let changed=false
    // 用实际文件操作制造采样间隔中的变化，不能仅凭每项单独读取时都正确就认定整批仍匹配。
    const {files}=rejectedReads(trial,file=>{
      if(file!==last||changed)return
      if(replace)writeFileSync(first,'占位')
      else writeFileSync(join(root,'额外占位.txt'),'占位',{flag:'wx'})
      changed=true
    })
    assert.ok(changed&&files.includes(first))
  }
})
