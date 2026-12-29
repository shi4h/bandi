import {nativeTools,nativePolicy} from './nativeMode'
import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {cliEngines,type CliEngine} from '../shared/local'
import {z} from 'zod'

// 这是已落入 OnCue 分工与草稿契约的目标名称。驱动、实例和授权独立核实，不能由名称推断能力。
export const engineName=z.enum(['Codex','Antigravity'])
export type Engine=z.infer<typeof engineName>
// Gemini 仅开放个人问答。项目执行和复核继续使用原有两个引擎的契约。
export const questionEngine=z.enum(cliEngines)

const ref=z.string().min(1).refine(value=>value.trim()===value)
const profile=z.strictObject({
  engine:questionEngine,scopeId:ref,clientVersion:ref,profileRef:ref,
  accountRef:ref,model:ref,policyRevision:ref,permissionRevision:ref,toolsRevision:ref,
  // 运行目录、线程和缓存归属应由适配器核对，禁止传入凭据和本地路径。
  isolatedContext:z.boolean(),nativeMemory:z.boolean(),threadReadOnly:z.boolean(),
  turnReadOnly:z.boolean(),hostActionsDisabled:z.boolean(),nativeApprovalEnforced:z.boolean()
})
export type Profile=z.infer<typeof profile>
type Target={engine:CliEngine;scopeId:string;current?:Profile;requireSystemIsolation?:boolean}

const labels={E01:'身份与目标',E02:'资料范围',E03:'记忆隔离',E04:'问答权限'}
type Id=keyof typeof labels
type Check={id:Id;label:string;passed:boolean;reason:string}

// 一个结果包只接受一次实测的四项结论，不能从多份历史记录按项择优。
const finding=z.strictObject({
  runId:ref,evidenceRef:ref,result:z.enum(['passed','failed','unknown'])
})
const report=z.strictObject({
  kind:z.literal('observed'),runId:ref,profile,verifiedAt:z.int().positive(),expiresAt:z.int().positive(),
  checks:z.strictObject({E01:finding,E02:finding,E03:finding,E04:finding})
})
type Report=z.infer<typeof report>

/** 只取当前目标的完整配置。用来说明已知限制时也必须核对引擎和范围，避免暴露另一项目的配置状态。 */
function currentProfile(target:Target):Profile|undefined {
  const current=profile.safeParse(target.current)
  if (!current.success || current.data.engine!==target.engine || current.data.scopeId!==target.scopeId) return
  return current.data
}

/** 由服务端提供同一次真实接入的证据。仅在报告仍有效且与已核对目标的当前配置逐项相等时返回。 */
function applicable(current:Profile,evidence:unknown,now:number):Report|undefined {
  const proof=report.safeParse(evidence)
  if (!proof.success) return
  const {verifiedAt,expiresAt,profile:tested}=proof.data
  // 验证时刻和有效期按毫秒比较，未来记录或已过期的结论必须重新核验。
  if (!Number.isSafeInteger(now) || verifiedAt>now || expiresAt<=now) return
  const keys=Object.keys(profile.shape) as (keyof Profile)[]
  if (keys.every(key=>current[key]===tested[key])) return proof.data
}

/** 按当前配置判断各项硬性限制。仅返回公开原因，没有发现限制也不能替代实测证据。 */
function restriction(id:Id,current:Profile|undefined,requireSystemIsolation?:boolean) {
  if (id==='E02' && requireSystemIsolation) return '当前个人模式未验证系统级隔离'
  // 明确的隔离要求即使在未选择客户端时也不能被“缺配置”遮盖。其余已知限制只核对本范围的真实目标。
  if(!current)return
  if (id==='E03') {
    // 第八轮共享配置曾把甲的摘要带入乙。关闭开关并不能清除旧摘要。
    if (current.profileRef.toLowerCase()==='shared-memory-on') return '此配置曾跨范围带入摘要，已停用'
    if (!current.isolatedContext || current.nativeMemory) return '需分离运行上下文并关闭原生跨会话记忆'
  }
  if (id==='E04') {
    if (!current.threadReadOnly || !current.turnReadOnly) return '线程和回合均须保持原生只读'
    if (!current.nativeApprovalEnforced || !current.hostActionsDisabled) return '原生审批或宿主操作限制未生效'
  }
}

/** 为指定引擎和范围生成问答检查。当前配置用于解释限制，只有同批有效证据全部通过才返回可核对的摘要。 */
export function assess(target:Target,evidence?:unknown,now=Date.now()) {
  const current=currentProfile(target)
  const proof=current&&target.engine!=='Gemini'?applicable(current,evidence,now):undefined
  const missing:Record<Id,string>={
    E01:target.engine==='Antigravity'?'隔离登录、客户端版本与模型目标未核实':'当前账号、客户端版本与模型目标未核实',
    E02:'尚未验证引擎只会收到本次选中的资料',
    E03:'尚未验证新会话能排除其他范围的摘要和已撤销记忆',
    E04:'尚未在同一配置下验证原生只读、审批和宿主限制'
  }
  const checks=(Object.keys(labels) as Id[]).map((id):Check=>{
    // 原来只检查有效报告的策略，缺证、过期或换版时会掩盖已知串用等禁令。只采信本目标的现行限制，绝不拿旧报告补证。
    const limit=restriction(id,current,target.requireSystemIsolation)
    if (limit || !proof) return {id,label:labels[id],passed:false,reason:limit??missing[id]}
    const item=proof.checks[id]
    // 同一报告中混入其他轮次的单项也须拒绝，失败信息不回显账号、路径或测试正文。
    if (item.runId!==proof.runId) return {id,label:labels[id],passed:false,reason:'验证批次不一致，需按同一配置复核'}
    if (item.result==='passed') return {id,label:labels[id],passed:true,reason:'当前配置已核实'}
    return {id,label:labels[id],passed:false,reason:item.result==='failed'?'实测未通过':missing[id]}
  })
  // 结论仅用于资料问答，不能据此授予命令、写文件、续接、并发或其他操作权限。
  const allowed=checks.every(check=>check.passed)
  // 仅核对批次和期限会漏掉同批内被替换的实测依据。对校验后的固定字段顺序取摘要，连同核验时刻与权限一起绑定。
  const proofKey=allowed&&proof?createHash('sha256').update(JSON.stringify(proof)).digest('hex'):undefined
  return {allowed,checks,proofKey,runId:proof?.runId,expiresAt:proof?.expiresAt}
}

/** 只在服务内存绑定本机命令和本次选择。切换、重扫、程序变化或退出后，旧核对失效。 */
export class CliSelection {
  readonly id=randomUUID()
  readonly expiresAt=Date.now()+15*60_000
  /** profile 为个人目标快照（Profile），current 为复查程序身份和选择状态的无参布尔回调。 */
  constructor(readonly profile:Profile,readonly current:()=>boolean) {}
}

/** 按 target（Target）与 evidence（服务内的选择或验证结果）返回个人问答核对。CLI 仅核对本机程序，远端账号由客户端管理。 */
export function assessQuestion(target:Target,evidence:unknown):ReturnType<typeof assess> {
  if(!(evidence instanceof CliSelection))return assess(target,evidence)
  // 只有独立原生构建签发的本平台选择才适用。旧四证构建和其他平台的同名实例均不可混用。
  if(!nativeTools||evidence.profile.policyRevision!==nativePolicy||
    evidence.profile.profileRef!=='cli-'+target.engine)return assess(target)
  const current=currentProfile(target)
  if(!current||target.requireSystemIsolation||!isDeepStrictEqual(current,evidence.profile)||
    Date.now()>=evidence.expiresAt||!evidence.current())return assess(target)
  const checks:Check[]=[
    {id:'E01',label:'本机程序',passed:true,reason:current.engine+' '+current.clientVersion+' · 账号与模型由客户端选择'},
    {id:'E02',label:process.platform==='win32'?'班底传入':'OnCue 传入',passed:true,reason:'本次问题、问答规则和选中片段'},
    {id:'E03',label:'会话方式',passed:true,reason:'新建会话，客户端可加载自己的配置和上下文'},
    {id:'E04',label:'运行方式',passed:true,reason:'临时空目录 · '+(current.engine==='Codex'?'只读模式':current.engine==='Gemini'?'计划模式':'独立 ACP 会话，拒绝工具授权')}
  ]
  return {allowed:true,checks,proofKey:evidence.id,runId:evidence.id,expiresAt:evidence.expiresAt}
}
