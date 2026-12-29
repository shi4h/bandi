import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {createWorktree,gitSummary} from '../desktop/agentWorkspace'
import {directory} from '../desktop/projectIndex'
import {releaseGitSample} from './reviewRepo'

const git=process.env.BANDI_TEST_GIT
const windows=process.platform==='win32'
const withGit={skip:windows&&git?false:'仅适用于提供受信 Git 的 Windows 隔离测试。'}

/** 限定 t 的搜索路径到本次工具目录。既不通过当前目录查找命令，也不改变用户或其他测试进程的环境。 */
function usePath(t:TestContext,path:string) {
  const saved=process.env.PATH
  process.env.PATH=path
  t.after(()=>{if(saved===undefined)delete process.env.PATH;else process.env.PATH=saved})
}

/** 创建本例专属虚构目录及空模板。仅在父根身份仍相同时回收本例目录，Git 不读取个人配置、模板与任何远端。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-workspace-status-'))
  const identity=directory(base).identity
  const root=join(base,'虚构 库'),empty=join(base,'空模板')
  mkdirSync(root)
  mkdirSync(empty)
  t.after(()=>{
    assert.ok(dirname(base)===parent&&directory(base).identity===identity)
    // Electron 回收 Git 的只读对象曾报 EPERM，仅在核实本例原根后复用逐件处理。
    releaseGitSample(base)
  })
  // 仅给本例仓库建立虚构的本地提交，父目录以外不发现 Git 元数据。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:base,USERPROFILE:base,
    XDG_CONFIG_HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(base,'空配置'),GIT_ATTR_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_CEILING_DIRECTORIES:base,LC_ALL:'C'}
  /** 仅 setup 接收本文件内构造的建仓命令。调用正式 gitSummary 时仍须由工作台自己验证工具和目录。 */
  function setup(...args:string[]) {
    assert.ok(git&&isAbsolute(git))
    execFileSync(git,['-c','user.name=sample','-c','user.email=sample@example.invalid',
      '-c','core.hooksPath='+empty,'-c','core.autocrlf=false',...args],{env,cwd:root,windowsHide:true,
      timeout:10000,stdio:'ignore'})
  }
  return {base,root,empty,selected:directory(root),setup}
}

test('Windows 无标记不向上发现仓库，无工具不读指针，也不能据此新建工作树',{skip:!windows},async t=>{
  const {base,root,selected}=fixture(t)
  usePath(t,'')
  mkdirSync(join(base,'.git'))
  assert.equal(await gitSummary(selected),'')
  writeFileSync(join(root,'.git'),'gitdir: ../.git/worktrees/虚构\n')
  assert.match(await gitSummary(selected),/未找到可用的本机 Git/)
  await assert.rejects(createWorktree(selected,'test'),/不支持创建/)
  assert.equal(existsSync(join(base,selected.name+'-oncue-test')),false)
})

test('Windows 任务结束保留中文分支、两列变更和原索引，排除敏感及嵌套路径',withGit,async t=>{
  const {root,empty,selected,setup}=fixture(t)
  usePath(t,dirname(git!))
  setup('init','-b','验收甲','--template='+empty)
  assert.match(await gitSummary(selected),/^## 验收甲\n尚无提交\n/)
  const file=join(root,'表头 一.txt')
  writeFileSync(file,'旧表头\n')
  setup('add','--','表头 一.txt')
  setup('commit','-m','虚构基准')
  assert.match(await gitSummary(selected),/^## 验收甲\nHEAD [0-9a-f]{40}\n已授权普通文件变更 0 项/)
  // 同名文件暂存后继续修改，另有一个未跟踪文件；不可只展示其中一层，亦不能展示文件正文。
  writeFileSync(file,'新表头\n')
  setup('add','--','表头 一.txt')
  writeFileSync(file,'待核对的表头\n')
  writeFileSync(join(root,'新增.txt'),'新增内容\n')
  // 无效项目配置可检验查询是否误用原仓设置；嵌套仓和排除项不得跟随父目录返回。
  writeFileSync(join(root,'.git','config'),'[虚构且无效的配置\n')
  writeFileSync(join(root,'密钥.txt'),'虚构占位')
  mkdirSync(join(root,'嵌套','.git'),{recursive:true})
  writeFileSync(join(root,'嵌套','独立.txt'),'独立内容')
  const index=join(root,'.git','index'),before=readFileSync(index),modified=lstatSync(index,{bigint:true}).mtimeNs
  const status=await gitSummary(selected)
  assert.match(status,/已授权普通文件变更 2 项/)
  assert.match(status,/^MM 表头 一\.txt$/m)
  assert.match(status,/^\?\? 新增\.txt$/m)
  assert.doesNotMatch(status,/待核对的表头|新增内容|密钥|嵌套|独立|虚构 库/)
  // 输出只保留相对文件名，原索引连同时间戳均不能被只读查询刷新。
  assert.deepEqual(readFileSync(index),before)
  assert.equal(lstatSync(index,{bigint:true}).mtimeNs,modified)
  assert.equal(existsSync(index+'.lock'),false)
})

test('Windows 任务结束拒绝同名换根、未绑定共享仓和项目内伪装工具',withGit,async t=>{
  const {base,root,selected}=fixture(t)
  usePath(t,dirname(git!))
  writeFileSync(join(root,'.git'),'gitdir: ../其他/.git/worktrees/未绑定\n')
  assert.match(await gitSummary(selected),/未能核实/)
  renameSync(root,join(base,'原目录'))
  mkdirSync(root)
  assert.match(await gitSummary(selected),/未能核实/)
  // 同一项目里的 Git/cmd/git.exe 即使符合工具名，也没有权力启动。
  const fake=join(root,'Git','cmd')
  mkdirSync(fake,{recursive:true})
  writeFileSync(join(fake,'git.exe'),'虚构占位')
  mkdirSync(join(root,'.git'))
  process.env.PATH=fake
  assert.match(await gitSummary(directory(root)),/未能核实当前检出/)
})
