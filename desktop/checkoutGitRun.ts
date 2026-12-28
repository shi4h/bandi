import {execFile} from 'node:child_process'
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,rmdirSync,unlinkSync,utimesSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,posix} from 'node:path'
import {promisify} from 'node:util'
import {objectStore,rules,type GitInput,type GitScope} from './checkoutGitScope'

const command=promisify(execFile)
export type ReadGit=(args:string[])=>Promise<Buffer>

/** 仅转交系统启动必需项和已核实对象位置。仓库配置、外部过滤器、登录助手、补取对象和可选锁全部隔离。 */
function environment(dir:string,scope:GitScope):NodeJS.ProcessEnv {
  const empty=join(dir,'absent')
  return {
    SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:dir,USERPROFILE:dir,
    XDG_CONFIG_HOME:dir,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:empty,GIT_CONFIG_SYSTEM:empty,
    GIT_ATTR_NOSYSTEM:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',
    GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_OBJECT_DIRECTORY:scope.objects,LC_ALL:'C'
  }
}

/** 核对同一批获准文件和祖先规则，返回可签发清单的元数据。仅沿已有相对路径去重，不另行扫描或打开规则正文。 */
export function batchRules(input:GitInput,paths:string[]) {
  const parents=new Set(['.'])
  const files=paths.map(path=>{
    // 复用与文件预览相同的逐段许可。新出现的父链接、嵌套仓或敏感路径需要在子进程启动前拒绝。
    if (!input.allow(path)) throw Error('SOURCE_CHANGED')
    const current=lstatSync(join(input.root,path),{bigint:true,throwIfNoEntry:false})
    // 文件被替换为目录时，字面参数也会让 Git 查询目录下所有项。删除允许缺失，不允许升级为目录。
    if (current&&!current.isFile()) throw Error('SOURCE_CHANGED')
    for (let dir=posix.dirname(path);!parents.has(dir);dir=posix.dirname(dir)) parents.add(dir)
    return [path,current&&[current.dev,current.ino,current.size,current.mtimeNs,current.ctimeNs].map(String)]
  })
  // 即使文件本身和变更列表未动，子目录属性及忽略文件也可能改变差异含义。根和同层规则各只读取一次元数据。
  const versions=Array.from(parents,dir=>[dir,JSON.stringify(rules(join(input.root,dir),dir==='.'))] as const)
  return {files,versions}
}

/** 命令前后重核字面路径，按目录保留本次调用内的初始依据。空路径批次不能意外退化为全仓查询。 */
function checkBatch(input:GitInput,args:string[],seen:Map<string,string>) {
  const separator=args.indexOf('--')
  if (separator<0||separator===args.length-1) throw Error('SCOPE_DENIED')
  for (const [dir,now] of batchRules(input,args.slice(separator+1)).versions) {
    // 规则在本次调用的暂存和工作区两次比较间变化，也不得拼接成一份差异。
    if (seen.has(dir)&&seen.get(dir)!==now) throw Error('SOURCE_CHANGED')
    seen.set(dir,now)
  }
}

/** 固定工具和主进程核实的工作目录，通过参数数组只执行内部查询，禁止窗口传入命令、配置或环境。 */
function reader(input:GitInput,scope:GitScope,dir:string,git:string):ReadGit {
  const env=environment(dir,scope)
  const seen=new Map<string,string>()
  const base=['--no-pager','--literal-pathspecs','--git-dir='+dir,
    '-c','core.hooksPath='+join(dir,'refs'),'-c','core.fsmonitor=false','-c','core.quotePath=false',
    '-c','core.untrackedCache=false','-c','submodule.recurse=false','-c','gc.auto=0']
  // 子进程不读取原 .git 的配置、日志、钩子或可选工具。失败不向上带路径、命令、标准错误等敏感诊断。
  return async args=>{
    input.verify()
    // 索引及提交树只需文件名，不必让 Git 看见真实工作区。仅对显式授权的状态、差异查询提供原检出。
    const metadata=args[0]==='ls-files'||args[0]==='ls-tree'
    const worktree=metadata?dir:input.root
    if (!metadata) checkBatch(input,args,seen)
    if (objectStore(scope.objects)!==scope.store) throw Error('SOURCE_CHANGED')
    let bytes:Buffer
    try {
      const {stdout}=await command(git,[...base,'--work-tree='+worktree,...args],{env,cwd:dir,windowsHide:true,encoding:'buffer',
        timeout:5000,maxBuffer:4_000_000})
      bytes=stdout
    } catch (error) {
      const limit=(error as {code?:string}).code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      throw Error(limit?'SOURCE_LIMIT':'SOURCE_UNSUPPORTED')
    }
    // 读取过程中规则变化时不沿用旧内容，保留撤权、替换与 Git 自身失败的不同原因。
    input.verify()
    if (!metadata) checkBatch(input,args,seen)
    return bytes
  }
}

/** 一次性隔离目录仅保存当前 HEAD 和索引副本。原检出与工作树登记均不写入；只清除本次创建的已知文件。 */
export async function isolated<T>(input:GitInput,scope:GitScope,git:string,read:(run:ReadGit)=>Promise<T>) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'bandi-git-read-'))
  const files:string[]=[],folders:string[]=[]
  try {
    // 仅创建 Git 识别本地元数据所需的最小结构，不执行初始化，不复制仓库配置和分支列表。
    for (const name of ['objects','refs']) {
      const path=join(dir,name)
      mkdirSync(path)
      folders.push(path)
    }
    const head=(scope.head??'ref: refs/heads/unborn')+'\n'
    for (const [name,value] of [['HEAD',head],['index',scope.index]] as const) {
      if (!value) continue
      const path=join(dir,name)
      writeFileSync(path,value,{flag:'wx',mode:0o600})
      files.push(path)
      // Windows 紧随检出的同秒等长修改可能命中索引时间缓存。只将副本时间提前，强制 Git 复核内容。
      if (name==='index') utimesSync(path,1,1)
    }
    return await read(reader(input,scope,dir,git))
  } finally {
    // 拒绝递归清理或跟随被替换的临时目录。异常残留不能成为触碰真实工作树的理由。
    if (realpathSync(dir)!==dir) throw Error('SOURCE_CHANGED')
    for (const file of files) unlinkSync(file)
    for (const folder of folders) rmdirSync(folder)
    rmdirSync(dir)
  }
}
