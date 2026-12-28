import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {permittedPath} from './checkoutFiles'
import {batchRules,isolated} from './checkoutGitRun'
import {digest,executable,gitScope,type GitInput} from './checkoutGitScope'
import {directory} from './projectIndex'
import {readLocalFile} from './sources'
import {exportHeader as current,exportExample as example} from './reviewChecks'

type Root={id:string,root:string,identity:string}
export type SnapshotInput={home:string,git:string,front:Root,service:Root,verify:()=>void}
type Version=1|2
type File={path:string,kind:'change'|'reference'|'add',version:string,content:string}
type Repository={id:string,name:'前端'|'服务',head:string,branch:string,checkout:string,files:File[]}
export type ReviewSnapshot={version:Version,stamp:string,repos:Repository[]}

// 模板的用户行只参与宿主原件核对。交接内容按已确认范围逐项构造，不裁剪包含其他改动的工作区差异。
const old='姓名,电话,房间'
const template={path:'导出模板.csv',kind:'change',content:'@@ -1 +1 @@\n-'+old+'\n+'+current} as const
const contract={path:'字段约定.csv',kind:'reference',content:current} as const
const testCase={path:'空房间号用例.csv',kind:'add',content:example} as const
type Selected=typeof template|typeof contract|typeof testCase

/** 将读取失败或证据不符都视为当前版本不可用，保留已有的核权和资源上限提示，不传递宿主异常详情。 */
function changed(error?:unknown):never {
  if (error instanceof Error&&['SCOPE_DENIED','SOURCE_LIMIT','SOURCE_UNSUPPORTED'].includes(error.message))
    throw Error(error.message)
  throw Error('SOURCE_CHANGED')
}

/** 只在本包的两份原始绑定下核权。按原根身份区分同名副本，目录移动或窗口撤权均终止本次采集。 */
function check(input:SnapshotInput) {
  const {front,service,home}=input
  input.verify()
  if (!front.id||!service.id||front.id===service.id||front.root!==join(home,'前端')||service.root!==join(home,'服务'))
    throw Error('SCOPE_DENIED')
  // 必须在读取任一仓库之前同时取得两份授权，不能拼接不同时点获准的资料。
  const owner=directory(home).identity
  if (directory(front.root).identity!==front.identity||directory(service.root).identity!==service.identity) changed()
  return owner
}

/** 前端只比已核实的写后整件，服务只比原约定。身份、字节和改动时间共同标记版本，恢复同字节后须重新取证。 */
function selectedFile(root:string,selected:Selected):File {
  const expected=selected.kind==='change'?current+'\n用户备注,保持,原样\n':
    selected.kind==='reference'?current+'\n':example
  let identity=''
  const {bytes,version}=readLocalFile(join(root,selected.path),info=>{
    // 路径获准后仍可能被替换。用原句柄读前读后核对链接数和对象，不能向复核者带出额外内容。
    if (!info.isFile()||info.nlink!==1n||info.size!==BigInt(Buffer.byteLength(expected))) changed()
    const now=[info.dev,info.ino,info.birthtimeNs,info.ctimeNs,info.mtimeNs].join('/')
    if (identity&&identity!==now) changed()
    identity=now
  })
  if (!bytes.equals(Buffer.from(expected))) changed()
  return {...selected,version:digest(identity+version)}
}

/** 复用文件页对独立检出、元数据及文件路径的校验。只接受指定目录本身的仓库，不追随工作树到其他仓。 */
function observe(input:SnapshotInput,owner:string,name:Repository['name'],selection:Selected[]) {
  const {id,root,identity}=name==='前端'?input.front:input.service
  const paths:string[]=selection.map(file=>file.path)
  const source:GitInput={root,git:input.git,allowedRoots:[],
    allow:path=>paths.includes(path)&&permittedPath(root,path),
    verify:()=>{if (check(input)!==owner) changed()}}
  // 仅接受宿主提供的独立工具，不能从演练目录或 PATH 选择同名程序。
  const git=executable({...source,allowedRoots:[input.home]})
  if (!git) throw Error('SOURCE_UNSUPPORTED')
  const scope=gitScope(source)
  if (!scope?.head||!scope.index) changed()
  // Git 的索引变化会影响暂存依据。单独保留检出摘要，便于区分基线失效和某个获准文件换版。
  const rules=batchRules(source,paths)
  const files=selection.map(file=>selectedFile(root,file))
  if (!isDeepStrictEqual(batchRules(source,paths),rules)) changed()
  const checkout=digest(JSON.stringify([owner,identity,scope.identity,rules.versions]))
  const repo:Repository={id,name,head:scope.head,branch:scope.branch,checkout,files}
  return {repo,scope,source,paths,git}
}

/** 对照指定文件的提交、索引及原始字节。仅核对一个受跟踪的基准和可选新增项，不查其他目录的差异。 */
async function verifyBaseline(observed:ReturnType<typeof observe>) {
  const {repo,scope,source,paths,git}=observed
  await isolated(source,scope,git,async run=>{
    const tree=await run(['ls-tree','-z',repo.head,'--',...paths])
    const [path,added]=paths
    const object=/^100644 blob ([0-9a-f]{40})\t/.exec(tree.toString('utf8'))?.[1]
    // 基线只能包含指定的常规文件。额外的用例若已入库或已暂存，便不能冒充本轮新增的未跟踪样本。
    if (!object||!tree.equals(Buffer.from('100644 blob '+object+'\t'+path+'\0'))) changed()
    const index=await run(['ls-files','--stage','-z','--',...paths])
    if (!index.equals(Buffer.from('100644 '+object+' 0\t'+path+'\0'))) changed()
    // 读取经核对的提交原件，不能由当前文件反推基线，也不执行文本过滤器或外部差异程序。
    const bytes=await run(['show','--no-textconv','--no-ext-diff',repo.head+':'+path,'--',path])
    if (!bytes.equals(Buffer.from((repo.name==='前端'?old:current)+'\n'))) changed()
    if (!added) return
    // 仅第二版查询新增用例。忽略项、删除后重建或冲突均不能解释为正常新增。
    const status=await run(['status','--porcelain=v1','-z','-uall','--no-renames','--ignore-submodules=all','--',added])
    if (!status.equals(Buffer.from('?? '+added+'\0'))) changed()
  })
}

/** 固定顺序合并两仓证据，版本和文件集合均参与总印记。未选用例连路径也不查，不接收外部文件清单。 */
function capture(input:SnapshotInput,version:Version) {
  if (version!==1&&version!==2) changed()
  const owner=check(input)
  const front=observe(input,owner,'前端',version===1?[template]:[template,testCase])
  const service=observe(input,owner,'服务',[contract])
  // 两个仓库都必须能单独定位，不能把同仓异树或中途撤权的半份材料交给下一步。
  if (front.scope.store===service.scope.store||check(input)!==owner) changed()
  const repos=[front.repo,service.repo]
  const snapshot:ReviewSnapshot={version,repos,stamp:digest(JSON.stringify([version,repos]))}
  return {front,service,snapshot}
}

/** 只重验服务已保存且核实过基线的快照。实际使用前后同步核对原件与检出，不能拿页面提供的印记代替完整比较。 */
export function verifySnapshot(input:SnapshotInput,snapshot:ReviewSnapshot):void {
  try {
    if (!isDeepStrictEqual(capture(input,snapshot.version).snapshot,snapshot)) changed()
  } catch (error) {changed(error)}
}

/** 首次交接按指定版本采集。重查时额外传入原快照，若变化则整份拒绝，绝不悄悄改用另一版或返回部分内容。 */
export async function reviewSnapshot(input:SnapshotInput,version:Version,expected?:ReviewSnapshot):Promise<ReviewSnapshot> {
  try {
    const {front,service,snapshot}=capture(input,version)
    if (expected&&!isDeepStrictEqual(expected,snapshot)) changed()
    await verifyBaseline(front)
    await verifyBaseline(service)
    // 异步子进程之间可能发生换分支、目录解绑或编辑；最后同时复验两份现场，旧结果不能为新文件背书。
    verifySnapshot(input,snapshot)
    return snapshot
  } catch (error) {return changed(error)}
}
