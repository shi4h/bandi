import {renderContext,type ContextRole,type TaskContext} from '../shared/context'

export const compactTokens=120_000

/** 比较 tokens（number 当前线程最近占用）与 limit（可选 number 阈值），返回是否需要压缩，非正阈值关闭。 */
export function shouldCompact(tokens:number,limit=compactTokens):boolean {
  return limit>0&&tokens>=limit
}

/** 按 engine（string 引擎名）与 hasSession（boolean 当前槽可续接）选择压缩或新建。 */
export function recoveryFor(engine:string,hasSession:boolean):'compact'|'fresh' {
  return engine==='Codex'&&hasSession?'compact':'fresh'
}

/** 为 role（ContextRole）将 packet（可选 TaskContext）与 instruction（string 本轮要求）合成新会话首条提示 string。 */
export function sessionSeed(packet:TaskContext|undefined,role:ContextRole,instruction:string):string {
  return packet?renderContext(packet,role)+'\n'+instruction:instruction
}
