import {execFileSync} from 'node:child_process'
import {appendFileSync,lstatSync,mkdirSync,readdirSync,realpathSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join,relative} from 'node:path'

const name='字段说明.md'
const baseline='# 字段说明\n导出列：初始字段\n复核：待确认\n'
const staged=baseline.replace('# 字段说明','# 前端甲原文 · 已暂存甲')
const current=staged.replace('复核：待确认','复核：未暂存甲')
const other='# 复核丙原文\n导出列：复核字段\n复核：独立检出\n'

/** 只接受 org-fixture 本轮临时包，逐级核对物理目录与预留空标记，不能把已有检出拿来初始化。 */
function checked({sample,root,git}) {
  if (!isAbsolute(root)||relative(tmpdir(),dirname(root))||!/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))||
    sample!==join(root,'商城研发')) throw Error('需要本轮新建的商城研发临时包')
  const front=join(sample,'前端'),service=join(sample,'服务'),review=join(sample,'复核')
  const marker=join(front,'.git'),mini=join(sample,'小程序')
  for (const dir of [root,sample,front,marker,service,mini]) {
    if (!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir))) throw Error('临时样本目录已变化')
  }
  // 禁止复用已跑过的样本，也不为初始化工作树而移动或清空其他目录。
  if (readdirSync(marker).length||[review,join(front,name),join(service,name),join(root,'外部历史')]
    .some(path=>lstatSync(path,{throwIfNoEntry:false}))) throw Error('仅允许首次生成演练样本')
  const manifest=lstatSync(join(front,'package.json'))
  if (!manifest.isFile()||manifest.nlink!==1) throw Error('演练清单不是独立文件')
  // 工具只接受宿主指定的本机入口，不探测搜索路径；缺少 Git 时仍可演练文件、目录和终端。
  if (git&&(!isAbsolute(git)||process.platform==='win32'&&!/^[a-z]:[\\/][^:]+\.exe$/i.test(git)||
    !lstatSync(git).isFile())) throw Error('演练需要已核实的本机 Git')
  return {front,service,review,mini}
}

/** 用独占空模板和临时身份准备本地仓库。参数只由本脚本固定生成，不引入仓外配置、钩子或网络操作。 */
function localGit({root,git}) {
  const empty=join(root,'空模板')
  mkdirSync(empty)
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:root,USERPROFILE:root,
    XDG_CONFIG_HOME:root,TMP:root,TEMP:root,GIT_CONFIG_GLOBAL:join(root,'空配置'),GIT_CONFIG_NOSYSTEM:'1',
    GIT_ATTR_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'}
  /** 每次执行都限定在本轮目录内，并阻止向父目录寻找其他仓库。失败时不输出含临时路径的命令行。 */
  function run(cwd,args) {
    try {
      execFileSync(git,['-c','user.name=sample','-c','user.email=demo@example.invalid',
        '-c','core.hooksPath='+empty,'-c','core.autocrlf=false',...args],
        {cwd,env:{...env,GIT_CEILING_DIRECTORIES:dirname(cwd)},windowsHide:true,timeout:10000,stdio:'ignore'})
    } catch {throw Error('虚构检出准备失败，请核对本机 Git 和新建临时包。')}
  }
  return {run,empty}
}

/** 在唯一新建的普通文件上继续写样本版本。追加模式只保留已登记的模板原首行，两种方式都拒绝链接目标。 */
function revise(path,body,append=false) {
  const stat=lstatSync(path)
  if (!stat.isFile()||stat.nlink!==1||relative(path,realpathSync.native(path))) throw Error('演练文件已变化')
  if (append) appendFileSync(path,body)
  else writeFileSync(path,body)
}

/** 在本轮独立样本内创建两个 CSV。前端先登记原首行再追加用户备注，服务约定留在另一目录，生成文件不代表取得操作权限。 */
function approvalSample({front,service},run) {
  const filename='导出模板.csv',template=join(front,filename),agreement=join(service,'字段约定.csv')
  writeFileSync(agreement,'姓名,房间,电话\n',{flag:'wx'})
  writeFileSync(template,'姓名,电话,房间\n',{flag:'wx'})
  // 同仓复核树已创建，后登记的模板只出现在前端。未安装 Git 时保留相同原件，不伪造版本。
  if (run) {
    run(front,['add','--',filename])
    run(front,['commit','-m','虚构导出模板基准','--',filename])
  }
  // 原备注必须是审批前就存在的工作区编辑，不能混入基线或由撤销操作重新创建。
  revise(template,'用户备注,保持,原样\n',true)
  return {template,agreement}
}

/** 前端与复核共享同一合成基准。暂存及未暂存分别仅改一行，独立嵌套仓不参与父仓的提交或差异。 */
function repositories(input,paths) {
  const {front,review,nested}=paths
  const {run,empty}=localGit(input)
  const file=join(front,name)
  writeFileSync(file,baseline,{flag:'wx'})
  run(front,['init','-b','main','--template='+empty])
  // 仅提交这三项。绝不使用全量添加，预置的虚构密钥、依赖、其他项目和历史不进入样本仓库。
  run(front,['add','--',name,'package.json','src/导出.ts'])
  run(front,['commit','-m','虚构字段基准'])
  run(front,['worktree','add','-b','review',review,'HEAD'])
  revise(join(review,name),other)
  const approval=input.approval?approvalSample(paths,run):undefined
  // 双仓复核只在新包预置独立服务库和未选用例。用例是虚构用户提供的输入，退回前不交接，不以复核名义代写代码。
  if (input.delivery) {
    run(paths.service,['init','-b','main','--template='+empty])
    run(paths.service,['add','--','字段约定.csv'])
    run(paths.service,['commit','-m','虚构服务端字段约定'])
    // W17 必须先由本人要求补测，再独立提供用例。预置会让首版现场混入本来尚未收到的第二版输入。
    if (!input.projectDelivery) writeFileSync(join(front,'空房间号用例.csv'),'姓名,房间,电话\n小禾,,示例号码\n',{flag:'wx'})
  }
  // 工作树创建后再分层修改，避免乙或丙的标记被混入前端暂存区。
  revise(file,staged)
  run(front,['add','--',name])
  revise(file,current)
  run(nested,['init','-b','nested','--template='+empty])
  return approval
}

/** 只给本轮实窗包补充同名资料和隔离对照，返回可复核的本机样本位置，不启动应用或触碰已有工作树。 */
export function prepareFileSample(input) {
  const {front,service,review,mini}=checked(input)
  const src=join(front,'src'),nested=join(front,'子仓库'),external=join(input.root,'外部历史')
  for (const path of [src,nested,external]) mkdirSync(path)
  writeFileSync(join(src,'导出.ts'),'// 虚构字段导出\nexport const column = "字段名"\n',{flag:'wx'})
  writeFileSync(join(service,name),'# 服务乙原文\n导出列：服务字段\n',{flag:'wx'})
  // 在隔离根旁边单独造三份标记，既能核对误选不返回候选，也能逐份比对试验前后的原件。
  const histories=['Mira','Orca','CLI'].map(name=>{
    const folder=join(external,name)
    mkdirSync(folder)
    const path=join(folder,'旧记录.txt')
    writeFileSync(path,'虚构外部历史 · '+name,{flag:'wx'})
    return path
  })
  const paths={front,service,review,nested,external,histories}
  let approval
  if (input.git) approval=repositories(input,paths)
  else {
    mkdirSync(review)
    writeFileSync(join(front,name),current,{flag:'wx'})
    writeFileSync(join(review,name),other,{flag:'wx'})
    if (input.approval) approval=approvalSample(paths)
  }
  // 这两份新增项没有暂存版本，二进制内容不能作为文本预览。独立仓库的说明只属于其自身。
  writeFileSync(join(front,'补充说明.txt'),'前端甲补充文本\n',{flag:'wx'})
  writeFileSync(join(front,'示例.dat'),Buffer.from([1,0,2,3]),{flag:'wx'})
  writeFileSync(join(nested,'说明.md'),'子仓库独立原文\n',{flag:'wx'})
  symlinkSync(mini,join(front,'外接'),'junction')
  return {...paths,...approval}
}
