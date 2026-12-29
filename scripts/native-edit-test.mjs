import {execFileSync,spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,relative} from 'node:path'
import {localGitTool} from './file-tools.mjs'
import {stamp} from './native-project-check.mjs'

export const name='虚构单行改动',fileName='light.mjs',before='export const light = n => n + 1;'

// Windows 进程库会自动补入未显式指定的用户、域与目录项。只传 PATH 空值仍可能继承个人环境，须逐项置空。
// SystemRoot 是本机 Node 24 启动必需的系统目录；其余值由子进程自行断言全部为空。
const isolated={SystemRoot:process.env.SystemRoot,PATH:'',HOMEDRIVE:'',HOMEPATH:'',LOGONSERVER:'',SYSTEMDRIVE:'',
  TEMP:'',TMP:'',USERDOMAIN:'',USERNAME:'',USERPROFILE:'',WINDIR:'',NODE_OPTIONS:'',NODE_V8_COVERAGE:'',NODE_PATH:''}

/** 条件不成立时只向外层暴露固定短码 code。任何子进程报错、输入或路径都不写进验收记录。 */
function check(ok,code) {
  if(!ok)throw Error('EDIT_'+code)
}

/** 核对系统程序 path。安装件可能有硬链接，虚构原件则另用 stamp 严格限制为普通独占文件。 */
function identity(path) {
  const info=lstatSync(path,{bigint:true})
  check(info.isFile()&&info.ino&&info.size&&!relative(path,realpathSync.native(path)),'TOOL')
  return [info.dev,info.ino,info.size,info.ctimeNs,info.mtimeNs].join(':')
}

/** 仅在本批新根 root 的独占目录 folder 初始化本地首提交。返回封闭的单文件差异查询，不接受外部命令和路径。 */
function init(root,folder) {
  const git=localGitTool(),empty=join(root,'单行空白模板')
  check(git,'GIT')
  mkdirSync(empty)
  const parent=stamp(root),dir=stamp(folder),blank=stamp(empty),tool=identity(git)
  const env={...isolated,WINDIR:process.env.SystemRoot,HOME:empty,USERPROFILE:empty,
    XDG_CONFIG_HOME:empty,TMP:empty,TEMP:empty,GIT_CONFIG_GLOBAL:join(empty,'空配置'),GIT_CONFIG_NOSYSTEM:'1',
    GIT_ATTR_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'',GIT_CEILING_DIRECTORIES:root,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',
    GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C'}
  /** 所有 args 由本模块固定，进程不能继承个人配置、网络凭据或钩子。命令的输出仅用于当前内存核对。 */
  function run(args) {
    check(parent===stamp(root)&&dir===stamp(folder)&&blank===stamp(empty)&&!readdirSync(empty).length&&tool===identity(git),'BINDING')
    try {
      return execFileSync(git,['--no-pager','--literal-pathspecs','-c','user.name=sample','-c','user.email=demo@example.invalid',
        '-c','core.hooksPath='+empty,'-c','core.autocrlf=false','-c','core.fsmonitor=false','-c','commit.gpgSign=false',
        '-c','gc.auto=0','-c','submodule.recurse=false',...args],
      {cwd:folder,env,windowsHide:true,timeout:10000,maxBuffer:16384,stdio:['ignore','pipe','pipe']})
    } catch {throw Error('EDIT_GIT_RUN')}
  }
  run(['init','-b','main','--template='+empty])
  run(['add','--',fileName])
  run(['commit','-m','虚构灯号初版'])
  // 冷启后只读差异。关闭外部比较器和文本转换，保留完整对象号及文件模式供逐字核对。
  return ()=>run(['--git-dir='+join(folder,'.git'),'--work-tree='+folder,'diff','--no-ext-diff','--no-textconv',
    '--no-color','--no-renames','--ignore-submodules=all','--full-index','--unified=0','HEAD','--',fileName])
}

/** 在首提交后冻结本批 .git 的文件与目录身份。重开后只核曾登记的版本，不信任后来增加的替代对象库、配置或工具。 */
function metadata(admin) {
  const saved=[]
  /** 只在独占空模板生成的新仓初始化时枚举。先验身份再进入目录，限制规模，避免沿链接扩大读取。 */
  function collect(path) {
    check(saved.length<64,'ADMIN')
    const info=lstatSync(path)
    if(info.isDirectory()) {
      const key=stamp(path,false,true),names=readdirSync(path).sort()
      saved.push(()=>key===stamp(path,false,true)&&JSON.stringify(names)===JSON.stringify(readdirSync(path).sort()))
      for(const leaf of names)collect(join(path,leaf))
    } else {
      const key=stamp(path,true,true)
      check(info.size<16384,'ADMIN_SIZE')
      const bytes=readFileSync(path)
      saved.push(()=>key===stamp(path,true,true)&&bytes.equals(readFileSync(path)))
    }
  }
  collect(admin)
  return ()=>check(saved.every(same=>same()),'ADMIN_CHANGED')
}

/** 将本轮 root、个人新目录 folder 和首提交绑定。只验本次仓库的分支、索引、配置和唯一工作文件，回查时不运行脚本。 */
function baseline(root,folder) {
  const admin=join(folder,'.git'),branch=join(admin,'refs','heads','main')
  const dirs=[root,folder,admin,join(admin,'refs'),dirname(branch)].map(path=>[path,stamp(path)])
  const records=[join(admin,'HEAD'),branch,join(admin,'index'),join(admin,'config')].map(path=>
    ({path,key:stamp(path,true,true),bytes:readFileSync(path)}))
  const head=records[1].bytes.toString('utf8').trim()
  check(records[0].bytes.toString('utf8').trim()==='ref: refs/heads/main'&&/^[a-f0-9]{40}$/.test(head),'HEAD')
  const sameMetadata=metadata(admin)
  /** 每一步复查物理父链和单一文件，拒绝替换检出、额外文件、改动后还原的索引和待提交锁。 */
  function verify() {
    check(dirs.every(([path,key])=>stamp(path)===key),'ROOT_CHANGED')
    const entries=readdirSync(folder).sort()
    check(entries.length===2&&entries[0]==='.git'&&entries[1]===fileName,'EXTRA_FILE')
    check(records.every(({path,key,bytes})=>stamp(path,true,true)===key&&readFileSync(path).equals(bytes)),'GIT_CHANGED')
    check(!lstatSync(join(admin,'index.lock'),{throwIfNoEntry:false}),'INDEX_LOCK')
  }
  return {head,verify,sameMetadata}
}

/** 枚举本轮单行 after 与首版的全部允许表示。仅同一相对文件头、首行单行范围和逐字增删，不接受额外指令。 */
export function patches(after) {
  const rows=[]
  for(const prefix of ['','--- a/light.mjs\n+++ b/light.mjs\n']) {
    for(const range of ['@@ -1 +1 @@','@@ -1,1 +1,1 @@']) {
      const patch=prefix+range+'\n-'+before+'\n+'+after
      rows.push(patch,patch+'\n')
    }
  }
  return rows
}

/** 按 Git 的 blob 格式标识 bytes。完整对象号用于比对首版和工作区，不能只查文件名、加减行数或短摘要。 */
function blob(bytes) {
  return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
}

/** 比对实际 Git 补丁 raw 与完整许可正文。文件模式、方向、原文、目标、末行或其他元数据任一不符即停止。 */
function checkDiff(raw,bytes) {
  const line='index '+blob(Buffer.from(before+'\n'))+'..'+blob(bytes)+' 100644'
  const expected=['diff --git a/light.mjs b/light.mjs',line,'--- a/light.mjs','+++ b/light.mjs','@@ -1 +1 @@',
    '-'+before,'+'+bytes.toString('utf8')].join('\n')
  check(raw.equals(Buffer.from(expected)),'GIT_PATCH')
}

/** 仅把验过的 bytes 转为内存模块，number 是本批预先选定的两位加数。独立进程不读取项目路径或执行项目的任何测试脚本。 */
function behavior({node,tool,empty,bytes,number}) {
  check(identity(node)===tool&&!readdirSync(empty).length,'NODE_CHANGED')
  check(Number.isInteger(number)&&number>=10&&number<=99&&
    bytes.equals(Buffer.from('export const light = n => n + '+number+';\n')),'MODULE')
  // 固定断言模块走标准输入，唯一动态内容是已经逐字核过的 Base64 原件。期望数值另传十进制参数。
  const input=[
    "import assert from 'node:assert/strict'",
    "import {light} from 'data:text/javascript;base64,"+bytes.toString('base64')+"'",
    // 子进程自行检查实际生效的环境与读取、写入、再派生限制，不能只看调用方拼装的选项。
    "assert.ok(Object.entries(process.env).every(([key,value])=>key.toUpperCase()==='SYSTEMROOT'||value===''))",
    "assert.equal(process.versions.node.split('.')[0],'24')",
    "assert.equal(process.permission.has('fs.read'),false)",
    "assert.equal(process.permission.has('fs.write'),false)",
    "assert.equal(process.permission.has('child'),false)",
    'const expected=Number(process.argv[2])',
    'assert.equal(light(-113),expected-113)',
    'assert.equal(light(0),expected)',
    'assert.equal(light(31),31+expected)',
    "process.stdout.write('LIGHT_OK_3')"
  ].join('\n')
  // 只用当前经过核实的 Node 24 可执行文件。禁止继承模块搜索路径、启动参数、覆盖率目录或用户环境。
  const child=spawnSync(node,['--permission','--no-addons','--disallow-code-generation-from-strings','--input-type=module','-',String(number)],{
    cwd:empty,input,env:isolated,
    stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:5000,maxBuffer:1024})
  check(!child.error&&!child.signal&&child.status===0&&child.stdout.equals(Buffer.from('LIGHT_OK_3'))&&!child.stderr.length,'FUNCTION')
  return {执行方:'脚本独立功能验证',运行时:'Node 24',实件全文一致:true,实际差异一致:true,负数:true,零值:true,正数:true,
    断言:3,模型命令审批:0,人工操作:0}
}

/** 为本批独占的临时根 root、两位加数 number 建立虚构样本。state 由原窗记录许可事实，本模块不能替人批准或模拟审批。 */
export function editRepository(root,number,state) {
  check(process.platform==='win32'&&dirname(root)===realpathSync.native(tmpdir())&&
    /^native-check-[A-Za-z0-9]{6}$/.test(basename(root)),'ROOT')
  check(Number.isInteger(number)&&number>=10&&number<=99,'NUMBER')
  const node=process.execPath
  check(process.versions.node.split('.')[0]==='24'&&basename(node).toLowerCase()==='node.exe','NODE')
  const tool=identity(node),parent=stamp(root),folder=join(root,name),file=join(folder,fileName)
  const after='export const light = n => n + '+number+';'
  // 初值只写一次。没有任何从旧批次、已有仓库、客户端输出或命令行载入任意文件的入口。
  mkdirSync(folder)
  const dir=stamp(folder)
  writeFileSync(file,before+'\n',{flag:'wx'})
  const original=stamp(file,true,true),diff=init(root,folder)
  check(parent===stamp(root)&&dir===stamp(folder),'INIT')
  const git=baseline(root,folder),version=stamp(folder,false,true)
  let final,delivered,used=false
  /** 先确认路径和版本再取原件，读取后再次比较。只有在实际许可后才允许看见目标内容，首次取得新版后固定其物理版本。 */
  function verify() {
    git.verify()
    const key=stamp(file,true,true)
    check(lstatSync(file).size<128,'SIZE')
    const bytes=readFileSync(file)
    check(stamp(file,true,true)===key,'READ_CHANGED')
    const initial=key===original&&bytes.equals(Buffer.from(before+'\n'))&&stamp(folder,false,true)===version
    const updated=bytes.equals(Buffer.from(after+'\n'))
    // 正确文字不能代替审批事件。冷启或复算时即便换成同内容文件也要拒绝。
    state.文件=initial?'原版':updated?'目标版':'非预期'
    check(state.许可点击===1||initial,'UNAPPROVED')
    check(final?key===final&&updated:initial||updated,'FILE_CHANGED')
    if(updated){final=key;delivered=bytes}
    return updated
  }
  /** 仅冷启核对完成后，用原窗批准的 patch 复算一次。每次隔离进程前后重验原件，禁止改稿后重用结果。 */
  function test(patch) {
    check(!used,'REUSE')
    used=true
    check(state.冷启一致===true&&state.审核通过===true&&state.许可框===1&&state.许可点击===1&&state.许可回执===1&&
      state.修改回执===1&&state.材料回执===1&&state.差异匹配===true,'RECEIPT')
    check(typeof patch==='string'&&patches(after).includes(patch.replaceAll('\r\n','\n')),'APPROVED_PATCH')
    check(final&&verify(),'RELOAD_FILE')
    git.sameMetadata()
    checkDiff(diff(),delivered)
    // 只有真实 Git 查询与原稿均一致才允许启动独立断言。空目录不含项目、仓库配置或其他脚本。
    check(verify(),'CHANGED')
    git.sameMetadata()
    const empty=join(root,'单行独立验证')
    mkdirSync(empty)
    const room=stamp(empty)
    const result=behavior({node,tool,empty,bytes:delivered,number})
    check(verify()&&stamp(empty)===room&&!readdirSync(empty).length,'AFTER')
    git.sameMetadata()
    return result
  }
  verify()
  return {folder,after,verify,head:git.head,test}
}
