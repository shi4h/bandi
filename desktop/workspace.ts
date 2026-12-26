import {open,realpath,readdir,lstat} from 'node:fs/promises'
import {isAbsolute,relative,resolve,sep} from 'node:path'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import type {Entry,Repo} from '../shared/api'

const run=promisify(execFile)

/** 按真实路径判定文件归属，阻止绝对路径、上级目录和跳到根目录外的链接。 */
export async function inside(root:string,file:string){
  if(!root||isAbsolute(file)||file.includes(':'))throw Error('请先选择工作区内的文件')
  const target=await realpath(resolve(root,file))
  const path=relative(root,target)
  if(isAbsolute(path)||path==='..'||path.startsWith('..'+sep))throw Error('不能访问工作区之外的文件')
  return target
}

/** 只加载展开的一层，避免大型仓库递归扫描拖慢桌面。 */
export async function list(root:string,path:string):Promise<Entry[]>{
  const entries=await readdir(await inside(root,path),{withFileTypes:true})
  return entries.filter(e=>e.name!=='.git'&&(e.isDirectory()||e.isFile()))
    .map(e=>({name:e.name,path:path?path+'/'+e.name:e.name,folder:e.isDirectory()}))
    .sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name,'zh',{numeric:true}))
}

/** 校验文本大小和编码。用内容指纹防止智能体修改文件后编辑器静默覆盖。 */
export async function document(root:string,path:string,edit?:{text:string;version:string}){
  const target=await inside(root,path)
  const meta=await lstat(target)
  if(!meta.isFile()||meta.size>2_000_000)throw Error('仅支持打开 2 MB 以内的文本文件')
  const handle=await open(target,edit?'r+':'r')
  try{
    const data=await handle.readFile()
    if(data.includes(0))throw Error('不支持编辑二进制文件')
    const hash=(buf:Buffer)=>createHash('sha256').update(buf).digest('hex')
    // 保留 UTF-8 字节序标记及原始换行，非法编码交给外部编辑器处理。
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
    const version=hash(data)
    if(!edit)return {text,version}
    if(edit.version!==version)throw Error('磁盘文件已有更新，请先复制你的改动并重新打开文件')
    // 同一个句柄定位写入，避免以追加模式保存，或在校验版本前截断原内容。
    const bytes=Buffer.from(edit.text)
    if(bytes.length>2_000_000)throw Error('保存内容超过 2 MB')
    let offset=0
    while(offset<bytes.length)offset+=(await handle.write(bytes,offset,bytes.length-offset,offset)).bytesWritten
    await handle.truncate(bytes.length)
    return {text:edit.text,version:hash(bytes)}
  }finally{await handle.close()}
}

/** 不通过 shell 拼接路径。禁用可选锁和外部差异程序，仅提取展示所需的文本。 */
async function git(root:string,args:string[]){
  if(!root)throw Error('请先打开工作区')
  const result=await run('git',['--no-optional-locks','--literal-pathspecs',...args],
    {cwd:root,windowsHide:true,timeout:10000,maxBuffer:4_000_000})
  return result.stdout
}

/** 用零字节分隔保留含中文和空格的路径，把重命名呈现为增删以简化路径对应。 */
export async function status(root:string):Promise<Repo>{
  if(!root)return {branch:'',changes:[]}
  const raw=await git(root,['status','--porcelain=v1','-z','--branch','--no-renames','-uall'])
  const [head,...rows]=raw.split('\0')
  const branch=head.slice(3).split('...')[0].replace(/^No commits yet on /,'')
  // porcelain 相对仓库根目录输出，打开子目录时仅展示该工作区下的文件。
  const prefix=(await git(root,['rev-parse','--show-prefix'])).trimEnd()
  const changes=rows.filter(r=>r&&r.slice(3).startsWith(prefix)).map(r=>({path:r.slice(3+prefix.length),status:r.slice(0,2).trim()}))
  return {branch,changes}
}

/** 合并展示暂存和未暂存的最终差异。新文件从受限文件接口取内容。 */
export async function diff(root:string,path:string){
  const hasHead=await git(root,['rev-parse','--verify','HEAD']).then(()=>true,()=>false)
  if(hasHead){
    const patch=await git(root,['diff','--no-textconv','--no-ext-diff','--no-color','HEAD','--',path])
    if(patch)return patch
  }
  const {text}=await document(root,path)
  return text.split('\n').map(line=>'+'+line).join('\n')
}
