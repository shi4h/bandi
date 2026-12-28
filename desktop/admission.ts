import {createHash} from 'node:crypto'
import {z} from 'zod'

// 这是已落入班底分工与草稿契约的目标名称。驱动、实例和授权独立核实，不能由名称推断能力。
export const engineName=z.enum(['Codex','Antigravity'])
export type Engine=z.infer<typeof engineName>

const ref=z.string().min(1).refine(value=>value.trim()===value)
const profile=z.strictObject({
  engine:engineName,scopeId:ref,clientVersion:ref,profileRef:ref,
  accountRef:ref,model:ref,policyRevision:ref,permissionRevision:ref,toolsRevision:ref,
  // 运行目录、线程和缓存归属应由适配器核对，禁止传入凭据和本地路径。
  isolatedContext:z.boolean(),nativeMemory:z.boolean(),threadReadOnly:z.boolean(),
  turnReadOnly:z.boolean(),hostActionsDisabled:z.boolean(),nativeApprovalEnforced:z.boolean()
})
export type Profile=z.infer<typeof profile>
type Target={engine:Engine;scopeId:string;current?:Profile;requireSystemIsolation?:boolean}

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
function restriction(id:Id,current:Profile,requireSystemIsolation?:boolean) {
  if (id==='E02' && requireSystemIsolation) return '当前个人模式未验证系统级隔离'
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
  const proof=current&&applicable(current,evidence,now)
  const missing:Record<Id,string>={
    E01:target.engine==='Antigravity'?'隔离登录、客户端版本与模型目标未核实':'当前账号、客户端版本与模型目标未核实',
    E02:'尚未验证引擎只会收到本次选中的资料',
    E03:'尚未验证新会话能排除其他范围的摘要和已撤销记忆',
    E04:'尚未在同一配置下验证原生只读、审批和宿主限制'
  }
  const checks=(Object.keys(labels) as Id[]).map((id):Check=>{
    // 原来只检查有效报告的策略，缺证、过期或换版时会掩盖已知串用等禁令。只采信本目标的现行限制，绝不拿旧报告补证。
    const limit=current&&restriction(id,current,target.requireSystemIsolation)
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
