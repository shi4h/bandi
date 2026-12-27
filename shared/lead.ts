// 同一成员多次上任必须有不同对话标识。空缺也占用一个版本，但没有可联系的任职。
export type LeadTerm={
  scopeId:string
  termId:string
  postId:string|null
  name:string
  leadRevision:number
  startedAt:string
  endedAt:string|null
  readable:boolean
  draft?:string
  override?:''|'Codex'|'Antigravity'
}

// 姓名用于向用户核对，实际确认依赖项目、任职和版本，不能按名称区分同名成员。
export type LeadReview={
  scopeId:string
  previous:string|null
  previousPostId:string|null
  candidate:string
  postId:string
  permission:number
  leadRevision:number
}
