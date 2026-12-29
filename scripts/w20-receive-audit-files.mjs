import {createHash} from 'node:crypto'
import {lstatSync,readdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as equal} from 'node:util'
import {directory,parse,snapshot} from './win-accept-archive.mjs'
import {safeJson} from './win-report.mjs'
import {archive,historyEvidence} from './w20-archive.mjs'
import {pins,readyPin} from './w20-evidence-map-pin.mjs'

const project=dirname(dirname(fileURLToPath(import.meta.url)))
// 历次只保留已确认的索引与临时报告摘要。新候选另在首次保存时绑定本次原件，不得改用前一包。
const frozen={
  4:{batch:'5id8jbrk',indexHash:'e23e5bfd55680dc0229138523eb8c6a0467713999f78e259ba393ef9aff5eeb6',
    rawHash:'b55061fbe7555def8bfe6f7cfba0322af0fef3d4c751a5fc2ad06ec568120057'},
  5:{batch:'o_30jmsm',indexHash:'824717221655e505166cfd56202aaa593b21928da71120ee7e9ad551cce74119',
    rawHash:'6b31fe852cc553e5caf5531679f7ab719526831eb5efc251aea56685adf0bbc1'},
  6:{batch:'tr9e2ovm',indexHash:'75e3f2188b40baceb6c8d4988f89d6c77e39322c499454b95be721eaefb92db5',
    rawHash:'ba89630078b879755c9b336a0c5e646868b95051e9e08673afe014997d9dcc97'},
  7:{batch:'9nall20k',indexHash:'af6254cd2045adbf655314cc703b3da1db161aa07e3e511f03b0752f95f51016',
    rawHash:'8bb2ad120433ab4aea10a4bb804550aa8aa9b621c5db16b22e4faf94e683afb3'}
}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const stages=['verify','verify','verify','verify','ask']
const names=['T05-记录-1440.png','T05-接收-1280.png','T05-纳入-1280.png','T05-文字核验-1024.png','result.json']
const digest=/^[a-f0-9]{64}$/

/** 先固定候选和本人指定的唯一八位短号。旧签发只认原批；新包不得根据输入路径、库文件或旧版索引选择登记。 */
export function scopeOfBatch(batch,edition=4){
  if(typeof batch!=='string'||!/^[a-z0-9_]{8}$/.test(batch)||![4,5,6,7,8].includes(edition)||
    Object.entries(frozen).some(([key,row])=>(edition===Number(key))!==(batch===row.batch)))throw Error('RECEIVE_BATCH')
  // 组合三与原批次一道移出代码仓。按版号只读同一归档，原临时库的位置与权限约束均不改变。
  const pin=pins[edition],base=join(historyEvidence,'p4-w20-r'+edition)
  // 历史复算保留各版原批。新包不能用占位、旧包或旧清单进入原件读取。
  if(!readyPin(edition))throw Error('RECEIVE_PIN')
  // 历史回查读已归档的摘要。独占保存仍以原工程目录为目标，调用者不能指定输出位置。
  const workspace=join(project,'docs','evidence','p4-w20-r'+edition)
  return {edition,pin,batch,base,files:join(base,'实装',batch),output:join(base,'组合三只读核对.json'),workspace}
}

/** 在内存中确认场景、登记、批次、四张图及末尾唯一结果。真正打开文件时只使用脚本内的固定名称。 */
export function checkIndex(index,{edition,pin,batch}){
  const proof=index.原件
  if(index.批次!==batch||index.场景!=='qreceive'||index.实际外发模式!==true||index.截图数!==4||
    proof.包!==pin.package||proof.清单!==pin.manifest||proof.来源!=='当前用户实装'||proof.原件复核!==true||
    proof.profiles!==1||proof.starts!==1||proof.安装.产品!=='Bandi W20 Candidate '+edition)
    throw Error('RECEIVE_CANDIDATE')
  // 即使报告与索引互相吻合，也不能借额外图片、目录前缀或重复条目读取同批其他内容。
  if(!equal(index.清单.map(row=>row.文件),names)||index.清单.some(row=>!digest.test(row.摘要)||
    !Number.isSafeInteger(row.字节)||row.字节<1||row.字节>(row.文件==='result.json'?16384:1500000)))
    throw Error('RECEIVE_LIST')
}

/** 按归档器登记校验这一批，禁止扫其他短号。历史候选仍须匹配固定索引，第五候选起还要比对首次保存的记录。 */
function checkedArchive(scope,expected){
  const {batch,base,files,edition}=scope
  const identities=[base,join(base,'实装'),files].map(directory)
  const raw=snapshot(join(files,'核验索引.json'),16384),indexHash=hash(raw)
  if(frozen[edition]&&indexHash!==frozen[edition].indexHash||edition>=5&&expected&&expected.核验索引摘要!==indexHash)
    throw Error('RECEIVE_INDEX')
  // 只允许 qreceive 进入完整归档验证，先拒绝其他同版场景，再核包身份、原图和实传阶段。
  const index=parse(raw)
  checkIndex(index,scope)
  if(!equal(archive(['--check-r'+edition,batch]),[batch])||!equal(index.原件.安装,parse(snapshot(join(base,'安装核对.json'),16384)))||
    !raw.equals(snapshot(join(files,'核验索引.json'),16384)))throw Error('RECEIVE_ARCHIVE')
  return {identities,indexHash,index}
}

/** 原批 Windows 报告是 CRLF，归档规范是 LF。逐字复原允许的唯一换行差异，禁止靠 JSON 等值放过改序或改写。 */
export function originalDigest(actual,saved,edition){
  const rawHash=hash(actual)
  if(![4,5,6,7,8].includes(edition)||frozen[edition]&&rawHash!==frozen[edition].rawHash||
    !Buffer.from(safeJson(parse(actual))).equals(saved)||
    !actual.equals(Buffer.from(saved.toString('utf8').replaceAll('\n','\r\n'))))throw Error('RECEIVE_NORMALIZE')
  return rawHash
}

/** 以已核实的归档逐件核对本轮临时根。只收同一批四张脱敏图和单个结果，不从清单拼接外部路径。 */
function compareFiles({files,edition},folder,index){
  const shots=join(folder,'shots')
  if(!equal(index.原件,parse(snapshot(join(folder,'candidate.json'),16384))))throw Error('RECEIVE_CANDIDATE')
  if(!equal(readdirSync(files).sort(),['核验索引.json',...names].sort()))throw Error('RECEIVE_FILES')
  if(!equal(readdirSync(shots).sort(),names.slice(0,4).sort()))throw Error('RECEIVE_SHOTS')
  // 单链接、原位置、实际字节与登记摘要四项均须一致，末尾结果也必须命中同一份索引。
  for(const [i,name] of names.entries()){
    const row=index.清单[i],result=name==='result.json'
    const saved=snapshot(join(files,name),row.字节)
    const actual=snapshot(join(result?folder:shots,name),result?16384:row.字节)
    if(saved.length!==row.字节||hash(saved)!==row.摘要)throw Error('RECEIVE_REPORT')
    if(result)return {digest:row.摘要,calls:parse(saved).结果.实传,rawHash:originalDigest(actual,saved,edition)}
    if(!actual.equals(saved))throw Error('RECEIVE_IMAGE')
  }
  throw Error('RECEIVE_RESULT')
}

/** 复算原实装的两轮各四次核验加一次正文。只对比数字与阶段，未知用量和费用保持原值。 */
export function confirmMeter(bytes,calls){
  const rows=bytes.toString('utf8').trim().split('\n').map(line=>parse(Buffer.from(line)))
  if(rows.length!==10||calls?.length!==rows.length)throw Error('RECEIVE_METER')
  rows.forEach((row,i)=>{
    const {stage,status,elapsedMs,requestBytes,responseBytes,tokens}=row
    // 只认原生客户端发出的计量帧。额外字段、未知金额转零和未经授权的阶段均不能算入本批。
    if(!equal(row,{op:'meter',stage,status,elapsedMs,requestBytes,responseBytes,tokens}))throw Error('RECEIVE_FRAME')
    if(status!==200||stage!==stages[i%5]||!equal(calls[i],{用途:stage,耗时毫秒:elapsedMs,请求字节:requestBytes,
      响应字节:responseBytes,实报Token:tokens,费用:null}))throw Error('RECEIVE_USAGE')
  })
}

/** 按 win-trial-scope 的原物理身份公式复算本次工作区。不调用原启动器，避免签发许可、检查本机客户端或更换目录。 */
function original(folder){
  const marker=join(folder,'.w20-created'),lock=directory(marker)
  const index=snapshot(join(folder,'workspace-w20.json'),300),entry=parse(index)
  if(entry.version!==1||!/^bandi-org-[a-zA-Z0-9]{6}$/.test(entry.folder)||
    !equal(Object.keys(entry).sort(),['folder','seal','version'])||readdirSync(marker).length)throw Error('RECEIVE_WORKSPACE')
  const root=join(folder,entry.folder),profile=join(root,'profile'),database=join(profile,'bandi-p3-review.sqlite')
  // 此次只有一个创建标记、一个已消费启动票据。个人工作区、额外启动或运行中尚未消费的票据均不适用。
  const origin=[root,profile,...['商城研发','虚构资料','文档导出'].map(name=>join(root,name))].map(directory).join('|')
  const issued=readdirSync(root).filter(name=>name.startsWith('.w19-'))
  if(issued.length!==1||!/^\.w19-[a-f0-9]{64}\.used$/.test(issued[0]))throw Error('RECEIVE_USED')
  const used=directory(join(root,issued[0]))
  const info=lstatSync(database,{bigint:true})
  // 先检查文件身份再取头部。原库若已换件、重建或增加硬链接，不读取任何数据库正文。
  const id=[info.dev,info.ino,info.birthtimeNs].join('/')
  if(!info.isFile()||info.nlink!==1n||hash(JSON.stringify(['W20',origin,id]))!==entry.seal)
    throw Error('RECEIVE_SEAL')
  return {database,profile,id,origin,used,lock,index:hash(index)}
}

/** 只收完整提交的回滚日志格式，不允许 SQLite 在复核时发现附属件、转入 WAL 或尝试恢复。 */
function closed(database){
  if(['-wal','-shm','-journal'].some(suffix=>lstatSync(database+suffix,{throwIfNoEntry:false})))throw Error('RECEIVE_BUSY')
  const bytes=snapshot(database,64*1024*1024)
  if(!bytes.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))||bytes[18]!==1||bytes[19]!==1||
    bytes.readUInt32BE(68)!==0x42445233||bytes.readUInt32BE(60)!==1||!bytes.readUInt32BE(40))throw Error('RECEIVE_HEADER')
  // 页数、提交计数与实际文件长度同时符合，避免将新库建表过程中的暂态当成可读取原件。
  const n=bytes.readUInt16BE(16),size=n===1?65536:n,pages=bytes.readUInt32BE(28)
  if(size<512||(size&(size-1))||pages<2||pages*size!==bytes.length||
    bytes.readUInt32BE(24)!==bytes.readUInt32BE(92))throw Error('RECEIVE_PAGES')
  return hash(bytes)
}

/** 只接受唯一授权短号，固定从仓内 release 读取。前后重算同批物理身份及内容，返回值只供内部比对。 */
export function originals(id,edition=4,expected){
  const scope=scopeOfBatch(id,edition)
  if(process.platform!=='win32')throw Error('RECEIVE_BATCH')
  const {identities,indexHash,index}=checkedArchive(scope,expected)
  const release=join(project,'release'),folder=join(release,'bandi-w20-'+id)
  const parents=[project,release,folder,join(folder,'shots')].map(directory)
  // 复查时在接触原库前排除错批、变更的原图和结果，报告的摘要不能由数据库内容反推。
  const {calls,digest,rawHash}=compareFiles(scope,folder,index)
  if(expected&&(expected.原结果摘要!==rawHash||expected.归档结果摘要!==digest))throw Error('RECEIVE_MISMATCH')
  const records=original(folder),meter=snapshot(join(records.profile,'meter.jsonl'),65536)
  // 必须先通过对应实装用量核对，再读已绑定的单一原库。
  confirmMeter(meter,calls)
  const bytes=closed(records.database)
  if(!equal(original(folder),records))throw Error('RECEIVE_REPLACED')
  return {parents,identities,indexHash,records,bytes,digest,rawHash,meter:hash(meter)}
}
