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
