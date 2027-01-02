export type PlanCriterion={id:string;text:string}
type Plan={version:number;body?:{acceptance:string};criteria?:PlanCriterion[]}

/** 编号限定在本任务的方案版本内。旧版只有验收原文，沿用一项，避免重新切分历史约定。 */
export function planCriteria(plan:Plan|undefined):PlanCriterion[] {
  if(!plan?.body?.acceptance)return []
  return plan.criteria??[{id:'v'+plan.version+'-1',text:plan.body.acceptance}]
}

/** 仅在拟定新版时按明确的分隔符拆项。保留重复项，编号由宿主按原顺序生成。 */
export function proposalCriteria(version:number,acceptance:string):PlanCriterion[] {
  const lines=acceptance.split(/[\r\n；;]+/).map(line=>line.trim()).filter(Boolean)
  if(!lines.length)throw Error('方案缺少验收条件，请重新分析。')
  return lines.map((text,index)=>({id:'v'+version+'-'+(index+1),text}))
}

/** 受托交付的测试和独审分别按本版编号答全。 */
export function missingCriteria(plan:Plan,text:string) {
  const rows=text.split(/\r?\n/).flatMap(line=>{
    const match=/^\s*(v\d+-\d+)\s+(.+)$/.exec(line)
    return match?[{id:match[1],body:match[2]}]:[]
  })
  const criteria=planCriteria(plan)
  if(rows.some(row=>!criteria.some(item=>item.id===row.id)))return criteria.map(item=>item.id)
  return criteria.filter(({id})=>{
    const matches=rows.filter(row=>row.id===id)
    if(matches.length!==1)return true
    const evidence=matches[0].body.trim()
    return !/\p{L}/u.test(evidence)||/\[(?:已隐藏|BLOCKED|FAIL|UNKNOWN)\]|断言失败|联测失败|测试失败|检查失败/i.test(evidence)||
      /^(?:通过|成功|合格|口头通过|pass|ok|失败)[。！!.]*$/i.test(evidence)||
      /未(?:测|验证|核实|运行|执行测试|通过)|待(?:测|验证|核实)|缺少证据|证据不足|没有测试|^not (?:run|tested|verified)/i.test(evidence)
  }).map(row=>row.id)
}
