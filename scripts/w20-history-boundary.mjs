import assert from 'node:assert/strict'
import {lstatSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as equal} from 'node:util'
import {beforeHistory} from './w20-history.mjs'
import {roots} from './w20-roots.mjs'

const mode='roots-boundary'
const armed={boundary:'armed'}
const released={boundary:'released',leases:6,breaks:0,positive:12,conflicts:8}
const limits=Object.freeze({阶段:'手选项目期间',文件租约:6,只读打开正控:12,观察期租约中断:0,独占目录:4,
  列目录共享冲突正控:8,已解除:true,系统读取次数:null,系统枚举次数:null,覆盖启动阶段:false,覆盖元数据:false})

/** 只对独立实装组验证正控、解除和本机边界。返回移除附加字段的原件，仍须复用 roots 的全字段与原图校验。 */
export function boundaryProof(name,result){
  assert.ok(name===mode&&result?.场景==='T01'&&result.原件一致===true,'HISTORY_SCOPE')
  const {系统边界, ...original}=result
  assert.ok(equal(系统边界,limits),'HISTORY_BOUNDARY')
  // 标准组与限制组不能互换。主动锁只能限制已知位置的成功打开，不能代替主进程和服务自己的访问尝试记录。
  const history={来源:'本批隔离实窗',模拟来源:['Mira','Orca','CLI'],启动已有文件:3,手选前随机记录:3,原件一致:6,
    隔离搜索路径无Orca入口:true,手选后项目:2,本地问答记录:0,实窗读取次数:null,实窗枚举次数:null,
    应用层观察:{主进程阳性:7,服务阳性:7,已选目录枚举阳性:true,已选文件打开阳性:true,
      外部读取尝试:0,外部枚举尝试:0,外部其他访问:0,两进程签收:true}}
  assert.ok(equal(result.外部历史,history),'HISTORY_PROBE')
  return original
}

/** 仅固定四个目录和六份合成记录。父进程只收到新样本槽位及十一个物理号，不允许提供路径、已有工作区或查询目标。 */
function binding(ui){
  const {root}=ui,slot=basename(root).slice('bandi-org-'.length)
  assert.ok(dirname(root)===tmpdir()&&basename(root)==='bandi-org-'+slot&&/^[A-Za-z0-9]{6}$/.test(slot))
  const base=join(root,'外部历史'),dirs=['Mira','Orca','CLI'].map(name=>join(base,name))
  const files=dirs.flatMap(dir=>['旧记录.txt','本轮虚构线程.jsonl'].map(name=>join(dir,name)))
  // 原脚本已在同一进程逐字核实旧记录并独占生成当次新记录。此处再核实物理身份和路径均未被替换。
  const ids=[root,base,...dirs,...files].map((path,index)=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(info.ino>0n&&realpathSync.native(path)===path&&!info.isSymbolicLink())
    assert.ok(index<5?info.isDirectory():info.isFile()&&info.nlink===1n)
    return String(info.ino)
  })
  assert.ok(new Set(ids).size===ids.length)
  return {boundary:mode,slot,ids}
}

/** 仅本机受控父协议。先锁定再操作，回执未解除时禁止重看文件或签发任何证明，异常不重复执行。 */
export async function during(control,frame,select){
  control.write(frame)
  assert.ok(equal(await control.read(),armed),'HISTORY_UNARMED')
  let result
  try{
    result=await select()
  }finally{
    // 正常与界面失败都要通知释放。断管另由观察线程超时回收，绝不从提前结束推断没有访问。
    control.write({boundary:'finished'})
    assert.ok(equal(await control.read(),released),'HISTORY_RELEASE')
  }
  return result
}

/** 在同一个实装 roots 窗口补充受限对照。启动和结束照旧核对六份原件，手选仅复用原 T01 动作，无引擎和资料外发。 */
export async function run({ui,output,channel,control,stage}){
  assert.ok(process.platform==='win32'&&stage==='installed'&&process.env.BANDI_WIN_ACCEPTANCE===stage&&
    process.env.BANDI_W20_CANDIDATE==='1'&&ui?.child&&ui.app?.process&&control,'HISTORY_INSTALLED')
  const parent=tmpdir(),release=join(dirname(fileURLToPath(import.meta.url)),'..','release')
  assert.ok(dirname(parent)===release&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  // 只有新建且尚未签发个人工作区的本批测试根有效，普通 roots 不会经过此处。
  assert.ok(realpathSync.native(parent)===parent&&dirname(ui.root)===parent)
  for(const name of ['.w20-created','workspace-w20.json'])assert.ok(!lstatSync(join(parent,name),{throwIfNoEntry:false}))
  const after=await beforeHistory(ui,channel),frame=binding(ui)
  const result=await during(control,frame,()=>roots({ui,output}))
  assert.ok(equal(binding(ui),frame),'HISTORY_CHANGED')
  // 由原入口签收两进程收尾证据并比对原字节。解锁后只做原定检查，不续发任何操作。
  const evidence={...result,外部历史:await after(),系统边界:{...limits}}
  boundaryProof(mode,evidence)
  return evidence
}
