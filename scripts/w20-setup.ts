import type {ProviderInstances} from '../desktop/providers/registry'
import type {Records} from '../desktop/records'
import {enablePersonalSelection} from '../desktop/memoryInput'
import {exitPipe} from '../tests/w20ExitPipe'
import {memoryTrial} from '../tests/w20ContextMemory'
import {LiveDocument} from '../desktop/providers/liveDocument'
import {LiveCodex} from '../desktop/providers/liveCodex'
import {contextPipe,markContextAccepted,seedHistory} from '../tests/w20ContextSeed'

import {w20Pair} from '../tests/w20DeliveryPair'

declare const __PROJECT_CHANNEL__:string
/** 注入文件之间不能再次注入，否则双路角色只会启动空服务。由宿主直连此入口，W19 不打包新种子。 */
export function __W20_PAIR__(session:Parameters<typeof w20Pair>[0]) {
  if(__WIN_ROLE__!=='qpair')throw Error('SCOPE_DENIED')
  session.tracking?.close()
  return w20Pair(session,__PROJECT_CHANNEL__)
}

declare const __WIN_ROLE__:string

/** 本次服务按已验用途创建个人只读端口。只有三个历史复验档位可以写入虚构对照，重开不注入、不沿用资格。 */
export function __W20_SETUP__({records,providers,created}:{records:Records,providers:ProviderInstances,created:boolean}) {
  const mode=__WIN_ROLE__
  if(/^h(?:10|100|1000)$/.test(mode)){
    if(!created)throw Error('HISTORY_USED')
    const count=Number(mode.slice(1))
    // 历史与提问分开，核对最后出站的字段。传输仍由实际选中的第三方与原生审批控制。
    seedHistory({records,count})
    return {codex:new LiveCodex(records,providers,contextPipe(count,records)),accepted:()=>markContextAccepted(records)}
  }
  // 单次在途停止只对本批虚构题开放，重开回查时没有原生线程或第二次发送机会。
  if(mode==='asklost')return created?{codex:new LiveCodex(records,providers,exitPipe(records))}:{}
  // 个人偏好只对明确选择的本题生效。真实工作区重开不重置历史，取证角色必须从新库开始。
  // 无 Git 只关闭双仓通道。个人选材、已确认记忆与独立的文档核验必须和普通工作区完全一致。
  const desk=mode==='desk'||mode==='desktext'
  if(mode==='memory'||desk)enablePersonalSelection(records)
  if(mode==='memory'){
    // 重开只核实对话与撤销结果，不能再次注入研究用的计量接收者或沿用旧四证。
    if(!created)return {}
    return {codex:new LiveCodex(records,providers,memoryTrial(records))}
  }
  // 两个独立注册表分别核实普通问答和文档生成。只在本次新工作区启用，其他角色不可借问答资格发任务。
  if(desk||mode==='paper'){
    const document=new LiveDocument(records)
    return {codex:new LiveCodex(records,providers),document,harness:{document,quick:document.quick}}
  }
  // 无客户端基础组曾因少注册状态而把首次未验证误报为验证失败。保留原入口但拒绝创建管道，点击也绝不转发。
  if(mode==='base')return {codex:new LiveCodex(records,providers,()=>{throw Error('CAPABILITY_UNVERIFIED')})}
  // 离线队列没有任何问答实例，即使页面脚本误触也不能凭本机已登录而外发。
  if(mode!=='bench')return {}
  return {codex:new LiveCodex(records,providers)}
}
