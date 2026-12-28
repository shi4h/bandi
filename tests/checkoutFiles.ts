import assert from 'node:assert/strict'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {checkoutEntries,permittedPath,readCheckoutText} from '../desktop/checkoutFiles'
import {directory} from '../desktop/projectIndex'
import {projectCatalog,projectContext} from '../desktop/projectContext'

const denied={message:'SCOPE_DENIED'},changed={message:'SOURCE_CHANGED'},unsupported={message:'SOURCE_UNSUPPORTED'}
const file='字段 说明.md'

/** 每例新建两份同级样本，未选目录只用于隔离对照。回收前校验根位置与身份，不跟随移走的目录。 */
function fixture(t:TestContext) {
  const parent=fs.realpathSync.native(tmpdir()),base=fs.mkdtempSync(join(parent,'bandi-checkout-files-'))
  const origin=directory(base),root=folder(base,'前端'),other=folder(base,'未勾选')
  t.after(()=>{
    // 还原本例的文件探针，再核对实际临时根。边界校验失败时原地保留，不能扩大删除范围。
    t.mock.restoreAll()
    syncBuiltinESMExports()
    assert.ok(dirname(base)===parent&&directory(base).identity===origin.identity)
    fs.rmSync(base,{recursive:true})
  })
  return {root,other}
}

/** 只由固定样本名构造目录，不将待拒的路径片段用于创建实际文件。 */
function folder(parent:string,name:string) {
  const path=join(parent,name)
  fs.mkdirSync(path)
  return path
}

/** 正文及 Git 已删项应共同拒绝不可访问的相对路径，错误只含业务原因，不得回显原路径。 */
async function forbidden(root:string,paths:string[]) {
  for (const path of paths) {
    assert.equal(permittedPath(root,path),false)
    await assert.rejects(readCheckoutText(root,path),denied)
  }
}

test('本地项目按路径优先取源码，扩展名相同的文件不能挤掉说明、清单和入口',t=>{
  const {root}=fixture(t)
  const src=folder(root,'src')
  fs.writeFileSync(join(root,'README.md'),'项目说明')
  fs.writeFileSync(join(root,'package.json'),'{}')
  fs.writeFileSync(join(src,'main.tsx'),'入口')
  fs.writeFileSync(join(src,'Panel.tsx'),'目标')
  for(let i=0;i<12;i++)fs.writeFileSync(join(src,'Extra'+i+'.tsx'),'无关内容')
  const result=projectContext(directory(root),'说明 src/Panel.tsx')
  assert.equal(result.files[0].text,'目标')
  assert.deepEqual(result.files.map(file=>file.path).sort(),['README.md','package.json','src/Panel.tsx','src/main.tsx'])
  assert.ok(!JSON.stringify(result).includes(root))
})

test('本地项目拒绝越界路径、二进制及目录替换，隐藏文件和嵌套仓库不进入问题',t=>{
  const {root,other}=fixture(t)
  const bound=directory(root)
  fs.writeFileSync(join(root,'README.md'),'说明')
  fs.writeFileSync(join(root,'.env'),'隐藏')
  fs.writeFileSync(join(root,'token.ts'),'敏感')
  fs.writeFileSync(join(root,'bad.ts'),Buffer.from([0,1]))
  fs.writeFileSync(join(other,'main.ts'),'越界')
  const nested=folder(root,'child')
  folder(nested,'.git')
  fs.writeFileSync(join(nested,'main.ts'),'子仓')
  assert.deepEqual(projectCatalog(bound).paths.sort(),['README.md','bad.ts'])
  for(const path of ['bad.ts','../other/main.ts','child/main.ts','token.ts']) {
    assert.throws(()=>projectContext(bound,path),{message:'PROJECT_FILE'},path)
  }
  fs.renameSync(root,root+'-原件')
  fs.mkdirSync(root)
  assert.throws(()=>projectContext(bound,'介绍项目'),{message:'PROJECT_CHANGED'})
})

test('FILE-01 每次仅列一个子层，正文、未选同名文件和绝对位置不进入清单',async t=>{
  const {root,other}=fixture(t),source=folder(root,'源码')
  fs.writeFileSync(join(source,file),'已选样本')
  fs.writeFileSync(join(other,file),'未选样本')
  fs.writeFileSync(join(root,'说明.md'),'根目录正文')
  const open=t.mock.method(fs,'openSync'),scan=t.mock.method(fs,'opendirSync')
  syncBuiltinESMExports()
  // 父层只返回子目录入口，明确展开才列出文件。两次清单均不得读取正文。
  const top=checkoutEntries(root,'')
  assert.deepEqual(top.entries.map(item=>[item.path,item.kind]),[['源码','folder'],['说明.md','file']])
  assert.ok(scan.mock.callCount()===1&&scan.mock.calls[0].arguments[0]===root)
  const child=checkoutEntries(root,'源码')
  assert.ok(scan.mock.callCount()===2&&scan.mock.calls[1].arguments[0]===source)
  assert.equal(open.mock.callCount(),0)
  // 只把显示所需的相对位置和指纹传给页面；脱敏断言失败时也不打印清单原文。
  const [row]=child.entries
  assert.equal(child.path,'源码')
  assert.deepEqual(child.entries.map(item=>item.path),['源码/'+file])
  assert.match(row.stamp,/^[a-f0-9]{64}$/)
  assert.ok(!/已选样本|未选样本|根目录正文|未勾选|[A-Za-z]:/.test(JSON.stringify([top,child])))
  // 点文件才读取这一个物理对象，正文不应混入同名副本。
  const result=await readCheckoutText(root,row.path,row.stamp)
  assert.ok(result.text==='已选样本')
  assert.match(result.version,/^[a-f0-9]{64}$/)
  assert.ok(open.mock.callCount()===1&&open.mock.calls[0].arguments[0]===join(source,file))
})

test('FILE-01 同名同内容副本、同名替换及原地编辑都不能沿用旧清单',async t=>{
  const {root}=fixture(t),a=folder(root,'甲'),b=folder(root,'乙')
  const path=join(a,file)
  fs.writeFileSync(path,'虚构初稿')
  fs.writeFileSync(join(b,file),'虚构初稿')
  const [first]=checkoutEntries(root,'甲').entries,[copy]=checkoutEntries(root,'乙').entries
  assert.notEqual(first.stamp,copy.stamp)
  await assert.rejects(readCheckoutText(root,copy.path,first.stamp),changed)
  // 原文件移走后即使在同一位置写入相同字节，仍然是另一对象，需要重新选择。
  fs.renameSync(path,join(a,'原件.md'))
  fs.writeFileSync(path,'虚构初稿')
  await assert.rejects(readCheckoutText(root,first.path,first.stamp),changed)
  const replacement=checkoutEntries(root,'甲').entries.find(row=>row.name===file)!
  assert.notEqual(replacement.stamp,first.stamp)
  // 原地追加使内容版本变化。对照新清单，既要拒绝旧版本，又要允许用户重新打开新版。
  fs.appendFileSync(path,'第二段')
  await assert.rejects(readCheckoutText(root,replacement.path,replacement.stamp),changed)
  const next=checkoutEntries(root,'甲').entries.find(row=>row.name===file)!
  assert.equal((await readCheckoutText(root,next.path,next.stamp)).text,'虚构初稿第二段')
})

test('FILE-01 已读到字节但同一句柄的文件发生变化时，丢弃整份预览',async t=>{
  const {root}=fixture(t),path=join(root,file)
  fs.writeFileSync(path,'虚构原版')
  const [row]=checkoutEntries(root,'').entries
  const read=fs.readSync
  // 在一次实际读取和随后句柄复核之间插入原地变更，避免仅凭阅读前的清单身份放行。
  const probe=t.mock.method(fs,'readSync',(...args:Parameters<typeof read>)=>{
    const size=read(...args)
    fs.appendFileSync(path,'虚构改动')
    return size
  })
  syncBuiltinESMExports()
  await assert.rejects(readCheckoutText(root,file,row.stamp),changed)
  assert.equal(probe.mock.callCount(),1)
})

test('FILE-01 原句柄内容未变但显示路径已被替换时，不能交付旧内容',async t=>{
  const {root}=fixture(t),path=join(root,file)
  fs.writeFileSync(path,'虚构原版')
  const [row]=checkoutEntries(root,'').entries
  const close=fs.closeSync
  // 在句柄复核和最终路径复核之间替换原件。只拦截一次关闭，避免测试写新件时再次触发。
  const probe=t.mock.method(fs,'closeSync',(fd:number)=>{
    close(fd)
    fs.renameSync(path,join(root,'移走的原件.md'))
    fs.writeFileSync(path,'虚构新版')
  },{times:1})
  syncBuiltinESMExports()
  // 文件尚可按同一名称打开，旧入口仍必须失效；只有重新核对后的版本能显示。
  await assert.rejects(readCheckoutText(root,file,row.stamp),changed)
  assert.ok(probe.mock.callCount()>=1)
  const current=checkoutEntries(root,'').entries.find(item=>item.name===file)!
  assert.equal((await readCheckoutText(root,file,current.stamp)).text,'虚构新版')
})

test('FILE-01 空文本及恰好一兆字节可读，超限、二进制和错误编码不返回部分文本',async t=>{
  const {root}=fixture(t),limit=1024*1024
  fs.writeFileSync(join(root,'空.txt'),'')
  fs.writeFileSync(join(root,'上限.txt'),Buffer.alloc(limit,65))
  fs.writeFileSync(join(root,'过长.txt'),Buffer.alloc(limit+1,65))
  // 可见前缀不能掩盖后部的空字节或非法 UTF-8，也不能用系统代码页猜测。
  fs.writeFileSync(join(root,'二进制.bin'),Buffer.from([65,66,0,67]))
  fs.writeFileSync(join(root,'编码.txt'),Buffer.from([65,66,0xc3,0x28]))
  assert.equal((await readCheckoutText(root,'空.txt')).text,'')
  assert.equal((await readCheckoutText(root,'上限.txt')).text.length,limit)
  const open=t.mock.method(fs,'openSync')
  syncBuiltinESMExports()
  // 超限在大小检查处就应拒绝，不能先把内容读入内存再截断交付。
  await assert.rejects(readCheckoutText(root,'过长.txt'),unsupported)
  assert.equal(open.mock.callCount(),0)
  await assert.rejects(readCheckoutText(root,'二进制.bin'),unsupported)
  await assert.rejects(readCheckoutText(root,'编码.txt'),unsupported)
})

test('FILE-01 隐藏项、密钥、依赖及构建产物只计数，手填路径也不能访问',async t=>{
  const {root}=fixture(t)
  const files=['.env.local','证书.pem','credentials.json','服务密钥.txt','TOKEN.txt']
  const dirs=['node_modules','Vendor','dist','.ssh']
  for (const name of files) fs.writeFileSync(join(root,name),'排除标记')
  for (const name of dirs) fs.writeFileSync(join(folder(root,name),file),'排除标记')
  fs.writeFileSync(join(root,file),'安全示例')
  const open=t.mock.method(fs,'openSync')
  syncBuiltinESMExports()
  // 不公开被跳过的名称和正文，排除数量对应当前目录项而非递归内容总数。
  const layer=checkoutEntries(root,'')
  assert.deepEqual(layer.entries.map(item=>item.name),[file])
  assert.equal(layer.skipped,files.length+dirs.length)
  await forbidden(root,[...files,...dirs.map(name=>name+'/'+file)])
  for (const name of dirs) assert.throws(()=>checkoutEntries(root,name),denied)
  assert.equal(open.mock.callCount(),0)
})

test('FILE-01 子仓目录与工作树指针只标边界，不遍历内部文件或跟随指针',async t=>{
  const {root,other}=fixture(t),repo=folder(root,'子仓'),tree=folder(root,'工作树')
  folder(repo,'.git')
  fs.writeFileSync(join(tree,'.git'),'gitdir: '+other)
  for (const target of [repo,tree,other]) fs.writeFileSync(join(target,file),'边界外标记')
  const open=t.mock.method(fs,'openSync'),scan=t.mock.method(fs,'opendirSync')
  syncBuiltinESMExports()
  // 两种 Git 标记都只看其存在性，不读取文件内容或把父目录授权延伸到独立检出。
  const list=checkoutEntries(root,'')
  assert.equal(list.entries.length,2)
  for (const name of ['子仓','工作树']) {
    assert.equal(list.entries.find(item=>item.name===name)?.kind,'nested')
    assert.throws(()=>checkoutEntries(root,name),denied)
    await forbidden(root,[name,name+'/'+file,name+'/已删.txt'])
  }
  assert.equal(open.mock.callCount(),0)
  assert.ok(scan.mock.callCount()===1&&scan.mock.calls[0].arguments[0]===root)
})

test('FILE-01 目录或祖先替换成越界链接后，旧清单与缺失末段都不能越过链接',async t=>{
  const {root,other}=fixture(t),sub=folder(root,'目录')
  fs.writeFileSync(join(sub,file),'原始样本')
  fs.writeFileSync(join(other,file),'未选样本')
  const [old]=checkoutEntries(root,'目录').entries
  fs.renameSync(sub,join(root,'原目录'))
  fs.symlinkSync(other,sub,'junction')
  const open=t.mock.method(fs,'openSync')
  syncBuiltinESMExports()
  // 根清单跳过链接，直接打开与旧清单指向它时均拒绝。同级普通目录仍可见。
  const list=checkoutEntries(root,'')
  assert.equal(list.skipped,1)
  assert.deepEqual(list.entries.map(row=>row.name),['原目录'])
  assert.throws(()=>checkoutEntries(root,'目录'),denied)
  await assert.rejects(readCheckoutText(root,old.path,old.stamp),denied)
  await forbidden(root,['目录','目录/'+file,'目录/子目录/已删.txt'])
  // 普通已删项仍可用于范围内的 Git 对照，但文件预览不能把已删除解释为有效空文本。
  fs.unlinkSync(join(root,'原目录',file))
  assert.equal(permittedPath(root,'原目录/'+file),true)
  await assert.rejects(readCheckoutText(root,'原目录/'+file),changed)
  assert.equal(open.mock.callCount(),0)
})

test('FILE-01 硬链接不读取、不列名，也不妨碍同级独立文件展示',async t=>{
  const {root,other}=fixture(t)
  fs.writeFileSync(join(other,file),'未选样本')
  fs.linkSync(join(other,file),join(root,'指向别处.md'))
  fs.writeFileSync(join(root,file),'独立样本')
  const open=t.mock.method(fs,'openSync')
  syncBuiltinESMExports()
  // 即使链接名与路径都像普通文件，多份入口指向同一对象时仍不可直接预览或纳入差异。
  await forbidden(root,['指向别处.md'])
  const list=checkoutEntries(root,'')
  assert.equal(list.skipped,1)
  assert.deepEqual(list.entries.map(row=>row.name),[file])
  assert.equal(open.mock.callCount(),0)
})

test('FILE-01 Windows 设备、备用数据流、短路径和非规范相对段均在访问磁盘前拒绝',async t=>{
  const {root}=fixture(t)
  // 探针不调用真实文件系统，即使校验回退也不允许用这些保留名称探测设备、流或其他位置。
  const stat=t.mock.method(fs,'lstatSync',()=>undefined)
  syncBuiltinESMExports()
  await forbidden(root,['CON','con.txt','nul .txt','PRN','aux.log','COM1','LPT².txt','CONIN$','CONOUT$',
    '正文.txt:附加内容','子层/正文.txt::$DATA','NODE_M~1/样本.js','字段~12.md','结尾.','结尾 ',
    '子层/../其他','/根','C:/文件','目录\\名称','目录//名称','控制\u0001字符','长'.repeat(4097)])
  assert.equal(stat.mock.callCount(),0)
  // 用普通缺失项证明探针确实能观察到文件系统调用，排除拦截器没有接入时的假阴性。
  assert.equal(permittedPath(root,'普通缺失项.txt'),true)
  assert.equal(stat.mock.callCount(),1)
})
