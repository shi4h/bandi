import assert from 'node:assert/strict'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {listCandidates,scanDirectory} from '../desktop/projectIndex'

/** 每个用例使用全新虚构父目录，链接目标、仓库标记及排除项也全部留在临时根内。 */
function fixture(){
  return fs.mkdtempSync(join(tmpdir(),'bandi-index-'))
}

/** 在样本根下建立相对路径，返回实际位置用于比对同名目录和枚举轨迹。 */
function folder(root:string,name:string){
  const path=join(root,name)
  fs.mkdirSync(path,{recursive:true})
  return path
}

test('ORG-01 只展开勾选的两项，拒绝越界链接、依赖、密钥和外部 Git 指针',t=>{
  const parent=fixture(),web=folder(parent,'前端'),service=folder(parent,'服务'),third=folder(parent,'小程序')
  const unknown=folder(service,'待确认')
  fs.mkdirSync(join(web,'.git'))
  fs.writeFileSync(join(web,'package.json'),'{"scripts":{"build":"虚构命令"}}')
  fs.writeFileSync(join(web,'tsconfig.json'),'{}')
  // 档案只识别目录与技术栈，不把同名资料的正文视作已授权输入。
  fs.writeFileSync(join(web,'字段说明.md'),'虚构前端字段')
  fs.writeFileSync(join(service,'字段说明.md'),'虚构服务字段')
  // 工作树只识别 .git 文件的存在，内部指向未选项目也不得沿指针读取。
  fs.writeFileSync(join(service,'.git'),'gitdir: '+third)
  fs.writeFileSync(join(service,'pom.xml'),'<project/>')
  fs.writeFileSync(join(third,'go.mod'),'module unseen')
  fs.symlinkSync(third,join(web,'外接'),'junction')
  fs.symlinkSync(web,join(parent,'链接候选'),'junction')
  // 虚构敏感项不能进入索引或诊断。依赖和构建产物内专门放入容易误认的清单。
  for(const name of ['node_modules','vendor','dist','build','secrets','.ssh']){
    fs.writeFileSync(join(folder(web,name),'Cargo.toml'),'[package]')
  }
  for(const name of ['.env.local','auth.pem','credentials.js'])fs.writeFileSync(join(web,name),'虚构标记')
  // 同时监测直接读取文件和经句柄访问两条路径，防止只核对其中一种读取方式。
  const open=t.mock.method(fs,'openSync'),list=t.mock.method(fs,'opendirSync'),stat=t.mock.method(fs,'lstatSync')
  const read=t.mock.method(fs,'readFileSync')
  syncBuiltinESMExports()
  // 阳性对照在扫描前完成，证明目录和文件探针能捕获真实的应用层同步访问。
  fs.closeSync(fs.openSync(join(web,'tsconfig.json'),'r'))
  fs.opendirSync(web).closeSync()
  fs.lstatSync(web)
  fs.readFileSync(join(web,'字段说明.md'),'utf8')
  for(const probe of [open,list,stat,read]){
    assert.equal(probe.mock.callCount(),1)
    probe.mock.resetCalls()
  }
  // 父目录只能给出三个真实候选，此时三项内部均未展开。
  const candidates=listCandidates(parent)
  assert.deepEqual(candidates.map(item=>item.path),[web,third,service])
  assert.deepEqual(list.mock.calls.map(call=>call.arguments[0]),[parent])
  const a=scanDirectory(candidates[0]),b=scanDirectory(candidates[2])
  // 只核验元数据，清单、密钥、同名文件的正文均未打开。
  assert.deepEqual(list.mock.calls.map(call=>call.arguments[0]),[parent,web,service,unknown])
  assert.equal(open.mock.callCount(),0)
  assert.equal(read.mock.callCount(),0)
  assert.ok(!stat.mock.calls.some(call=>/credentials|\.pem|\.env|外接|node_modules/.test(String(call.arguments[0]))))
  assert.doesNotMatch(JSON.stringify([a,b]),/虚构|外接|小程序|credentials|\.env|\.pem|Cargo/)
  // 排除项按类别计数，便于发现依赖或密钥未进入任何模块。
  assert.deepEqual(a.excluded.sort(),['依赖或构建产物 × 4','敏感项 × 4','链接 × 1','隐藏项 × 1'].sort())
  assert.equal(a.modules.length,1)
  assert.deepEqual(a.modules[0].stack,['Node.js','TypeScript'])
  assert.deepEqual(a.modules[0].sources,['package.json','tsconfig.json','.git'])
  // 仓库标记和来源分开显示，无法确认的模块不推断技术栈。
  assert.equal(a.modules[0].repository,'Git')
  assert.equal(b.modules[0].repository,'Git 工作树')
  assert.deepEqual(b.modules[0].stack,['Java · Maven'])
  assert.deepEqual(b.modules[1].stack,['未知'])
  assert.deepEqual(b.modules[1].sources,['待确认'])
})

test('ORG-01 刷新只更新变化模块，局部清单、源码和检出指针变化均可追溯',()=>{
  const parent=fixture(),base=folder(parent,'多仓库')
  const nested=folder(base,'子项/模块'),src=folder(nested,'src'),other=folder(base,'资料')
  fs.writeFileSync(join(nested,'go.mod'),'module example')
  fs.writeFileSync(join(nested,'.git'),'gitdir: ../a')
  fs.writeFileSync(join(src,'entry.go'),'package example')
  // 不同模块含同名清单，来源必须能回到原目录。
  fs.writeFileSync(join(other,'go.mod'),'module other')
  const [candidate]=listCandidates(parent)
  const first=scanDirectory(candidate)
  assert.equal(scanDirectory(candidate,first),first)
  assert.deepEqual(first.modules.map(m=>m.path),['.','子项','子项/模块','资料'])
  // 动到一个模块的代码时，其余条目与索引时点保持原值。
  fs.writeFileSync(join(src,'entry.go'),'package example\nvar n=1')
  const second=scanDirectory(candidate,first)
  assert.notEqual(second.version,first.version)
  assert.notEqual(second.modules[2].version,first.modules[2].version)
  for(const i of [0,1,3])assert.equal(second.modules[i],first.modules[i])
  // 检出指针变化不触碰其目标，只使对应模块的版本失效。
  fs.writeFileSync(join(nested,'.git'),'gitdir: ../changed')
  const third=scanDirectory(candidate,second)
  assert.notEqual(third.modules[2].version,second.modules[2].version)
  assert.equal(third.modules[3],second.modules[3])
  // 清单替换不保留原技术栈。移走后旧模块不可用，其他同名项不能顶替。
  fs.renameSync(join(nested,'go.mod'),join(nested,'pyproject.toml'))
  const fourth=scanDirectory(candidate,third)
  assert.deepEqual(fourth.modules[2].stack,['Python'])
  assert.deepEqual(fourth.modules[2].sources,['子项/模块/pyproject.toml','子项/模块/.git'])
  fs.renameSync(nested,join(parent,'移出'))
  const fifth=scanDirectory(candidate,fourth)
  assert.deepEqual(fifth.modules.map(m=>m.path),['.','子项','资料'])
  assert.equal(fifth.modules[2],first.modules[3])
})

test('ORG-01 同名目录不能混用，原地重建、改为链接或移动均拒绝旧入口',()=>{
  const root=fixture(),a=folder(root,'甲'),b=folder(root,'乙')
  const one=folder(a,'服务'),two=folder(b,'服务')
  for(const dir of [one,two])fs.writeFileSync(join(dir,'go.mod'),'module sample')
  const [left]=listCandidates(a),[right]=listCandidates(b)
  const index=scanDirectory(left)
  // 同名同内容也要按实际位置隔离，禁止回填别处的缓存。
  assert.notEqual(left.identity,right.identity)
  assert.notEqual(index.version,scanDirectory(right).version)
  assert.throws(()=>scanDirectory(right,index),/SOURCE_CHANGED/)
  assert.throws(()=>scanDirectory({...left,path:right.path}),/SOURCE_CHANGED/)
  // 已选目录被移动并原地重建，旧入口不能自动续用新文件。
  fs.renameSync(one,join(root,'旧位置'))
  assert.throws(()=>scanDirectory(left,index),/SOURCE_CHANGED/)
  fs.mkdirSync(one)
  assert.throws(()=>scanDirectory(left,index),/SOURCE_CHANGED/)
  fs.renameSync(one,join(root,'新位置'))
  // 原处换为链接时选择器不再提供候选，直接传入其路径也无效。
  fs.symlinkSync(two,one,'junction')
  assert.deepEqual(listCandidates(a),[])
  assert.throws(()=>listCandidates(one),/SOURCE_CHANGED/)
  assert.throws(()=>scanDirectory(left,index),/SOURCE_CHANGED/)
})

test('ORG-01 子目录替换为越界链接不复用索引，超出预算拒绝不完整结果',()=>{
  const parent=fixture(),repo=folder(parent,'已选'),inside=folder(repo,'组件')
  fs.writeFileSync(join(inside,'Cargo.toml'),'[package]')
  const [candidate]=listCandidates(parent)
  const first=scanDirectory(candidate)
  assert.equal(first.modules.length,2)
  // 子模块改为链接后保留其他模块，撤去旧清单的可见性。
  const outside=join(parent,'未选')
  fs.renameSync(inside,outside)
  fs.symlinkSync(outside,inside,'junction')
  const next=scanDirectory(candidate,first)
  assert.equal(next.modules.length,1)
  assert.deepEqual(next.excluded,['链接 × 1'])
  // 直接选排除目录或相对路径不得枚举。超出扫描深度时不返回先前缓存。
  assert.throws(()=>listCandidates(folder(repo,'node_modules')),/SOURCE_CHANGED/)
  assert.throws(()=>listCandidates('.'),/SOURCE_CHANGED/)
  folder(repo,'a/b/c/d/e/f/g/h/i')
  assert.throws(()=>scanDirectory(candidate,next),/SOURCE_LIMIT/)
})
