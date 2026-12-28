import {freshTrial} from './win-trial-scope.mjs'

/** 共用本批成功次数 counts。重开先调用实装复核，再由原样本 issue 签发许可；任何失败均不计次。 */
export function countedGrant(issue,counts,recheck) {
  // 人工试用可能持续很久，只在全部退出后核对会让已变化的程序先行重开。首启前由宿主完成整批检查。
  if(counts.starts>0&&recheck)recheck()
  const grant=issue()
  counts.starts++
  return grant
}

/** 将程序 pack 与各场景的新配置组合。实装提供同步复查函数 recheck，另换样本也不能跳过同批原件复核。 */
export function createSessions(pack,recheck) {
  const counts={profiles:0,starts:0}
  /** 各场景独立开库，同一场景重开时仍使用自己原来的授权闭包。 */
  function fresh(){
    const session=freshTrial()
    counts.profiles++
    return {...session,trial:true,appDir:pack.appDir,executablePath:pack.executablePath,versions:pack.versions,
      /** 成功签发后才记一次启动，重开放行失败不能计入已复验次数。 */
      authorize(){
        return countedGrant(session.authorize,counts,recheck)
      }}
  }
  return {counts,fresh}
}
