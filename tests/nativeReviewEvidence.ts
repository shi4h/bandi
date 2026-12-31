import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,realpathSync,renameSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {localGit} from '../desktop/nativeCheckout'
import {reviewEvidence,safeText} from '../desktop/nativeReviewEvidence'
import {directory} from '../desktop/projectIndex'
import {releaseGitSample} from './reviewRepo'

const git=process.env.BANDI_TEST_GIT
const windowsGit={skip:process.platform==='win32'&&git?false:'仅在显式提供本机 Git 的 Windows 隔离测试中查仓。'}
const denied=/^Error: 未能核实本次复核的完整文件和变更，请检查所选文件及项目范围。$/

/** 每例独立创建虚构项目和空白模板。只从本例建立的目录取得授权，不访问已安装客户库和原工作树。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-review-')),id=directory(base).identity
  const root=join(base,'样本根'),empty=join(base,'空模板'),previous=process.env.PATH
  mkdirSync(root)
  mkdirSync(empty)
  // 查仓仅允许测试显式提供的绝对安装位置；非仓测试完全去掉查找路径，确保不依赖个人环境。
  process.env.PATH=''
  t.after(()=>{
    if(previous===undefined)delete process.env.PATH
    else process.env.PATH=previous
    // 回收前重验临时目录身份，不跟随同名替换后的路径。
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,id)
    // Electron 回收 Git 的只读对象曾报 EPERM，仅在核实本例原根后复用逐件处理。
    releaseGitSample(base)
  })
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:base,USERPROFILE:base,
    XDG_CONFIG_HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(base,'空配置'),GIT_ATTR_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CEILING_DIRECTORIES:base,LC_ALL:'C'}
  /** 限定为本例合成仓初始化和修改索引，禁用钩子、全局配置及远端，不执行项目代码。 */
  function setup(...args:string[]) {
    assert.ok(git&&isAbsolute(git))
    process.env.PATH=dirname(git)
    execFileSync(git,['-c','user.name=sample','-c','user.email=demo@example.invalid',
      '-c','core.hooksPath='+empty,'-c','core.autocrlf=false',...args],{env,cwd:root,windowsHide:true,
      timeout:10000,stdio:['ignore','pipe','pipe']})
  }
  /** 为当前虚构样本建立单个提交；故意使用与正文不同的说明，防止提交信息混入材料。 */
  function baseline(text='旧内容\n') {
    setup('init','-b','main','--template='+empty)
    writeFileSync(join(root,'app.ts'),text)
    setup('add','--','app.ts')
    setup('commit','-m','仅限本机的虚构提交说明')
  }
  return {root,project:directory(root),setup,baseline}
}

test('无仓只给明确点名的完整原件和起始行，不携带其他目录、依赖、隐藏信息或根身份',async t=>{
  const {root,project}=fixture(t)
  mkdirSync(join(root,'src'))
  writeFileSync(join(root,'src','app.ts'),'第一行\n第二行\n')
  writeFileSync(join(root,'README.md'),'不在问题中')
  writeFileSync(join(root,'package.json'),'{"name":"仅供本机"}')
  writeFileSync(join(root,'.env'),'虚构隐藏内容')
  const result=await reviewEvidence(project,'请复核 src/app.ts 的两行内容')
  assert.deepEqual(result.files,['src/app.ts'])
  assert.deepEqual(JSON.parse(result.materials),{files:[{path:'src/app.ts',line:1,text:'第一行\n第二行\n',partial:false}],git:false,changes:[]})
  assert.equal(await result.current(),true)
  // 替换为相同字节也不能复用，外部修改返回的展示数组不会改变原件清单。
  result.files.splice(0)
  renameSync(join(root,'src','app.ts'),join(root,'旧样本'))
  writeFileSync(join(root,'src','app.ts'),'第一行\n第二行\n')
  assert.equal(await result.current(),false)
})

test('用户指定文件并给出表达式时，成员调用不是另一个文件，真正的缺件和未点名情况仍不得扩大范围',async t=>{
  const {root,project}=fixture(t)
  writeFileSync(join(root,'row.mjs'),'旧列序')
  writeFileSync(join(root,'other.mjs'),'其他资料')
  const expression="export const row = (a, b) => [a, b].join(',');"
  assert.deepEqual((await reviewEvidence(project,'仅修改 row.mjs 为 '+expression)).files,['row.mjs'])
  for(const prefix of ['','请改 row.mjs 和 lost.mjs','请改 row.mjs 和 .env'])
    await assert.rejects(reviewEvidence(project,prefix+' '+expression),denied)
})

test('项目问题可复用正文选材；依赖清单不外送，点名缺件、敏感、重名或截断时不回退',async t=>{
  const {root,project}=fixture(t)
  writeFileSync(join(root,'package.json'),'{"name":"本机专用"}')
  writeFileSync(join(root,'README.md'),'虚构说明')
  writeFileSync(join(root,'app.ts'),'虚构任务')
  const {files}=await reviewEvidence(project,'核对本项目')
  assert.deepEqual(files.sort(),['README.md','app.ts'])
  // 猜错范围或读不全时不交给另一份同名源码，也不能转成默认问答。
  mkdirSync(join(root,'src'))
  writeFileSync(join(root,'src','app.ts'),'同名不能代替')
  writeFileSync(join(root,'long.ts'),'字'.repeat(12001))
  writeFileSync(join(root,'sample.ts'),'api_key=本例虚构占位')
  for(const name of ['package.json','app.ts','long.ts','sample.ts','lost.ts','other/app.ts','.env','../app.ts'])
    await assert.rejects(reviewEvidence(project,'请核对 '+name),denied)
  await assert.rejects(reviewEvidence({...project,identity:'非本次'},'README.md'),denied)
})

test('疑似绝对位置、凭据和不可见控制字符只给固定拒绝原因',()=>{
  for(const text of ['引用 C:\\虚构\\内容','file:///虚构/样本','Authorization: 虚构','token=虚构','示例\u202e隐藏'])
    assert.throws(()=>safeText(text),/^Error: REVIEW_PRIVATE$/)
})

test('中文点名不能扩大到默认清单；复验期间正文变化或改回不得复用旧核对',async t=>{
  const {root,project}=fixture(t)
  mkdirSync(join(root,'src'))
  writeFileSync(join(root,'README.md'),'未点名')
  const path=join(root,'src','说明.md')
  writeFileSync(path,'本题')
  const evidence=await reviewEvidence(project,'请核对说明.md')
  assert.deepEqual(evidence.files,['src/说明.md'])
  await assert.rejects(reviewEvidence(project,'请核对缺少.md'),denied)
  await assert.rejects(reviewEvidence(project,'请核对 other\\说明.md'),denied)
  writeFileSync(path,'改动')
  assert.equal(await evidence.current(),false)
  writeFileSync(path,'本题')
  assert.equal(await evidence.current(),false)
})

test('约定范围内的文件逐个可读但合计超限时拒绝，不按字节截断',async t=>{
  const {root,project}=fixture(t)
  for(const name of ['a.ts','b.ts','c.ts'])writeFileSync(join(root,name),'字'.repeat(8100))
  await assert.rejects(reviewEvidence(project,'核对 a.ts b.ts c.ts'),denied)
})

test('无仓转有仓、指针、无工具和换根时均不可采信原材料',async t=>{
  const {root,project}=fixture(t)
  writeFileSync(join(root,'app.ts'),'初始')
  const evidence=await reviewEvidence(project,'app.ts')
  writeFileSync(join(root,'.git'),'gitdir: ../虚构指针')
  assert.equal(await evidence.current(),false)
  await assert.rejects(reviewEvidence(project,'app.ts'),denied)
  // 即使有本层标记也须有工具且能安全打开，旧项目身份不能授权同名新目录。
  renameSync(join(root,'.git'),join(root,'废弃样本'))
  mkdirSync(join(root,'.git'))
  writeFileSync(join(root,'.git','HEAD'),'ref: refs/heads/main\n')
  assert.ok(!localGit().git,'已清空工具目录却仍发现 Git')
  await assert.rejects(reviewEvidence(project,'app.ts'),denied)
  renameSync(root,root+'旧')
  mkdirSync(root)
  writeFileSync(join(root,'app.ts'),'初始')
  await assert.rejects(reviewEvidence(project,'app.ts'),denied)
})

if(git)test('完整同仓仅切换工具目录，无工具时拒绝，恢复已核验 Git 才能读取',async t=>{
  const {project,baseline}=fixture(t)
  baseline()
  const check=async()=>{
    assert.ok(localGit().git===git)
    assert.equal(JSON.parse((await reviewEvidence(project,'app.ts')).materials).git,true)
  }
  await check()
  process.env.PATH=''
  assert.ok(!localGit().git,'完整仓清空工具目录后仍发现 Git')
  await assert.rejects(reviewEvidence(project,'app.ts'),denied)
  process.env.PATH=project.path
  assert.ok(!localGit().git,'项目目录不能替代已核验的工具目录')
  process.env.PATH=dirname(git)
  await check()
})

test('同一独立仓的暂存与未暂存分别给行号和增删，不带提交头及索引；同字节换索引即失效',windowsGit,async t=>{
  const {root,project,setup,baseline}=fixture(t)
  baseline()
  writeFileSync(join(root,'app.ts'),'暂存\n')
  setup('add','--','app.ts')
  writeFileSync(join(root,'app.ts'),'当前\n')
  const evidence=await reviewEvidence(project,'app.ts')
  assert.deepEqual(JSON.parse(evidence.materials),{files:[{path:'app.ts',line:1,text:'当前\n',partial:false}],git:true,
    changes:[{path:'app.ts',staged:'@@ -1 +1 @@\n-旧内容\n+暂存\n',unstaged:'@@ -1 +1 @@\n-暂存\n+当前\n'}]})
  assert.equal(await evidence.current(),true)
  // 同一内容索引被替换时 Git 报告的变更仍相同，也要按原来的物理身份拒绝。
  const index=join(root,'.git','index')
  renameSync(index,index+'旧')
  copyFileSync(index+'旧',index)
  assert.equal(await evidence.current(),false)
})

test('同仓非本次选材的变化必须阻断，不能向审核端静默隐藏',windowsGit,async t=>{
  const {root,project,baseline}=fixture(t)
  baseline()
  const before=await reviewEvidence(project,'app.ts')
  assert.deepEqual(JSON.parse(before.materials).changes,[])
  writeFileSync(join(root,'other.txt'),'未授权')
  assert.equal(await before.current(),false)
  await assert.rejects(reviewEvidence(project,'app.ts'),denied)
})

test('差异中删除的疑似敏感内容仍拒绝，不能只核当前干净版本',windowsGit,async t=>{
  const {root,project,baseline}=fixture(t)
  baseline('secret=虚构样本\n')
  writeFileSync(join(root,'app.ts'),'新的普通内容\n')
  await assert.rejects(reviewEvidence(project,'app.ts'),denied)
})

test('独立仓允许未跟踪原件和首次暂存，明确区分层次并保留末行无换行',windowsGit,async t=>{
  const {root,project,baseline,setup}=fixture(t)
  baseline()
  writeFileSync(join(root,'new.ts'),'第一行\n末行')
  const before=await reviewEvidence(project,'new.ts')
  assert.deepEqual(JSON.parse(before.materials).changes,[{path:'new.ts',staged:'',unstaged:'+第一行\n+末行'}])
  setup('add','--','new.ts')
  assert.equal(await before.current(),false)
  const after=await reviewEvidence(project,'new.ts')
  assert.deepEqual(JSON.parse(after.materials).changes,[{path:'new.ts',staged:'@@ -0,0 +1,2 @@\n+第一行\n+末行\n\\ No newline at end of file\n',unstaged:''}])
})
