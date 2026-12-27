import {createHash} from 'node:crypto'
import {z} from 'zod'

export type Engine='Codex'|'Antigravity'

const ref=z.string().min(1).refine(value=>value.trim()===value)
const profile=z.strictObject({
  engine:z.enum(['Codex','Antigravity']),scopeId:ref,clientVersion:ref,profileRef:ref,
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

/** 证据来源为服务端同一次真实接入核验。只有当前完整配置和实测配置逐项相等才可引用。 */
function applicable(target:Target,evidence:unknown,now:number):Report|undefined {
  const current=profile.safeParse(target.current)
  const proof=report.safeParse(evidence)
  if (!current.success || !proof.success) return
  const {verifiedAt,expiresAt,profile:tested}=proof.data
  // 验证时刻和有效期按毫秒比较，未来记录或已过期的结论必须重新核验。
  if (!Number.isSafeInteger(now) || verifiedAt>now || expiresAt<=now) return
  if (target.engine!==tested.engine || target.scopeId!==tested.scopeId) return
  const keys=Object.keys(profile.shape) as (keyof Profile)[]
  if (keys.every(key=>current.data[key]===tested[key])) return proof.data
}

/** 对实测结论额外核对已生效策略。即使报告误记通过，已知越界配置和扩大权限也不能放行。 */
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

/** 为指定引擎和范围生成逐项原因。由服务端传入当前配置与实测包，返回的证据摘要仅在本地核对使用。 */
export function assess(target:Target,evidence?:unknown,now=Date.now()) {
  const proof=applicable(target,evidence,now)
  const missing:Record<Id,string>={
    E01:target.engine==='Antigravity'?'隔离登录、客户端版本与模型目标未核实':'当前账号、客户端版本与模型目标未核实',
    E02:'尚未验证引擎只会收到本次选中的资料',
    E03:'尚未验证新会话能排除其他范围的摘要和已撤销记忆',
    E04:'尚未在同一配置下验证原生只读、审批和宿主限制'
  }
  const checks=(Object.keys(labels) as Id[]).map((id):Check=>{
    const item=proof?.checks[id]
    let issue=proof?restriction(id,proof.profile,target.requireSystemIsolation):missing[id]
    // 同一报告中混入其他轮次的单项也须拒绝，失败信息不回显账号、路径或测试正文。
    if (!issue && item?.runId!==proof?.runId) issue='验证批次不一致，需按同一配置复核'
    if (!issue && item?.result!=='passed') issue=item?.result==='failed'?'实测未通过':missing[id]
    return {id,label:labels[id],passed:!issue,reason:issue??'当前配置已核实'}
  })
  // 结论仅用于资料问答，不能据此授予命令、写文件、续接、并发或其他操作权限。
  const allowed=checks.every(check=>check.passed)
  // 仅核对批次和期限会漏掉同批内被替换的实测依据。对校验后的固定字段顺序取摘要，连同核验时刻与权限一起绑定。
  const proofKey=allowed&&proof?createHash('sha256').update(JSON.stringify(proof)).digest('hex'):undefined
  return {allowed,checks,proofKey,runId:proof?.runId,expiresAt:proof?.expiresAt}
}
