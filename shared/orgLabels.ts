type Named={id:string;name:string}

/** 同一项目的任职和目录按完整清单判断重名。过滤某位成员的可用项后，仍需与项目列表、文件页和分工核对对应。 */
export function orgLabel(item:Named,all:readonly Named[]) {
  const same=all.filter(row=>row.name===item.name&&row.id!==item.id)
  if(!same.length)return item.name
  // 短号只辅助人工辨认，不写入别名或任务快照。尾号也重复时只扩展到能区分的长度。
  let size=6
  while(size<item.id.length&&same.some(row=>row.id.slice(-size)===item.id.slice(-size)))size+=2
  return item.name+' · '+item.id.slice(-size)
}

/** 任务卡和任期使用 postId 保存原署名。只用原编号做区分，空缺、撤任和历史成员不能按姓名补成现任。 */
export function orgPostLabel(item:{postId:string|null;name:string},posts:readonly Named[]) {
  return item.postId?orgLabel({id:item.postId,name:item.name},posts):item.name
}

/** 编号指向原件，索引指向本次版本。接手和分工核对用同一显示格式，避免把索引前缀误认成重名目录的编号。 */
export function orgSourceLabel(item:Named&{version:string},all:readonly Named[]) {
  return orgLabel(item,all)+' · 索引 '+item.version.slice(0,8)
}
