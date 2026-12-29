import {lstatSync} from 'node:fs'
import {dirname,join,parse,sep} from 'node:path'
import {z} from 'zod'
import {permittedPath,readCheckoutTextSync,unsafePart} from '../checkoutFiles'
import {checkedProject} from '../nativeCheckout'
import {safeText} from '../nativeReviewEvidence'
import {directory,excludedName,resolveLocal} from '../projectIndex'

// 本机 app-server 的 FileUpdateChange 使用 move_path。仅接收该确切结构，不由审批原因、步骤标题或截断预览重建操作。
const name=z.string().min(1).max(4096)
const change=z.strictObject({path:name,diff:z.string().min(1).max(48000),kind:z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('add')}),z.strictObject({type:z.literal('delete')}),
  z.strictObject({type:z.literal('update'),move_path:name.nullable()})
])})
type Change=z.infer<typeof change>
// 只有原位文本修改能精确解释写后文件与反向撤销。新增、删除、移动仍只给原先独立工作台核对。
export type NativeFilePatch={path:string;before:string;after:string;diff:string}
export type NativeChangeProof={detail:string;current:()=>boolean;patch?:NativeFilePatch}
const textFile=/\.(?:[cm]?[jt]sx?|vue|svelte|swift|kt|java|py|rb|go|rs|php|cs|[ch](?:pp)?|html|css|scss|md|rst|txt|csv)$/i
const reserved=/(?:^|[./_ -])(?:configs?|settings?|history|sessions?|auth|cookies?|credentials?|secrets?)(?:[./_ -]|$)|配置|凭据|会话记录/i

/** 只给宿主固定拒绝码，不能把本机路径、解析器回显或客户端提供的错误文本放进授权卡。 */
function deny():never {
  throw Error('FILE_CHANGE_UNVERIFIED')
}

/** cwd 只能来自当前任务。先查父链再触及末端，拒绝工作区上层的链接重定向，返回审批期间固定的根身份。 */
function project(cwd:string) {
  if(resolveLocal(cwd)!==cwd)deny()
  let parent=parse(cwd).root
  for(const part of cwd.slice(parent.length).split(sep)) {
    if(unsafePart(part))deny()
    parent=join(parent,part)
    const info=lstatSync(parent)
    if(!info.isDirectory()||info.isSymbolicLink())deny()
  }
  return directory(cwd).identity
}

/** 将客户端 raw 路径限定到 cwd 原根，返回本人可核对的相对名。规范化前拒绝上行、设备、共享和目录别名。 */
function relativeName(cwd:string,raw:string,seen:Set<string>) {
  const root=cwd.replaceAll('\\','/').replace(/^[a-z]:/,drive=>drive.toUpperCase())+'/'
  const slash=raw.replaceAll('\\','/').replace(/^[a-z]:/,drive=>drive.toUpperCase())
  const path=slash.startsWith(root)?slash.slice(root.length):slash.replace(/^\.\//,'')
  // 未命中根前缀的绝对名会留下盘符或空段。不能先 resolve 再校验，否则路径中的越界段已经丢失。
  if(path.split('/').some(part=>!part||part.trim()!==part||unsafePart(part)||excludedName(part)))deny()
  if(!textFile.test(path)||reserved.test(path)||/\p{Cs}|[\u200b-\u200f\ufeff]/u.test(path))deny()
  safeText(path)
  // 大小写、规范等价字符和搬移的两端均占用目标名，任何路径只能接受一次明确的决定。
  const key=path.normalize('NFC').toUpperCase()
  if(seen.has(key))deny()
  seen.add(key)
  return path
}

/** 固定目标 path 的直接父目录。新增和搬移不能隐含创建目录、跟随链接或接管同名替代物。 */
function parentStamp(cwd:string,path:string) {
  if(!permittedPath(cwd,path))deny()
  const folder=dirname(join(cwd,path)),id=directory(folder).identity
  const info=lstatSync(folder,{bigint:true})
  if(!info.isDirectory()||info.isSymbolicLink())deny()
  return [id,info.ctimeNs,info.mtimeNs].join('/')
}

/** 与原审批采用同一物理版本语义。只接受普通独占文件，哪怕恢复相同字节也要复查原文件号和更改时间。 */
function revision(file:string) {
  const info=lstatSync(file,{bigint:true})
  if(!info.isFile()||!info.ino||info.nlink!==1n||info.size>1048576n)deny()
  return {id:[info.dev,info.ino,info.birthtimeNs,info.size,info.ctimeNs,info.mtimeNs].join('/'),size:Number(info.size)}
}

/** 对原根内的 path 取只读证据。新增要求确实空缺，其他操作必须读到完整 UTF-8 原件；不触碰文件内容或权限。 */
function capture(cwd:string,path:string,absent:boolean) {
  const folder=parentStamp(cwd,path),file=join(cwd,path)
  if(absent) {
    if(lstatSync(file,{throwIfNoEntry:false})||parentStamp(cwd,path)!==folder)deny()
    return {stamp:[path,folder,null],text:''}
  }
  // 复用文件预览的受限句柄读取。解码时丢失 BOM 或换行格式无法核对时，不把转换后的字节当作原件。
  const before=revision(file),{text,version}=readCheckoutTextSync(cwd,path)
  if(Buffer.byteLength(text)!==before.size||parentStamp(cwd,path)!==folder||revision(file).id!==before.id)deny()
  safeText(text)
  return {stamp:[path,folder,before.id,version],text}
}

/** 分行核对 diff 与原件的内容。只为比较统一 CRLF，不改写实际呈现的换行与末行。 */
function lines(text:string) {
  if(/\r(?!\n)|\p{Cs}|[\u200b-\u200f\ufeff\ufffd]/u.test(text))deny()
  const rows=text.split(/\r?\n/)
  if(!rows.at(-1))rows.pop()
  return rows
}

/** 从分段标题 header 计算原件、结果的零基位置。删除或插入零行时按统一差异的前一行锚点计算。 */
function range(header:string) {
  const match=/^@@ -(\d{1,7})(?:,(\d{1,7}))? \+(\d{1,7})(?:,(\d{1,7}))? @@(?: .*)?$/.exec(header)
  if(!match)deny()
  const old=Number(match[2]??1),next=Number(match[4]??1)
  const start=Number(match[1])-Number(old>0),target=Number(match[3])-Number(next>0)
  if(start<0||target<0||!old&&!next)deny()
  return {start,target,old,next}
}

/** 对单个 hunk 核实 changes 中每条删除和上下文均来自对应行，返回实际增删数量。未知标记无法证明完整，整批拒绝。 */
function segment(changes:string[],source:string[],start:number,terminated:boolean,last:boolean) {
  const removed:string[]=[],added:string[]=[]
  let old=0,next=0,previous=''
  for(const [index,line] of changes.entries()) {
    if(line==='\\ No newline at end of file') {
      // 旧行的无换行标记必须与原件相符。新行若已标记末尾，不能再跟其他内容或遗漏原件后续行。
      if(!last||!previous||start+old!==source.length)deny()
      if(previous!=='+'&&terminated||previous!=='-'&&index!==changes.length-1)deny()
      previous=''
      continue
    }
    // 操作符不能遮住正文里的绝对位置或敏感字段。逐行核对，不把其他格式猜测成补丁。
    if(!/^[ +\-]/.test(line))deny()
    const text=line.slice(1)
    safeText(text)
    previous=line[0]
    if(previous!=='+'&&source[start+old]!==text)deny()
    if(previous!=='+')old++
    // 上下文同时计入两列，但只有实际新增或移除内容才算变更。
    if(previous!=='-')next++
    if(previous==='-')removed.push(text)
    if(previous==='+')added.push(text)
  }
  if(JSON.stringify(removed)===JSON.stringify(added))deny()
  return {old,next}
}

/** 核对 update 的完整差异和原文，并在内存拼成预期后态。不能只认客户端回传的补丁原文，否则实际写错也会被记成功。 */
function update(diff:string,original:string,path:string,destination?:string) {
  const rows=lines(diff),source=lines(original)
  let index=0,offset=0,until=0
  const result:string[]=[]
  let terminated=original.endsWith('\n')
  if(rows[0]==='--- a/'+path&&rows[1]==='+++ b/'+(destination??path))index=2
  if(index===rows.length)deny()
  while(index<rows.length) {
    const span=range(rows[index++])
    if(span.start<until||span.start>source.length||span.target!==span.start+offset)deny()
    // 前一段的净增量决定下一段的新行号，不能拼接两个未关联的文件或只收到半段差异。
    const from=index
    while(index<rows.length&&!rows[index].startsWith('@@ '))index++
    const changes=rows.slice(from,index)
    const count=segment(changes,source,span.start,original.endsWith('\n'),index===rows.length)
    if(count.old!==span.old||count.next!==span.next)deny()
    // 段间未显示行必须来自原件，而不是由模型补写。原样保留末行换行语义和旧文件的单一换行格式。
    for(let i=until;i<span.start;i++)result.push(source[i])
    for(const line of changes)if(line[0]===' '||line[0]==='+')result.push(line.slice(1))
    until=span.start+span.old
    if(until===source.length)terminated=changes.at(-1)!=='\\ No newline at end of file'||changes.at(-2)?.[0]==='-'
    offset+=span.next-span.old
  }
  for(let i=until;i<source.length;i++)result.push(source[i])
  const newline=original.includes('\r\n')?'\r\n':'\n'
  return result.join(newline)+(terminated&&result.length?newline:'')
}

/** 按原始 kind 确定修改、完整新增、整份删除或搬移。seen 跨本次操作共享，返回完整展示和仅留在内存的原件印记。 */
function inspect(cwd:string,{kind,path:raw,diff}:Change,seen:Set<string>) {
  const path=relativeName(cwd,raw,seen)
  if(!diff.trim())deny()
  safeText(diff)
  const source=capture(cwd,path,kind.type==='add')
  const stamps=[source.stamp]
  // 搬移只可写入同根内已存在父目录下的空位置，不允许将两份原件的授权合并成一个修改。
  const target=kind.type==='update'&&kind.move_path!==null?relativeName(cwd,kind.move_path,seen):undefined
  if(target)stamps.push(capture(cwd,target,true).stamp)
  let patch:NativeFilePatch|undefined
  if(kind.type==='update'){
    const after=update(diff,source.text,path,target)
    // 暂不为混合换行、改名和空目标签发可自动撤销凭据。原入口的只读预览规则保持不变。
    if(!target&&after&&!(source.text.includes('\r\n')&&/(?<!\r)\n/.test(source.text)))patch={path,before:source.text,after,diff}
  }
  else {
    // 新增与删除仅按全文核对，未知的片段格式不解释成完整操作。删除尤其不得凭文件名或部分旧行批准。
    lines(diff)
    if(kind.type==='delete'&&diff!==source.text||kind.type==='add'&&/^(?:@@ |--- |diff --git )/.test(diff))deny()
  }
  const label=target?'搬移并修改 '+path+' → '+target:({add:'新增 ',delete:'删除 ',update:'修改 '}[kind.type]+path)
  return {detail:label+'\n'+diff,stamps,patch}
}

/** 在同一 cwd、根身份 identity 内整体读取 rows。仅返回原样预览及内存签名，拒绝截断和同一批中的重复目标。 */
function snapshot(cwd:string,identity:string,rows:Change[]) {
  checkedProject(cwd,identity)
  const seen=new Set<string>(),results=rows.map(row=>inspect(cwd,row,seen))
  checkedProject(cwd,identity)
  const detail=results.map(row=>row.detail).join('\n\n')
  if(detail.length>48000)deny()
  return {detail,stamp:JSON.stringify(results.map(row=>row.stamps)),patch:results.length===1?results[0].patch:undefined}
}

/** 核实本次工作目录 cwd 中原生 fileChange.changes 全体操作。current 在本人允许前重验同帧和原件，发现变化后永久失效。
 * 宿主须另外核验会话、操作编号、逐次许可与任务归属；这里只核对本人看到的内容，不能证明客户端已完成写入。 */
export function inspectNativeChanges(cwd:string,changes:unknown):NativeChangeProof {
  try {
    if(!Array.isArray(changes)||!changes.length||changes.length>8)deny()
    // map 会跳过稀疏数组中缺失的原件。逐项解析后先核差异总量，再打开获准的本机文件。
    const rows=Array.from(changes,item=>change.parse(item)),original=JSON.stringify(rows)
    if(rows.reduce((sum,row)=>sum+row.diff.length,0)>48000)deny()
    const identity=project(cwd),proof=snapshot(cwd,identity,rows)
    let valid=true
    return {detail:proof.detail,patch:proof.patch,current:()=>{
      if(!valid)return false
      try {
        // 原帧即使被原位改写，也不能据新地址探测其他文件。核权仅针对最初登记的路径和动作。
        if(changes.length!==rows.length||JSON.stringify(Array.from(changes,item=>change.parse(item)))!==original)deny()
        const now=snapshot(cwd,identity,rows)
        valid=now.stamp===proof.stamp&&now.detail===proof.detail
      } catch {valid=false}
      return valid
    }}
  } catch {return deny()}
}
