import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {appendFileSync,chmodSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,
  rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import type {TestContext} from 'node:test'
import {directory} from '../desktop/projectIndex'
import type {SnapshotInput} from '../desktop/reviewSnapshot'

const git=process.env.BANDI_TEST_GIT
export const options={skip:git?false:'未提供本轮隔离演练所需的本机 Git 绝对路径。'}
const template='导出模板.csv',agreement='字段约定.csv',example='空房间号用例.csv'
const initial='姓名,电话,房间\n',contract='姓名,房间,电话\n',existing='用户备注,保持,原样\n'

/** 调用方核过合成临时根的物理位置和身份后，回收其中的 Git 样本。
 * Windows Electron 直接递归删除只读对象曾报 EPERM。逐项处理独占原件，不跟随链接或修改共享文件。 */
export function releaseGitSample(folder:string) {
  for (const item of readdirSync(folder,{withFileTypes:true})) {
    const path=join(folder,item.name)
    if (item.isSymbolicLink()) unlinkSync(path)
    else if (item.isDirectory()) releaseGitSample(path)
    else {
      // 临时包内有专门的硬链接对照。多个名称同指的普通文件不更改权限，只撤下本例入口。
      if (process.platform==='win32'&&lstatSync(path).nlink===1) chmodSync(path,0o600)
      unlinkSync(path)
    }
  }
  rmdirSync(folder)
}

/** 仅为本例创建两个独立虚构仓库，返回本轮路径、绑定和隔离工具。保留原始列顺序，不创建第二版用例。 */
export function reviewRepo(t:TestContext) {
  assert.ok(git&&isAbsolute(git))
  const parent=realpathSync.native(tmpdir()),base=mkdtempSync(join(parent,'bandi-review-snapshot-'))
  const home=join(base,'商城研发'),empty=join(base,'空模板'),origin=directory(base)
  const front=join(home,'前端'),service=join(home,'服务')
  for (const path of [home,empty,front,service]) mkdirSync(path)
  t.after(()=>{
    assert.equal(dirname(base),parent)
    assert.equal(directory(base).identity,origin.identity)
    releaseGitSample(base)
  })
  // 只在新父目录内建立本机基线。禁用系统和用户配置、外部模板、钩子、协议及网络取回。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:base,USERPROFILE:base,
    XDG_CONFIG_HOME:base,TMP:base,TEMP:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(base,'空配置'),
    GIT_ATTR_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',
    GIT_CEILING_DIRECTORIES:home,LC_ALL:'C'}
  /** 只操作本轮仓库，不向外查找目录。命令和参数由本例明确列出，不读取其他文件或传入真实身份。 */
  function run(root:string,...args:string[]) {
    assert.equal(dirname(root),home)
    return execFileSync(git!,['-c','user.name=sample','-c','user.email=demo@example.invalid',
      '-c','core.hooksPath='+empty,'-c','core.autocrlf=false',...args],{env,cwd:root,windowsHide:true,
      timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']})
  }
  for (const [root,path,body] of [[front,template,initial],[service,agreement,contract]]) {
    run(root,'init','-b','main','--template='+empty)
    writeFileSync(join(root,path),body,{flag:'wx'})
    run(root,'add','--',path)
    run(root,'commit','-m','虚构列顺序基准')
  }
  // 登记本机真实身份后只追加既有用户备注，不代替具体场景批准写入或构造回执。
  const input:SnapshotInput={home,git,front:{root:front,id:'甲',identity:directory(front).identity},
    service:{root:service,id:'乙',identity:directory(service).identity},verify:()=>{}}
  const file=join(front,template),other=join(service,agreement),extra=join(front,example)
  appendFileSync(file,existing)
  return {home,base,front,service,input,file,other,extra,run}
}
