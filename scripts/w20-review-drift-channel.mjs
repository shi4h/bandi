import {isDeepStrictEqual as same} from 'node:util'
import {observer} from './w20-ownership.mjs'

/** 复用归属脚本核清两原生实例与业务正文首帧。只有同一真实肯定候选才能触发一次改动，原对象仍交原管道。 */
export function driftChannel(control,inspect){
  let active,finished=false,frames=0,bytes=0
  const pass=observer(control,async(stage,packet)=>{
    await inspect(stage,packet)
    if(stage==='active')active=packet
  })
  return {
    write:pass.write,
    /** 不生成许可或代答核权。只在原适配器已经正常结束、业务服务第一次收件之前做一次指定变更。 */
    async read(){
      if(finished)throw Error('DRIFT_ALREADY_SENT')
      const row=await pass.read()
      if(row.progress){frames=row.progress.seq;bytes=row.progress.bytes}
      if(!Object.hasOwn(row,'opinion'))return row
      // 未认证或明确否定仍交回原服务处置。反例不能因此修改文件，更不能冒认中转失联或未知。
      if(!active||row.opinion?.status!=='candidate'||row.opinion.columns!==true||row.opinion.empty!==true)return row
      const {review,links}=active
      const expected={opinion:{attemptId:review.attemptId,status:'candidate',columns:true,empty:true,links:{...links}}}
      if(!same(row,expected))throw Error('DRIFT_OPINION')
      finished=true
      await inspect('candidate',active)
      // 观察端无权改写模型答复，哪怕观察时链接被替换也不允许把它交给业务服务。
      if(!same(row,expected))throw Error('DRIFT_CANDIDATE_CHANGED')
      return row
    },
    /** 只有真实管道返回未知，且本次实际开发进度仍完全一致，才可进入原库失效检查。 */
    terminal(result){
      if(!finished||!frames||!bytes||!same(result,{frames,bytes,settled:'done',review:'unknown'}))
        throw Error('DRIFT_TERMINAL')
      return active
    }
  }
}
