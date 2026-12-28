import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import type {CheckoutChange,CheckoutGit,CheckoutPatch} from '../shared/checkoutGit'
import {readCheckoutText} from './checkoutFiles'
import {digest,executable,gitScope,type GitInput,type GitScope} from './checkoutGitScope'
import {batchRules,isolated,type ReadGit} from './checkoutGitRun'
import {directory,entries} from './projectIndex'

export type {GitInput} from './checkoutGitScope'
const diffFlags=['--no-color','--no-textconv','--no-ext-diff','--no-renames','--ignore-submodules=all']

/** 仅把 NUL 分隔的路径按 UTF-8 完整解码，不允许损坏名称被替换为另一个文件的路径。 */
function names(bytes:Buffer) {
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes).split('\0').filter(Boolean)
}

/** 检出身份不替代逐项授权。先用预览的同一规则排除链接、敏感项和嵌套仓，再枚举获准目录。 */
function files(input:GitInput) {
  const paths=new Set<string>(),pending=['']
  const budget={entries:4096,folders:128}
  while (pending.length) {
    const dir=pending.pop()!
    if (dir&&!input.allow(dir)) throw Error('SOURCE_CHANGED')
    for (const entry of entries(directory(join(input.root,dir)),budget)) {
      const path=dir?dir+'/'+entry.name:entry.name
      // 只对已授权的普通文件传递字面路径。不传目录级通配符，以免外部进程自行扩大检索范围。
      if (entry.isSymbolicLink()||!input.allow(path)) continue
      if (entry.isDirectory()) pending.push(path)
      if (entry.isFile()) paths.add(path)
    }
  }
  return paths
}

/** 索引和提交树只取文件名，补足磁盘上已不存在的删除项。无首个提交时仍能比对暂存和工作区。 */
async function candidates(input:GitInput,scope:GitScope,run:ReadGit) {
  const tracked=names(await run(['ls-files','--cached','-z']))
  if (scope.head) tracked.push(...names(await run(['ls-tree','-r','--name-only','-z',scope.head])))
  const paths=files(input)
  // 上次存在的目录也要重新核验。新出现嵌套仓或链接时不能沿用父仓当年的授权。
  for (const path of new Set(tracked)) {
    if (paths.has(path)||!input.allow(path)) continue
    if (!lstatSync(join(input.root,path),{throwIfNoEntry:false})) paths.add(path)
    if (paths.size>4096) throw Error('SOURCE_LIMIT')
  }
  return [...paths].sort()
}

/** 清单和差异共用已准路径及祖先规则版本。只核文件时间会在子目录规则变化后误用旧入口，需将两者一起签发。 */
function stamp(input:GitInput,scope:GitScope,paths:string[]) {
  return digest(JSON.stringify([scope.identity,batchRules(input,paths)]))
}

/** 参数分批避免 Windows 长命令行。每批只查确切的获准文件，拒绝部分失败被解释为没有更多变更。 */
function batches(paths:string[]) {
  const groups:string[][]=[]
  let size=0
  for (const path of paths) {
    if (!groups.length||size+path.length+3>12000) {
      if (groups.length>=12||path.length>12000) throw Error('SOURCE_LIMIT')
      groups.push([])
      size=0
    }
    size+=path.length+3
    groups[groups.length-1].push(path)
  }
  return groups
}

/** 精确保留暂存和未暂存两列。重命名按原路径删除和新路径新增分别授权，不把一个路径的许可转给另一个。 */
async function changes(run:ReadGit,paths:string[]) {
  const found=new Map<string,CheckoutChange>()
  for (const batch of batches(paths)) {
    const selected=new Set(batch)
    const rows=await run(['status','--porcelain=v1','-z','-uall','--no-renames','--ignore-submodules=all','--',...batch])
    for (const line of names(rows)) {
      const path=line.slice(3)
      // 路径规范化或枚举期间的变化可能扩大返回范围。不能把截断后的路径误认成同名文件。
      if (!selected.has(path)||line[2]!==' ') throw Error('SOURCE_CHANGED')
      // 暂存删除后又创建同名文件时 Git 会分两行报告。保留两个事实，避免点击同一路径只能看见旧删除。
      const row=found.get(path)??{path,staged:'',unstaged:''}
      if (line[0]!=='?'&&line[0]!==' ') row.staged=line[0]
      if (line[1]!==' ') row.unstaged=line[1]
      found.set(path,row)
    }
  }
  return [...found.values()]
}

/** 每次异步读取都在返回前复核权限、检出、索引与活动文件版本，期间换分支或撤权则放弃整份结果。 */
function verify(input:GitInput,scope:GitScope,paths:string[],version:string) {
  input.verify()
  if (gitScope(input)?.identity!==scope.identity||stamp(input,scope,paths)!==version) throw Error('SOURCE_CHANGED')
}

/** 无 Git 工具、无标记和无法安全核实的仓库分别降级，仍允许用户通过独立文件预览入口工作。 */
export async function checkoutStatus(input:GitInput):Promise<CheckoutGit> {
  const base={branch:'',head:null,worktree:input.root,stamp:'',changes:[]}
  input.verify()
  try {
    const absent={...base,state:'none' as const,reason:'此目录没有独立 Git 检出。'}
    // 无工具时不必解析指针和对象库。只核对本层标记，不能向上发现另一个未选仓库。
    if (!lstatSync(join(input.root,'.git'),{throwIfNoEntry:false})) return absent
    const git=executable(input)
    if (!git) return {...base,state:'unavailable',reason:'本机 Git 不可用，仍可预览文件。'}
    const scope=gitScope(input)
    if (!scope) return absent
    // 主进程仅接收可展示字段；原索引和对象库位置不出隔离查询。
    return await isolated(input,scope,git,async run=>{
      const paths=await candidates(input,scope,run)
      const version=stamp(input,scope,paths)
      const rows=await changes(run,paths)
      verify(input,scope,paths,version)
      return {...base,state:'ready' as const,branch:scope.branch,head:scope.head,stamp:version,changes:rows}
    })
  } catch (error) {
    input.verify()
    if (error instanceof Error&&['SCOPE_DENIED','SOURCE_CHANGED','SOURCE_LIMIT'].includes(error.message)) throw error
    return {...base,state:'unavailable',reason:'无法安全核实本地 Git 元数据。请在原目录检查仓库状态。'}
  }
}

/** 只展示选定层的文本差异。二进制、异常编码、冲突或超限需要明确解释，不得当作零变化或空文本。 */
function text(bytes:Buffer) {
  if (bytes.includes(0)) throw Error('SOURCE_UNSUPPORTED')
  const patch=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  if (/^Binary files .* differ$/m.test(patch)) throw Error('SOURCE_UNSUPPORTED')
  return patch
}

/** 未跟踪文件走原受限预览，其他情况分别计算两层差异。没有任务基线时不得声明这些改动由某次执行产生。 */
async function patch(input:GitInput,run:ReadGit,row:CheckoutChange,base:CheckoutPatch) {
  const {path,staged,unstaged}=row
  if (staged==='U'||unstaged==='U'||['AA','DD'].includes(staged+unstaged))
    return {...base,reason:'文件存在合并冲突，请回到原检出核对。'}
  try {
    // 已删除项没有原件，不能回退到当前磁盘文件。只从已核实的原索引和提交取删除差异。
    if (staged) base.staged=text(await run(['diff','--cached',...diffFlags,'--',path]))
    if (unstaged==='?') {
      const {text:body}=await readCheckoutText(input.root,path)
      return {...base,unstaged:body.replace(/(^|\n)(?!$)/g,'$1+'),reason:body?undefined:'新增空文件。'}
    }
    // 有原件时也必须通过受限预览的普通文件、大小和编码核对，不能只检查差异片段里的字节。
    if (unstaged!=='D'&&(staged!=='D'||unstaged)) await readCheckoutText(input.root,path)
    if (unstaged) base.unstaged=text(await run(['diff',...diffFlags,'--',path]))
    return base
  } catch (error) {
    if (!(error instanceof TypeError)&&(!(error instanceof Error)||error.message!=='SOURCE_UNSUPPORTED')) throw error
    // 不输出任何一半已成功的正文，避免将不完整的两层差异当作完整版本供复核。
    return {path,stamp:base.stamp,source:base.source,binary:true,reason:'二进制、超限或编码不可确认，无法展示完整文本差异。'}
  }
}

/** 只对上次清单中确有变更的获准文件签发只读差异。直接构造文件名或传入另一份工作树标记均无效。 */
export async function checkoutDiff(input:GitInput,path:string,expected:string):Promise<CheckoutPatch> {
  input.verify()
  if (!input.allow(path)) throw Error('SCOPE_DENIED')
  const scope=gitScope(input),git=executable(input)
  if (!scope||!git) throw Error('SOURCE_CHANGED')
  return isolated(input,scope,git,async run=>{
    const paths=await candidates(input,scope,run)
    const version=stamp(input,scope,paths)
    if (expected!==version||!paths.includes(path)) throw Error('SOURCE_CHANGED')
    // 本次仅展开单文件，避免其他变更内容进入该文件的差异回执。
    const [row]=await changes(run,[path])
    if (!row) throw Error('SOURCE_CHANGED')
    const baseline=scope.head?'当前提交与索引':'空树与索引（尚无提交）'
    const source='工作区全部变化，未绑定任务基线。暂存比较'+baseline+'，未暂存比较索引与工作区。'
    const result=await patch(input,run,row,{path,stamp:version,source})
    verify(input,scope,paths,version)
    return result
  })
}
