import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chmodSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,
  renameSync,rmdirSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {permittedPath} from '../desktop/checkoutFiles'
import {checkoutDiff,checkoutStatus,type GitInput} from '../desktop/checkoutGit'
import {isolated} from '../desktop/checkoutGitRun'
import {gitScope} from '../desktop/checkoutGitScope'
import {directory} from '../desktop/projectIndex'

const git=process.env.BANDI_TEST_GIT
const options={skip:git?false:'未提供本轮隔离验证所需的 Git 绝对路径。'}
const file='字段 说明.txt'

/** Windows 下 Git 对象默认只读，整树回收会报权限不足。只解除本例普通文件的只读标记，不跟随任何链接。 */
function release(dir:string) {
  for (const entry of readdirSync(dir,{withFileTypes:true})) {
    const path=join(dir,entry.name)
    if (entry.isSymbolicLink()) unlinkSync(path)
    else if (entry.isDirectory()) release(path)
    else {
      // 硬链接可能指向其他来源，拒绝通过它改变权限。只在当前新建目录内回收独占样本。
      assert.equal(lstatSync(path).nlink,1)
      if (process.platform==='win32') chmodSync(path,0o600)
      unlinkSync(path)
    }
  }
  rmdirSync(dir)
}

/** 创建全新合成父目录，工具由测试入口显式传入。既不搜索工作区，也不读取用户的 Git 配置或凭据。 */
function fixture(t:TestContext) {
  const parent=realpathSync(tmpdir()),base=mkdtempSync(join(parent,'bandi-checkout-git-'))
  const root=join(base,'项目甲'),empty=join(base,'空模板'),origin=directory(base)
  mkdirSync(root)
  mkdirSync(empty)
  t.after(()=>{
    // 仅回收本例临时父目录；身份变化或目录被移动时直接失败，不跟随重定向删除。
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,origin.identity)
    release(base)
  })
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:base,USERPROFILE:base,
    XDG_CONFIG_HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(base,'空配置'),GIT_ATTR_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CEILING_DIRECTORIES:base,LC_ALL:'C'}
  /** 仅为本轮临时样本建立本地基准，不接收外部命令，不配置远端或修改全局选项。 */
  function setup(...args:string[]) {
    assert.ok(git&&isAbsolute(git))
    return execFileSync(git,['-c','user.name=sample','-c','user.email=demo@example.invalid',
      '-c','core.hooksPath='+empty,'-c','core.autocrlf=false',...args],{env,cwd:root,windowsHide:true,
      timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']})
  }
  /** 将样本当前物理目录作为授权身份；主检出另行勾选后才允许读取共享对象。 */
  function input(path=root,allowedRoots:string[]=[]):GitInput {
    const id=directory(path).identity
    return {git,root:path,allowedRoots,allow:item=>permittedPath(path,item),verify:()=>{
      if (directory(path).identity!==id) throw Error('SOURCE_CHANGED')
    }}
  }
  /** 即使已有系统模板也仅用本例的空目录初始化，避免把外部钩子带入样本。 */
  function init() {
    setup('init','-b','main','--template='+empty)
  }
  /** 首个提交仅含一个中文空格文件，作为同名检出、删除和指针隔离的共同对照。 */
  function baseline() {
    init()
    writeFileSync(join(root,file),'初始内容\n')
    setup('add','--',file)
    setup('commit','-m','仅本轮合成基准')
  }
  return {root,base,input,init,setup,baseline}
}

test('无仓不向上查找，不提供工具时不从搜索路径补取 Git',async t=>{
  const {root,input}=fixture(t)
  assert.equal((await checkoutStatus(input())).state,'none')
  mkdirSync(join(root,'.git'))
  assert.equal((await checkoutStatus({...input(),git:undefined})).state,'unavailable')
  await assert.rejects(checkoutDiff(input(),'../字段.txt',''),/SCOPE_DENIED/)
})

test('同一文件暂存和未暂存分别展示，删除和新增明确来源，重新保存后拒绝旧清单',options,async t=>{
  const {root,input,baseline,setup}=fixture(t)
  baseline()
  const selected=input()
  const clean=await checkoutStatus(selected)
  assert.equal(clean.state,'ready')
  assert.deepEqual(clean.changes,[])
  assert.equal(clean.branch,'main')
  assert.equal(clean.head,setup('rev-parse','HEAD').trim())
  // 同一文件保留提交、索引、工作区三个版本，不能通过仅比较 HEAD 来掩盖中间变化。
  writeFileSync(join(root,file),'暂存内容\n')
  setup('add','--',file)
  writeFileSync(join(root,file),'未暂存内容\n')
  writeFileSync(join(root,'新增.txt'),'新增示例\n')
  const status=await checkoutStatus(selected)
  assert.deepEqual(status.changes.find(item=>item.path===file),{path:file,staged:'M',unstaged:'M'})
  assert.deepEqual(status.changes.find(item=>item.path==='新增.txt'),{path:'新增.txt',staged:'',unstaged:'?'})
  const diff=await checkoutDiff(selected,file,status.stamp)
  assert.match(diff.source,/工作区全部变化/)
  assert.match(diff.staged!,/-初始内容\n\+暂存内容/)
  assert.match(diff.unstaged!,/-暂存内容\n\+未暂存内容/)
  assert.match((await checkoutDiff(selected,'新增.txt',status.stamp)).unstaged!,/\+新增示例/)
  // 外部删除后旧引用失效；已删除文件无可预览原件，差异仍须来自索引里的对应原文。
  unlinkSync(join(root,file))
  await assert.rejects(checkoutDiff(selected,file,status.stamp),/SOURCE_CHANGED/)
  const removed=await checkoutStatus(selected)
  assert.equal(removed.changes.find(row=>row.path===file)?.unstaged,'D')
  assert.match((await checkoutDiff(selected,file,removed.stamp)).unstaged!,/-暂存内容/)
  setup('add','-u')
  const staged=await checkoutStatus(selected)
  assert.equal(staged.changes.find(row=>row.path===file)?.staged,'D')
  assert.match((await checkoutDiff(selected,file,staged.stamp)).staged!,/-初始内容/)
  // 同一相对路径下的删除和重新创建必须同时可见，不能把新文本当成已删除版本或给两行重复入口。
  writeFileSync(join(root,file),'同名新文本\n')
  const again=await checkoutStatus(selected)
  assert.deepEqual(again.changes.filter(row=>row.path===file),[{path:file,staged:'D',unstaged:'?'}])
  const both=await checkoutDiff(selected,file,again.stamp)
  assert.match(both.staged!,/-初始内容/)
  assert.equal(both.unstaged,'+同名新文本\n')
})

test('未有提交可看暂存新增，二进制或不可确认编码不以文本形式回传',options,async t=>{
  const {root,input,init,setup}=fixture(t)
  init()
  writeFileSync(join(root,file),'没有前一版\n')
  writeFileSync(join(root,'图像.dat'),Buffer.from([1,0,2,3]))
  setup('add','--',file,'图像.dat')
  writeFileSync(join(root,'坏编码.dat'),Buffer.from([255,255,254]))
  const status=await checkoutStatus(input())
  assert.equal(status.state,'ready')
  assert.equal(status.head,null)
  assert.equal(status.branch,'main')
  assert.equal(status.changes.find(row=>row.path===file)?.staged,'A')
  assert.match((await checkoutDiff(input(),file,status.stamp)).staged!,/\+没有前一版/)
  // 同时覆盖已暂存二进制和未跟踪编码失败，两条入口都不得回传部分可读内容。
  for (const name of ['图像.dat','坏编码.dat']) {
    const diff=await checkoutDiff(input(),name,status.stamp)
    assert.equal(diff.binary,true)
    assert.ok(diff.reason)
    assert.equal(diff.staged,undefined)
    assert.equal(diff.unstaged,undefined)
  }
})

test('同仓双检出各自绑定分支和同名文件，主仓取消勾选或反向登记错误时拒绝访问',options,async t=>{
  const {root,base,input,baseline,setup}=fixture(t)
  baseline()
  const other=join(base,'项目乙')
  setup('worktree','add','-b','review',other)
  writeFileSync(join(root,file),'甲的内容\n')
  writeFileSync(join(other,file),'乙的内容\n')
  // 正向指针不能自行授予主仓权限。获得两份目录授权后，仍按各自检出身份定位。
  await assert.rejects(checkoutStatus(input(other)),/SCOPE_DENIED/)
  const a=input(root,[other]),b=input(other,[root])
  const first=await checkoutStatus(a),second=await checkoutStatus(b)
  assert.deepEqual([first.branch,second.branch],['main','review'])
  assert.equal(first.head,second.head)
  assert.notEqual(first.stamp,second.stamp)
  assert.equal(second.worktree,other)
  assert.match((await checkoutDiff(a,file,first.stamp)).unstaged!,/\+甲的内容/)
  assert.match((await checkoutDiff(b,file,second.stamp)).unstaged!,/\+乙的内容/)
  await assert.rejects(checkoutDiff(b,file,first.stamp),/SOURCE_CHANGED/)
  // 伪造回指只改本轮合成登记，不能使甲的索引落入乙窗口。
  const admin=readFileSync(join(other,'.git'),'utf8').trim().slice(8)
  assert.equal(dirname(dirname(realpathSync(admin))),join(root,'.git'))
  writeFileSync(join(admin,'gitdir'),join(root,'.git'))
  await assert.rejects(checkoutStatus(b),/SCOPE_DENIED/)
})

test('分离头指针和已打包分支按真实提交显示，切换分支后旧引用失效',options,async t=>{
  const {root,input,baseline,setup}=fixture(t)
  baseline()
  setup('pack-refs','--all')
  writeFileSync(join(root,file),'本地待核\n')
  const first=await checkoutStatus(input())
  assert.equal(first.branch,'main')
  assert.ok(first.head)
  setup('checkout','--detach',first.head)
  const second=await checkoutStatus(input())
  assert.equal(second.branch,'分离头指针')
  assert.equal(second.head,first.head)
  await assert.rejects(checkoutDiff(input(),file,first.stamp),/SOURCE_CHANGED/)
})

test('父目录排除链接、秘密、依赖和嵌套独立仓；目录原位替换后拒绝旧授权',options,async t=>{
  const {root,base,input,baseline,setup}=fixture(t)
  baseline()
  const prior=input(),outside=join(base,'未选择')
  mkdirSync(outside)
  writeFileSync(join(outside,file),'越界样例')
  symlinkSync(outside,join(root,'链接'),'junction')
  // 只在本轮新仓内再造嵌套入口，未知子仓指针不能被父仓当作普通文件展开。
  mkdirSync(join(root,'独立'))
  setup('init','--template='+join(base,'空模板'),join(root,'独立'))
  mkdirSync(join(root,'node_modules'))
  for (const path of ['独立/独立.txt','node_modules/依赖.txt','secret.txt']) writeFileSync(join(root,path),'排除样例')
  writeFileSync(join(root,'可见.txt'),'获准样例')
  const status=await checkoutStatus(prior)
  assert.deepEqual(status.changes.map(row=>row.path),['可见.txt'])
  for (const path of ['../未选择/字段 说明.txt','链接/字段 说明.txt','独立/独立.txt','node_modules/依赖.txt','secret.txt'])
    await assert.rejects(checkoutDiff(prior,path,status.stamp),/SCOPE_DENIED/)
  // 单独绑定子仓后才允许看子仓内容，物理根更换时同名目录不是原始授权。
  const sub=await checkoutStatus(input(join(root,'独立')))
  assert.deepEqual(sub.changes.map(row=>row.path),['独立.txt'])
  renameSync(root,join(base,'旧目录'))
  mkdirSync(root)
  await assert.rejects(checkoutStatus(prior),/SOURCE_CHANGED/)
})

test('原来已跟踪的文件遇到父目录链接、嵌套仓或已删敏感项时，不显示旧名称和删除正文',options,async t=>{
  const {base,root,input,init,setup}=fixture(t)
  init()
  for (const name of ['替换','嵌套','正常']) mkdirSync(join(root,name))
  const skipped=['替换/样例.txt','嵌套/样例.txt','密钥.txt']
  const deleted='正常/样例.txt'
  for (const path of [...skipped,deleted]) writeFileSync(join(root,path),'合成记录\n')
  setup('add','--',...skipped,deleted)
  setup('commit','-m','合成已跟踪项')
  // 原权限只能解释当时的来源，父级改为链接或独立仓后必须挡在原仓之外。普通已删文件仍可定位。
  renameSync(join(root,'替换'),join(base,'范围外'))
  symlinkSync(join(base,'范围外'),join(root,'替换'),'junction')
  setup('init','--template='+join(base,'空模板'),join(root,'嵌套'))
  unlinkSync(join(root,'密钥.txt'))
  unlinkSync(join(root,deleted))
  const status=await checkoutStatus(input())
  assert.deepEqual(status.changes,[{path:deleted,staged:'',unstaged:'D'}])
  for (const path of skipped) await assert.rejects(checkoutDiff(input(),path,status.stamp),/SCOPE_DENIED/)
  assert.match((await checkoutDiff(input(),deleted,status.stamp)).unstaged!,/-合成记录/)
})

test('异步查询中途失权不返回原文件或差异，伪造的工作树指针不访问未获准主仓',options,async t=>{
  const {base,root,input,baseline}=fixture(t)
  baseline()
  writeFileSync(join(root,file),'等待失权\n')
  const current=await checkoutStatus(input())
  let active=true
  const pending=checkoutDiff({...input(),verify:()=>{if(!active) throw Error('SCOPE_DENIED')}},file,current.stamp)
  active=false
  await assert.rejects(pending,/SCOPE_DENIED/)
  // 只登记伪造指针而不创建目标目录，必须在接触该路径前按授权拒绝。
  const link=join(base,'假检出')
  mkdirSync(link)
  writeFileSync(join(link,'.git'),'gitdir: '+join(base,'未选择','.git','worktrees','关联')+'\n')
  await assert.rejects(checkoutStatus(input(link,[root])),/SCOPE_DENIED/)
})

test('不执行仓库过滤器、监控或外部差异，不写原索引，禁止替代对象库',options,async t=>{
  const {root,input,baseline,setup}=fixture(t)
  baseline()
  const index=join(root,'.git','index')
  const before=readFileSync(index),mtime=lstatSync(index,{bigint:true}).mtimeNs
  // 测试标记只会写入本次新建的虚构仓库，禁止任何真实应用命令和网络工具。
  const probe='echo unexpected > trigger.txt'
  const marker=join(root,'trigger.txt')
  writeFileSync(join(root,'.gitattributes'),'*.txt filter=probe diff=probe\n')
  for (const key of ['filter.probe.clean','diff.probe.textconv','diff.external','core.fsmonitor'])
    setup('config','--local',key,probe)
  writeFileSync(join(root,file),'修改后\n')
  const status=await checkoutStatus(input())
  assert.equal(status.state,'ready')
  assert.match((await checkoutDiff(input(),file,status.stamp)).unstaged!,/\+修改后/)
  assert.equal(existsSync(marker),false)
  assert.deepEqual(readFileSync(index),before)
  assert.equal(lstatSync(index,{bigint:true}).mtimeNs,mtime)
  assert.equal(existsSync(index+'.lock'),false)
  // 另一对象库的声明本身不代表允许读取。写入后不论目标是否存在都拒绝。
  const info=join(root,'.git','objects','info')
  mkdirSync(info,{recursive:true})
  writeFileSync(join(info,'alternates'),'../../未选择\n')
  await assert.rejects(checkoutStatus(input()),/SCOPE_DENIED/)
})

test('隐藏规则和对象库的硬链接不能借 Git 暗中使用另一份目录的内容',options,async t=>{
  const {base,root,input,baseline}=fixture(t)
  baseline()
  const external=join(base,'未授权的合成规则')
  writeFileSync(external,'*.txt\n')
  mkdirSync(join(root,'资料'))
  writeFileSync(join(root,'资料','新增.txt'),'许可范围内的新增文件')
  // 既有遍历只认普通文件名。把同一对象硬链接至样本库的松散对象路径，核对是否仍能绕过元数据限制。
  const bucket=join(root,'.git','objects','aa')
  mkdirSync(bucket,{recursive:true})
  const paths=['.gitignore','.gitattributes','.gitmodules','资料/.gitignore','资料/.gitattributes']
  for (const entry of [...paths,'.git/objects/aa/'+'a'.repeat(38)]) {
    const path=join(root,entry)
    linkSync(external,path)
    try {await assert.rejects(checkoutStatus(input()),/SCOPE_DENIED/,entry)}
    finally {unlinkSync(path)}
  }
  // 普通忽略文件是 Git 的正常行为，不能因拦截硬链接而禁止合法排除。
  writeFileSync(join(root,'资料','.gitignore'),'新增.txt\n')
  assert.deepEqual((await checkoutStatus(input())).changes,[])
})

test('拒绝伪造的设备名分支、工作树登记与设备式回指，仍允许普通层级分支和相对工作树登记',options,async t=>{
  const {base,root,input,baseline,setup}=fixture(t)
  baseline()
  setup('checkout','-b','feature/字段')
  const head=join(root,'.git','HEAD'),normal=readFileSync(head)
  assert.equal((await checkoutStatus(input())).branch,'feature/字段')
  // 设备名可以带扩展名、空格和上标数字。在拼接元数据路径之前拒绝，不以缺少分支解释为首次提交。
  for (const name of ['AUX.txt','CONIN$','COM¹.log','feature/lpt2','NUL','feature/alias~1']) {
    writeFileSync(head,'ref: refs/heads/'+name+'\n')
    await assert.rejects(checkoutStatus(input()),/SCOPE_DENIED/,name)
  }
  writeFileSync(head,normal)
  const other=join(base,'review')
  // Windows 的隐藏标记不允许直接覆盖。只为这份需要改写指针的虚构工作树关闭隐藏位，不改仓库或全局配置。
  setup('-c','core.hideDotFiles=false','worktree','add','-b','review',other)
  const marker=join(other,'.git'),admin=join(root,'.git','worktrees','review')
  // 相对指针与反向登记必须指向同一对真实目录，专门构造一份合法相对登记作为正向对照。
  writeFileSync(marker,'gitdir: ../项目甲/.git/worktrees/review\n')
  writeFileSync(join(admin,'gitdir'),'../../../../review/.git\n')
  const selected=input(other,[root])
  assert.equal((await checkoutStatus(selected)).branch,'review')
  // 带设备名前缀的回指即便可通过点段消去，也不能当作可信授权。检查后恢复这份合成相对登记。
  writeFileSync(join(admin,'gitdir'),'NUL/../../../../../review/.git\n')
  await assert.rejects(checkoutStatus(selected),/SCOPE_DENIED/)
  writeFileSync(join(admin,'gitdir'),'../../../../review/.git\n')
  writeFileSync(marker,'gitdir: ../项目甲/.git/worktrees/con.txt\n')
  await assert.rejects(checkoutStatus(selected),/SCOPE_DENIED/)
})

test('检查清单后根属性变化不得沿用原差异，独立子仓的规则仍不进入父仓',options,async t=>{
  const {base,root,input,baseline,setup}=fixture(t)
  baseline()
  const child=join(root,'独立')
  mkdirSync(child)
  setup('init','--template='+join(base,'空模板'),child)
  const rule=join(base,'模拟外部规则'),linked=join(child,'.gitattributes')
  writeFileSync(rule,'*.txt -diff\n')
  linkSync(rule,linked)
  try {
    // 不查未选嵌套仓。根规则在清单签发后被替换，即使字段文件本身没有更新也不能继续套用旧起点。
    writeFileSync(join(root,file),'新文本\n')
    const status=await checkoutStatus(input())
    assert.equal(status.state,'ready')
    writeFileSync(join(root,'.gitattributes'),'*.txt -diff\n')
    await assert.rejects(checkoutDiff(input(),file,status.stamp),/SOURCE_CHANGED/)
  } finally {unlinkSync(linked)}
})

test('跨次差异须复核获准路径祖先的属性和忽略规则，不扫描邻近未选目录',options,async t=>{
  const {root,input,baseline}=fixture(t)
  baseline()
  const dir=join(root,'资料'),path='资料/报告/字段.txt'
  mkdirSync(join(dir,'报告'),{recursive:true})
  writeFileSync(join(root,path),'本地新增\n')
  writeFileSync(join(dir,'报告','同层.txt'),'同一组祖先\n')
  // 同一个普通文件始终可见。只变动祖先规则，不能借“已忽略该文件”造成的路径消失冒充凭据失效。
  const first=await checkoutStatus(input())
  writeFileSync(join(dir,'.gitattributes'),'*.txt text\n')
  await assert.rejects(checkoutDiff(input(),path,first.stamp),/SOURCE_CHANGED/)
  const second=await checkoutStatus(input())
  assert.notEqual(first.stamp,second.stamp)
  assert.deepEqual(first.changes,second.changes)
  writeFileSync(join(dir,'报告','.gitignore'),'未选.txt\n')
  await assert.rejects(checkoutDiff(input(),path,second.stamp),/SOURCE_CHANGED/)
  const third=await checkoutStatus(input())
  assert.notEqual(second.stamp,third.stamp)
  assert.deepEqual(second.changes,third.changes)
  // 依赖目录下的同名规则不在授权集合，变动后仍能用当前有效清单打开原件。
  mkdirSync(join(root,'node_modules'))
  writeFileSync(join(root,'node_modules','.gitattributes'),'*.txt -diff\n')
  assert.equal((await checkoutDiff(input(),path,third.stamp)).unstaged,'+本地新增\n')
})

test('单次读取的两条 Git 查询之间，属性改变、文件变成目录或新增替代库均中断本轮',options,async t=>{
  const {root,input,baseline}=fixture(t)
  baseline()
  const folder=join(root,'资料')
  mkdirSync(folder)
  const selected=input(),path='资料/文件.txt'
  writeFileSync(join(root,path),'本轮样例')
  const command=['status','--porcelain=v1','-z','-uall','--no-renames','--ignore-submodules=all','--',path]
  // 直接在隔离读取的命令间隙更换样本，不靠定时器碰撞窗口，也不启动任何实际业务。
  await isolated(selected,gitScope(selected)!,git!,async run=>{
    await run(command)
    writeFileSync(join(folder,'.gitattributes'),'*.txt -diff\n')
    await assert.rejects(run(command),/SOURCE_CHANGED/)
  })
  await isolated(selected,gitScope(selected)!,git!,async run=>{
    await run(command)
    unlinkSync(join(root,path))
    mkdirSync(join(root,path))
    await assert.rejects(run(command),/SOURCE_CHANGED/)
  })
  // 原对象库核过一次后仍可能增加替代路径。只写合成无效位置，要求下一条 Git 命令发出前拦截。
  await isolated(selected,gitScope(selected)!,git!,async run=>{
    await run(['ls-files','--cached','-z'])
    writeFileSync(join(root,'.git','objects','info','alternates'),'../../未选择\n')
    await assert.rejects(run(['ls-files','--cached','-z']),/SCOPE_DENIED/)
  })
})
