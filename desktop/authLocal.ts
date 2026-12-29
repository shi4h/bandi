import {createHash} from 'node:crypto'
import {closeSync,fstatSync,fsyncSync,lstatSync,openSync,readSync,writeSync,type BigIntStats} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {permittedPath} from './checkoutFiles'
import {directory} from './projectIndex'
import {readLocalFile} from './sources'
import {checker,runCheck} from './authLocalCommand'

// 仅接受本轮隔离服务核准的前端目录。窗口不提供文件名、补丁内容、执行程序或参数。
export type LocalTarget={home:string,root:string,identity:string,originalOrder?:true}
export type LocalSpec={
  kind:'write'|'undo'|'command',path:string,version:string,before:string,after:string,
  patch:string,program:string,args:string[],cwd:string,impact:string,stamp:string,original?:string
}
export type LocalResult={
  status:'succeeded'|'failed'|'unknown'|'expired',started:boolean,before:string,after:string,version:string,
  stamp:string,output:string,exitCode?:number,startedAt:string,finishedAt:string
}
type Original={spec:LocalSpec,result:LocalResult}
type Snapshot=ReturnType<typeof capture>
type Kind=LocalSpec['kind']

const path='导出模板.csv',prior='姓名,电话,房间',desired='姓名,房间,电话'
const bom=Buffer.from([0xef,0xbb,0xbf])

/** 文件和动作分别取完整摘要。只保留版本证据，其他行或未入选文件不随待办、命令或回执外传。 */
function digest(value:Buffer|string) {
  return createHash('sha256').update(value).digest('hex')
}

/** 统一将路径和来源漂移报告为旧决定失效，避免内部异常泄露宿主目录或误导用户重新执行。 */
function changed():never {
  throw Error('SOURCE_CHANGED')
}

/** 校验上层已确认的根及其原始身份，固定文件必须仍是独立普通文件，拒绝换根、链接和同名重建。 */
function location({home,root,identity}:LocalTarget) {
  if (root!==join(home,'前端')) changed()
  const owner=directory(home).identity
  if (directory(root).identity!==identity||!permittedPath(root,path)) changed()
  return {file:join(root,path),owner}
}

/** 文件身份跨写入保持稳定；审批版本另含更新时间，即使恢复相同字节也不能沿用原许可。 */
function object(info:BigIntStats) {
  if (!info.isFile()||info.nlink!==1n||info.size>1048576n) changed()
  const id=[info.dev,info.ino,info.birthtimeNs].join('/')
  return {id,revision:[id,info.size,info.mtimeNs,info.ctimeNs].join('/')}
}

/** 只认可固定样例的两种 UTF-8 首行。保留 BOM、全部原始换行及用户行，不解析或执行任何表格表达式。 */
function header(bytes:Buffer) {
  if (bytes.includes(0)) changed()
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  const line=text.split(/[\r\n]/,1)[0]
  if (line!==prior&&line!==desired) changed()
  return {line,offset:(bytes.subarray(0,bom.length).equals(bom)?bom.length:0)+Buffer.byteLength('姓名,')}
}

/** 复用文件预览的有界句柄读取，保留整份原件供本次内存比对。读取前后都须核对同一目录及同一文件对象。 */
function capture(target:LocalTarget) {
  const {file,owner}=location(target)
  const {id,revision}=object(lstatSync(file,{bigint:true}))
  const {bytes,version}=readLocalFile(file,held=>{
    if (object(held).revision!==revision) changed()
  })
  // 命名位置可能在读取期间换成另一份内容相同的文件，不能仅依赖已打开的句柄。
  if (location(target).owner!==owner||object(lstatSync(file,{bigint:true})).revision!==revision) changed()
  return {file,owner,id,revision,bytes,...header(bytes),before:digest(bytes),version:digest(version+revision)}
}

/** 正向和反向共用一次等长交换，仅在内存中生成拟写片段及整份预期结果。任何其他首行都不具备应用条件。 */
function swap(snapshot:Snapshot,kind:Kind) {
  const {line,offset,bytes,before}=snapshot
  if (kind==='command') return {after:before,patch:'',part:Buffer.alloc(0)}
  if (kind!==(line===prior?'write':'undo')) changed()
  const next=line===prior?desired:prior
  const part=Buffer.from(next.slice('姓名,'.length))
  // 只能在原字节范围内替换两个字段，防止将来修改样例后意外覆盖换行或后续用户行。
  if (Buffer.byteLength(line)!==Buffer.byteLength(next)) changed()
  const expected=Buffer.from(bytes)
  part.copy(expected,offset)
  return {after:digest(expected),patch:'@@ -1 +1 @@\n-'+line+'\n+'+next,part}
}

/** 从可信现场重建许可要素。程序身份与执行配置参与摘要，脚本和动作均不从窗口传来的字符串还原。 */
function describe(target:LocalTarget,snapshot:Snapshot,kind:Kind,original?:string) {
  const {before,version,owner}=snapshot
  const {after,patch,part}=swap(snapshot,kind)
  const write=kind==='write'?'交换首行电话和房间两列':'恢复首行电话和房间两列'
  // 验收条件参与命令印记，不能用普通列检查的旧许可执行附加检查。写入与撤销仍仅针对原首行。
  const tool=kind==='command'?checker(target.originalOrder):{program:'',args:[],identity:'',impact:write+'，保留其余行与换行。'}
  // 原动作印记仅用于关联已确认的正向写入，不提供反向授权。缺少原记录无法独立构造反向补丁。
  if (kind==='undo'&&!original) changed()
  const fields={kind,path,before,after,version,patch,program:tool.program,args:tool.args,cwd:target.root,
    impact:tool.impact,...(original?{original}:{})}
  const stamp=digest(JSON.stringify([owner,target.identity,tool.identity,fields]))
  return {spec:{...fields,stamp},part,programIdentity:tool.identity}
}

/** 反向申请只能针对原版、目标、成功回执和完整后态均匹配的写入；其他行后续改动也会使该版本失效。 */
function originalStamp(target:LocalTarget,current:Snapshot,{spec,result}:Original) {
  if (spec.kind!=='write'||result.status!=='succeeded'||!result.started||result.stamp!==spec.stamp||
    result.before!==spec.before||result.after!==spec.after||current.before!==result.after||
    current.version!==result.version) changed()
  // 损坏回执可能仍有非空时间或混入命令退出码，无法证明原写入已完整闭合，不据此申请反向操作。
  if (!(Date.parse(result.startedAt)<=Date.parse(result.finishedAt))||result.exitCode!==undefined) changed()
  // 用当前完整后态倒推原样例仅有的合法前态，只在内存复核原始动作；不把新编辑合并进反向申请。
  const {after,part}=swap(current,'undo')
  const bytes=Buffer.from(current.bytes)
  part.copy(bytes,current.offset)
  // 用原文件身份和倒推的字节重算批准内容，排除同路径但来源不同的历史差异。
  const priorState={...current,bytes,line:prior,before:after,version:spec.version}
  if (!isDeepStrictEqual(describe(target,priorState,'write').spec,spec)) changed()
  return spec.stamp
}

/** 生成只读预览，反向写入必须提供服务内原成功记录。只返回确定的动作和版本，永不在申请阶段执行。 */
export function prepareLocal(target:LocalTarget,kind:Kind,original?:Original):LocalSpec {
  try {
    const snapshot=capture(target)
    const reference=kind==='undo'&&original?originalStamp(target,snapshot,original):undefined
    return describe(target,snapshot,kind,reference).spec
  } catch {return changed()}
}

/** 写后又撤销时，当前文件已不再是反向许可的输入。用两份独立回执及原目录重建写后快照，仅核对，不写盘。 */
export function checkReversed(target:LocalTarget,write:Original,undo:Original) {
  try {
    const restored=capture(target),{spec,result}=undo
    // 仅内容恢复不足以证明由本次动作完成。目录、完整版本、起止时间与回执中的动作都要指向这次撤销。
    if(spec.kind!=='undo'||result.status!=='succeeded'||!result.started||result.exitCode!==undefined||
      result.stamp!==spec.stamp||result.before!==spec.before||result.after!==spec.after||
      restored.version!==result.version||restored.before!==result.after||result.after!==write.spec.before)changed()
    if(!(Date.parse(write.result.finishedAt)<=Date.parse(result.startedAt)&&
      Date.parse(result.startedAt)<=Date.parse(result.finishedAt)))changed()
    // 后续等长编辑或同名换件也必须拒绝。只用内存还原两列，保留全部用户行，再核原写入和反向预览印记。
    const {part,after}=swap(restored,'write'),bytes=Buffer.from(restored.bytes)
    part.copy(bytes,restored.offset)
    const written={...restored,bytes,line:desired,before:after,version:write.result.version}
    const reference=originalStamp(target,written,write)
    if(!isDeepStrictEqual(describe(target,written,'undo',reference).spec,spec))changed()
  }catch{changed()}
}

/** 同一份检查同时服务待批复查与实际执行。只使用现场重建的数据，防止申请后串换程序、参数或拟写字节。 */
function checked(target:LocalTarget,spec:LocalSpec) {
  const snapshot=capture(target)
  const action=describe(target,snapshot,spec.kind,spec.kind==='undo'?spec.original:undefined)
  if (!isDeepStrictEqual(action.spec,spec)) changed()
  return {snapshot,...action}
}

/** 只核对当前目录与完整动作。任一条件不符均由上层使该请求失效，不能自动重提或改用相似目标。 */
export function checkLocal(target:LocalTarget,spec:LocalSpec):void {
  try {checked(target,spec)}
  catch {changed()}
}

/** 为本人选中的本机模拟表单取已核实的写后首行。只复用命令原件的比对，不启动程序、读取备注内容到表单或恢复旧许可。 */
export function formHeader(target:LocalTarget,spec:LocalSpec):string {
  if (spec.kind!=='command') return changed()
  try {
    const {snapshot}=checked(target,spec)
    if (snapshot.line!==desired) return changed()
    return snapshot.line
  } catch {return changed()}
}

/** 用同一可写句柄核对完整前态，再定点替换一次。调用写系统接口后任何含糊结果均保留待核实，不补写或回滚。 */
function apply(target:LocalTarget,snapshot:Snapshot,part:Buffer,result:LocalResult) {
  const {file,revision,bytes,owner,offset}=snapshot
  const fd=openSync(file,'r+')
  try {
    if (object(fstatSync(fd,{bigint:true})).revision!==revision) changed()
    // 完整比对包含用户备注在内的全部行，即使文件大小恰好相等也不能跳过。
    const held=Buffer.alloc(bytes.length)
    if (readSync(fd,held,0,held.length,0)!==bytes.length||!held.equals(bytes)) changed()
    // 句柄可能仍指向被移开的文件，最后同时重验原位置与句柄。读写之间不向页面或调度器让出执行权。
    if (location(target).owner!==owner||object(lstatSync(file,{bigint:true})).revision!==revision||
      object(fstatSync(fd,{bigint:true})).revision!==revision) changed()
    result.startedAt=new Date().toISOString()
    result.started=true
    // 只写字段对应的固定字节范围，不新建、截断或整体替换文件。短写即使可补齐也禁止自动重发。
    if (writeSync(fd,part,0,part.length,offset)!==part.length) changed()
    fsyncSync(fd)
  } finally {closeSync(fd)}
}

/** 供上层消费一次许可后调用。执行效果、时间与原动作绑定，只有整份后态复查通过才可标为成功。 */
export async function executeLocal(target:LocalTarget,spec:LocalSpec):Promise<LocalResult> {
  const result:LocalResult={status:'expired',started:false,stamp:spec.stamp,before:spec.before,after:'',version:'',
    output:'原目标或版本已变化，未执行。',startedAt:'',finishedAt:''}
  let observed=''
  try {
    // 异步等待命令退出期间只对照本次核准的目标，防止调用方重用同一对象而复查另一项目。
    const local={...target}
    const {snapshot,part,spec:verified,programIdentity}=checked(local,spec)
    // 原许可只允许 prior 到 desired 的定点变更。命令只接收这两份表头，其他行始终仅由宿主核对原件。
    if (verified.kind==='command') observed=await runCheck(verified,snapshot.line,programIdentity,result,local.originalOrder?prior:undefined)
    else apply(local,snapshot,part,result)
    // 上报的是实际执行后的版本。窗口批准、子进程已启动或字节已写出，单独任何一项都不构成完整成功证据。
    const actual=capture(local)
    if (actual.owner!==snapshot.owner||actual.id!==snapshot.id||actual.before!==verified.after||
      verified.kind==='command'&&actual.version!==snapshot.version) changed()
    // 只把确认过的实际后态写进回执，测试失败保留真实退出码，不冒充版本核对失败。
    result.after=actual.before
    result.version=actual.version
    result.output=observed||(verified.kind==='write'?'已写入并核对完整文件。':'已恢复并核对完整文件。')
    result.status=result.exitCode?'failed':'succeeded'
  } catch {
    // 已经尝试写入或确认过命令启动时，失联不能被解释成未执行，更不能重试。
    if (result.started) {
      result.status='unknown'
      // 后续编辑可能导致后态失效。保留已核实的固定回显并标注输入版本，不能据此认定新版测试通过。
      result.output=observed?'旧版检查输出“'+observed+'”，当前结果待核实。':'已尝试执行，结果待核实。'
    }
  }
  result.finishedAt=new Date().toISOString()
  return result
}
