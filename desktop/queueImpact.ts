import type {DatabaseSync} from 'node:sqlite'
import {fingerprint,type Item} from './queueRecords'

type Summary={count:number,first:string,stamp:string}
export type Preview={title:string,position:number,impact:string[],withdrawImpact?:string[],stamp:string}

/** 预览与实际暂停共用依赖闭包。每次列表按实际工作号只计算一次，不以同名步骤或会话推断依赖。 */
export function descendants(db:DatabaseSync,item:Item) {
  if (!item.step) return new Set<string>()
  // 多条路径可能汇合到同一个下游。递归去重，确保预览和暂停都只处理一次。
  const children=db.prepare(`WITH RECURSIVE later(id) AS (
    SELECT child FROM org_work_edges WHERE scope=? AND parent=?
    UNION SELECT e.child FROM later l JOIN org_work_edges e ON e.parent=l.id AND e.scope=?)
    SELECT id FROM later`).all(item.scope,item.step,item.scope)
  return new Set(children.map(row=>String(row.id)))
}

/** 同会话按受理顺序倒排累积后续影响。摘要保留每个编号和修订的影响，确认时重新计算。 */
function suffix(rows:Item[]) {
  const result=new Map<string,Summary>()
  let tail={count:0,first:'',stamp:''}
  for (let i=rows.length-1;i>=0;i--) {
    const row=rows[i]
    // 先记下本条之后的影响，再将本条计入更早项。已撤回或已暂停的消息不需要再次暂停。
    result.set(row.id,tail)
    if (row.state!=='queued'||row.workState==='withdrawn') continue
    // 列表逐条展开全部后续会令长会话的传输量按平方增长。只返回数量和对应步骤，不传队列正文。
    const first=row.source.title+(i?' · 第 '+(i+1)+' 条':'')
    tail={first,count:tail.count+1,stamp:fingerprint([row.id,row.revision,tail.stamp])}
  }
  return {tail,result}
}

/** 一个依赖工作可以有多条顺序消息。仍逐个列出涉及的步骤，同一步骤合并为一条计数。 */
function label(summary:Summary) {
  return summary.count===1?summary.first:summary.first+' 起，共 '+summary.count+' 条'
}

/** 每个任务只解析一次可见队列。保留已撤回项的展示序号，等待位置仅统计排在它之前的未决回合。 */
export function impacts(db:DatabaseSync,entries:Item[]) {
  const lanes=new Map<string,Item[]>(),previews=new Map<string,Preview>()
  for (const item of entries) {
    const list=lanes.get(item.lane)??[]
    list.push(item)
    lanes.set(item.lane,list)
  }
  // 索引仅在本次读取有效。不同版本沿用的会话仍按稳定工作号解析，其他项目的数据不进入比较。
  const groups=[...lanes.values()].map(rows=>({rows,...suffix(rows)}))
  const steps=new Map(groups.map(group=>[group.rows[0].step,group.tail]))
  for (const {rows,result} of groups) {
    // 只有一个会话时，同会话后续已由 suffix 计算，无需为每张独立卡重复建立递归查询。
    const related=groups.length===1?[]:Array.from(descendants(db,rows[0])).flatMap(id=>{
      const summary=steps.get(id)
      return summary?.count?[summary]:[]
    })
    // 原会话内的所有消息共享同一组下游，任一下游修订变化都应使旧确认失效。
    const labels=related.map(label),stamp=fingerprint(related.map(item=>item.stamp))
    let count=0
    rows.forEach((item,index)=>{
      const later=result.get(item.id)!
      const impact=later.count?[label(later),...labels]:labels
      const title=item.source.title+(index?' · 第 '+(index+1)+' 条':'')
      // 已启动步骤的追加消息只撤回本条，不撤销整步。普通问题不关联任务依赖。
      const withdrawn=item.workState==='withdrawn'||item.state==='withdrawn'
      const finished=withdrawn||['done','failed','stopped'].includes(item.state)
      const position=finished?0:count+1
      // 任务失败仍挡住下一条，普通问题则允许另提新问题。位置应与实际领取前的顺序核对一致。
      if (!finished||item.taskId&&['failed','stopped'].includes(item.state)) count++
      previews.set(item.id,{title,position,impact,stamp:fingerprint([later.stamp,stamp]),
        withdrawImpact:index>0&&item.taskId?[]:undefined})
    })
  }
  return previews
}
