import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync,realpathSync} from 'node:fs'
import {join,relative,resolve} from 'node:path'

const standalone=['index.html','package.json','pnpm-lock.yaml','tsconfig.json','vite.config.mts']
const fixtures=['authFixture','reviewFixture','projectSelection','projectLoginFixture','projectReviewWire','projectInject','winParallel']
const drivers=['win-accept-inputs.mjs','win-accept-build.mjs','win-accept-seed.ts','workbench-setup.ts','auth-proof.mjs',
  'win-msi.mjs','win-msi-files.mjs','win-msi-verify.ps1','win-msi-build.ps1','win-portable.mjs','terminal-runtime.mjs',
  'win-trial-build.mjs','win-trial-entry.mjs','win-trial-scope.mjs','file-tools.mjs','file-sample.mjs','org-sample.mjs','win-report.mjs']

/** 只收仓内规定类型的源码、样式和许可。沿目录逐层核实，任何新增链接或未知文件均须先查清来源。 */
function collect(folder,list) {
  const path=resolve(folder)
  if(!lstatSync(path).isDirectory()||relative(path,realpathSync.native(path)))throw Error('构建源码目录变化')
  for(const row of readdirSync(path,{withFileTypes:true})){
    const name=folder+'/'+row.name
    if(row.isDirectory())collect(name,list)
    else if(row.isFile()&&/^(?:[\w.-]+\.(?:tsx?|css|svg)|LICENSE)$/.test(row.name))list.push(name)
    else throw Error('构建代码有非预期输入')
  }
}

/** 记录本批实际读入的工作区字节。输入含同目录全部源码，依赖和运行时另由安装清单核对，不把 Git 版本当作内容证明。 */
export function acceptanceInputs(trial='accept') {
  // 本机工作台不注入试题、演练回报和历史队列。记录它实际加载的启动、终端和安装构建来源。
  const native=['win-native-build.mjs','win-native-entry.mjs','win-native-profile.mjs','live-build.mjs','live-runtime.mjs',
    'win-accept-inputs.mjs','win-msi.mjs','win-msi-files.mjs','win-msi-verify.ps1','win-msi-build.ps1','win-portable.mjs',
    'terminal-runtime.mjs','file-tools.mjs','win-report.mjs','win-trial-build.mjs']
  const names=trial==='native'||trial==='workspace'?[...standalone,...native.map(name=>'scripts/'+name)]:
    [...standalone,...fixtures.map(name=>'tests/'+name+'.ts'),...drivers.map(name=>'scripts/'+name)]
  // 两个产品有共同的入口，只有候选额外注入出站观测，不能用 W19 的清单替代。
  if(trial==='w20')names.push('scripts/w20-setup.ts','tests/w20ContextSeed.ts','tests/w20ContextMemory.ts','tests/w20ExitPipe.ts','tests/w20DeliveryPair.ts','tests/w20DeliveryChoice.ts','scripts/w20-roles.mjs',
    'scripts/w20-brief-probe.mjs','scripts/w20-delivery-witness.mjs','scripts/w20-dialogs.mjs',
    'scripts/w20-roots-native.mjs','scripts/w20-history-probe.mjs','scripts/samples.mjs')
  else if(trial==='workspace')names.push('scripts/win-accept-state.mjs','scripts/win-installed-files.mjs',
    'scripts/win-installed-state.ps1','scripts/open-workspace.mjs','scripts/start.mjs','scripts/live-codex.mjs','启动班底.cmd')
  else if(trial!=='accept'&&trial!=='native')throw Error('构建输入用途不明')
  for(const folder of ['desktop','shared','src'])collect(folder,names)
  const rows={}
  for(const name of names.sort()){
    const path=join(process.cwd(),name),info=lstatSync(path)
    // 构建前后分开读取。同一时段另一会话提交或更新文件时，不能把不同批次的结果归成同一版。
    if(!info.isFile()||info.nlink!==1||relative(path,realpathSync.native(path))||Object.hasOwn(rows,name))
      throw Error('无法核准当批构建输入')
    rows[name]=createHash('sha256').update(readFileSync(path)).digest('hex')
  }
  return rows
}
