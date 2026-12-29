import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as same} from 'node:util'
import {archive,groups,historyEvidence} from './w20-archive.mjs'
import {pins,readyPin} from './w20-evidence-map-pin.mjs'
import {historyProof} from './w20-doc-history-proof.mjs'
import {ownerShots} from './w20-ownership-proof.mjs'
import {readProof} from './w20-ownership-read.mjs'
import {ruleOrderProof} from './w20-rule-order.mjs'
import {directory,parse,snapshot} from './win-accept-archive.mjs'
import {safeJson} from './win-report.mjs'

const entry=fileURLToPath(import.meta.url),project=dirname(dirname(entry))
// 组合五在同一主窗先后执行两项独立计划，不应为套用文档或归属的重开证明而多启动一次。
const allowed=Object.freeze({
  'w20-ownership':{name:'T13-read.json',starts:2},
  'docdesk-full':{name:'doc-history-proof.json',starts:2},
  qrule:{name:'rule-order-proof.json',starts:1},
})
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const bytes=data=>Buffer.from(safeJson(data))
class SideError extends Error {}

/** 仅传递预定失败短码。无论命令行还是被测试导入，路径、实际报告、任意输入和系统异常都不得出现在诊断中。 */
function check(valid,reason){
  if(!valid)throw new SideError('SIDE_'+reason)
}

/** 按命令限定候选、场景和短号，返回目录身份守卫与验包依据。历史候选只读，临时夹具限独占新根。 */
function route(args,root,testPin){
  check(Array.isArray(args)&&args.length===3&&args.every(value=>typeof value==='string'),'REQUEST')
  const [op,mode,batch]=args
  check(['--check-r7','--preview-r8','--save-r8','--check-r8'].includes(op)&&Object.hasOwn(allowed,mode)&&/^[a-z0-9_]{8}$/.test(batch),'REQUEST')
  const real=directory(root)===directory(project)
  check(real?root===project&&testPin===undefined:
    dirname(root)===realpathSync.native(tmpdir())&&/^bandi-win-report-[a-z0-9]{6}$/i.test(basename(root)),'ROOT')
  // 版号固定来自命令行，真实根不得借用临时夹具的登记或尚未签发的占位。
  const edition=Number(op.at(-1)),pin=real?pins[edition]:testPin
  check(!real||readyPin(edition),'PIN')
  check([pin?.package,pin?.manifest].every(value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value))&&
    pin.package!==pin.manifest,'PIN')
  // 旁证单独存到本版目录，实装子树保持原来的严格文件清单，主报告和上一批原件都不追加内容。
  // 已实装的旁证与主件同处独立归档。保存仍限定在原工作区，临时样本不能读到真实档案。
  const evidence=real&&op!=='--save-r8'?historyEvidence:join(root,'docs','evidence')
  const base=join(evidence,'p4-w20-r'+edition),files=join(base,'实装',batch),{name}=allowed[mode]
  const parents=[root,dirname(dirname(base)),dirname(base),base,dirname(files),files]
  const ids=parents.map(directory)
  const guard=()=>check(same(ids,parents.map(directory)),'CHANGED')
  return {mode,batch,root,files,base,pin,guard,edition,save:op==='--save-r8',preview:op==='--preview-r8',name,output:join(base,name)}
}

/** 重跑原归档的包、安装、业务、实测计量、原图和索引核验。只看指定短号，拒绝拿其他候选或同批预演顶替。 */
function installed(scope){
  const {mode,batch,root,files,base,pin,guard}=scope
  guard()
  const indexBytes=snapshot(join(files,'核验索引.json'),65536),index=parse(indexBytes)
  const proof=index.原件
  check(index.场景===mode&&index.批次===batch&&index.实际外发模式===true&&proof?.原件复核===true&&
    proof.来源==='当前用户实装'&&proof.安装?.产品==='Bandi W20 Candidate '+scope.edition&&proof.profiles===1&&proof.starts===allowed[mode].starts&&
    proof.包===pin.package&&proof.清单===pin.manifest,'CANDIDATE')
  // 由主归档先核实各自的交付、原图和真实计量。旁证不能代替主报告或改变两轮核验与提问的先后顺序。
  check(same(archive(['--check-r'+scope.edition,batch],root,root===project?undefined:pin),[batch]),'ARCHIVE')
  const reportBytes=snapshot(join(files,'result.json'),65536),report=parse(reportBytes)
  const installation=snapshot(join(base,'安装核对.json'),65536)
  check(report.场景===mode&&same(report.原件,proof)&&same(parse(installation),proof.安装)&&
    index.清单.at(-1).摘要===hash(reportBytes)&&indexBytes.equals(snapshot(join(files,'核验索引.json'),65536)),'INDEX')
  guard()
  // Windows 的原始 Python 回执为 CRLF；Node 签发的候选回执和主归档都为 LF。仅接受这一种可逆的差异。
  return {index,report,indexBytes,reportBytes,installation,candidate:bytes(proof),
    raw:Buffer.from(reportBytes.toString('utf8').replaceAll('\n','\r\n'))}
}

/** 分别重算文档计量、规则生效时序或原交付归属。各组都必须绑定主档的同批原件，不可只验旁证自身。 */
function checked(scope,main,data){
  const {index,report}=main,{mode,batch}=scope
  if(mode==='docdesk-full')check(historyProof(mode,data,report.结果,scope.edition)===true,'DOCUMENT')
  // qrule 的两次核验和提问直接保存在首层结果。传入完整驱动回执才会重算计量摘要和临时规则。
  else if(mode==='qrule')check(ruleOrderProof(mode,data,report.结果,scope.edition)===true,'RULE')
  else{
    const name=ownerShots[mode]+'.png',images=index.清单.filter(row=>row.文件===name)
    check(images.length===1&&same(report.结果.截图,[name]),'IMAGE')
    readProof(data,{batch,build:index.原件.构建,frames:report.结果.交接.进度次数,image:images[0].摘要})
  }
  // 临时原件、归档归一化结果及旁证各自留独立摘要；复查不需要原程序、用户历史、运行目录或数据库。
  const {包,清单,构建}=index.原件
  return bytes({候选:scope.edition,批次:batch,场景:mode,包,清单,构建,安装核对摘要:hash(main.installation),
    候选原件摘要:hash(main.candidate),原结果摘要:hash(main.raw),归档结果摘要:hash(main.reportBytes),
    核验索引摘要:hash(main.indexBytes),旁证摘要:hash(bytes(data)),旁证:data})
}

/** 首次送存逐件对照原批控制器回执、报告及全部截图。只访问事先通过主归档的名称，原库与其他批次均不打开。 */
function source(scope,main){
  const {root,batch,name}=scope,release=join(root,'release'),folder=join(release,'bandi-w20-'+batch)
  const parents=[release,folder],ids=parents.map(directory)
  const [group]=groups(folder,main.report,false)
  const shots=join(folder,group.folder)
  parents.push(shots)
  ids.push(directory(shots))
  check(same(readdirSync(shots).sort(),group.names.slice().sort())&&
    same(main.index.清单.map(row=>row.文件),[...group.names,'result.json']),'LIST')
  for(const [i,file] of group.names.entries()){
    const image=snapshot(join(shots,file),1500000),row=main.index.清单[i]
    check(row.字节===image.length&&row.摘要===hash(image),'IMAGE')
  }
  const raw=snapshot(join(folder,name),16384),data=parse(raw)
  check(raw.equals(bytes(data)),'FORMAT')
  /** 在写入之前再取同批原件，防止核对期间同名替换。缺证或目录变化时不尝试备用批次。 */
  function guard(){
    check(same(ids,parents.map(directory))&&main.candidate.equals(snapshot(join(folder,'candidate.json'),65536))&&
      main.raw.equals(snapshot(join(folder,'result.json'),65536))&&raw.equals(snapshot(join(folder,name),16384)),'ORIGINAL')
  }
  guard()
  return {data,guard}
}

/** 依命令校验后返回批次短号。预览不落盘，保存独占写入后再复算，已有旁证的查验无须保留 release。 */
export function sideProof(args,root=project,testPin){
  try{
    const scope=route(args,root,testPin)
    const {save,preview,output,guard,batch}=scope
    // 未保存的预览须核实全部临时原件，已保存的预览和只读复查一样不依赖临时目录。
    if(save||preview&&!lstatSync(output,{throwIfNoEntry:false})){
      check(!lstatSync(output,{throwIfNoEntry:false}),'EXISTS')
      const main=installed(scope),original=source(scope,main)
      const record=checked(scope,main,original.data)
      original.guard()
      guard()
      if(preview)return batch
      writeFileSync(output,record,{flag:'wx'})
    }
    const actual=snapshot(output,32768)
    const expected=checked(scope,installed(scope),parse(actual).旁证)
    check(actual.equals(expected)&&actual.equals(snapshot(output,32768)),'MISMATCH')
    guard()
    return batch
  }catch(error){
    if(error instanceof SideError)throw error
    throw new SideError('SIDE_UNVERIFIED')
  }
}

if(process.argv[1]&&resolve(process.argv[1])===entry){
  try{console.log('候选旁证核验完成',sideProof(process.argv.slice(2)))}
  catch(error){
    console.error('候选旁证未核实',error.message)
    process.exitCode=1
  }
}
