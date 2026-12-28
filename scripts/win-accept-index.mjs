import {createHash} from 'node:crypto'

/** 只按已经验明的回执计算外发量。断线或停止各有一次已见回报的单题传输，用量未知不能填零。 */
function usage(report) {
  const result=report.结果
  if(!report.实际外发模式)return {codex:[],agy:[],unknown:0}
  if(report.场景==='verify'){
    // 个人的四题和一答只取一份，避免在同窗回查的重复字段上再次累计。补测为本机动作。
    return {codex:[result.开发用量,...result.个人验证及实答用量],agy:result.复核用量,unknown:0}
  }
  if(['disconnect','stop'].includes(report.场景))return {codex:[],agy:[],unknown:1}
  return {codex:result.transmission.lanes.map(lane=>lane.tokens),agy:[],unknown:0}
}

/** 从已验证的批次和只读文件快照构成目录。输入树与实装分栏，原件摘要涵盖文件字节，不代替人工核对图片。 */
export function inventory(rows,basis) {
  const index={范围:'仅计正式场景，排查、剔除轮和手动入口另列。未知用量不填零。',合计:{},场景:{},文件SHA256:{}}
  const sum=values=>values.reduce((a,b)=>a+b,0)
  /** 用相对于证据根的固定逻辑名称汇总，路径必须由上级白名单产生，禁止加入临时后缀或目录位置。 */
  function record(name,bytes){
    index.文件SHA256[name]=createHash('sha256').update(bytes).digest('hex')
  }
  for(const [path,data] of basis)record(path,data)
  for(const {slug,report,files} of rows) {
    const {来源,profiles,starts}=report.原件
    const {codex,agy,unknown}=usage(report)
    // 每份报告的剩余文件均经截图结构、色彩和尺寸检查。零档画面相同仍按不同测量批次登记。
    const count={报告:1,截图:files.size-1,新库:profiles,启动:starts,Codex请求:codex.length+unknown,
      Codex已知Token:sum(codex),Codex用量未知次数:unknown,Antigravity请求:agy.length,Antigravity已知Token:sum(agy)}
    const total=index.合计[来源]??={}
    for(const [key,value] of Object.entries(count))total[key]=(total[key]??0)+value
    // 只列用途、输入来源和可复核数字，具体回执从同名子目录单独打开。
    index.场景[slug]={来源,模式:report.场景,...count}
    for(const [name,bytes] of files)record('p4-win-accept/'+slug+'/'+name,bytes)
  }
  return Buffer.from(JSON.stringify(index,null,2)+'\n')
}
