// 每个角色对应互斥的当批能力。安装候选可以共用业务字节，不能共用另一组的数据库、运行时或执行资格。
export const candidateRoles=Object.freeze(['roots','h10','h100','h1000','memory','org','paper','qread','desk','desktext','brief','lead','plan','qsim','qpair','login','asklost',
  'cut0','cut1','cut2','cut3'])

/** 按角色 mode 选择是否需要本地 Git。断点和双仓使用实际虚构检出，个人历史及无目录工作不接受工具路径。 */
export function needsGit(mode) {
  return ['roots','bench','desk','login','cut0','cut1','cut2','cut3'].includes(mode)
}

/** 两种本人工作区都只绑定原库和本次选材目录。只有 desk 允许另行申请带 Git 的双仓交接。 */
export function deskRole(mode) {
  return mode==='desk'||mode==='desktext'
}

/** 只接受本机占位运行时，字段齐全且与独立断点用途匹配才能启动。不会读取给出的目录或执行任何命令。 */
export function offlineRuntime(runtime) {
  try {
    const input=JSON.parse(runtime)
    const keys=['home','python','cli','node','repo','binary']
    return Object.keys(input).length===7&&keys.every(key=>input[key]==='offline')&&
      typeof input.scratch==='string'&&/^[a-z]:\\[^:*?"<>|]+\\bandi-questions-[a-z0-9_]{8}$/i.test(input.scratch)
  }catch{return false}
}

/** 用于本批启动前的分权核验。历史、任职与手动工作区显式获得原生只读运行时，其他角色不持有真实配置。 */
export function runtimeMatches(mode,runtime) {
  // 缺少客户端时仍允许打开本人独立工作区，空运行时由问答服务拒绝验证，不切换账号或客户端。
  if(mode==='bench'||deskRole(mode))return true
  if(mode.startsWith('cut'))return offlineRuntime(runtime)
  if(['org','paper','qread','asklost','memory','h10','h100','h1000'].includes(mode))return runtime!=='{}'
  return runtime==='{}'
}
