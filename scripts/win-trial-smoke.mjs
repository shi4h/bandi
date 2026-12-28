import assert from 'node:assert/strict'
import {constants,copyFileSync,lstatSync,mkdirSync,realpathSync,rmdirSync,writeFileSync} from 'node:fs'
import {dirname,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {installerTree} from './win-portable.mjs'
import {complete,manifestOf} from './win-msi-files.mjs'
import {recheck} from './win-msi.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {createSessions} from './win-trial-sessions.mjs'
import {withInstalledTrial} from './win-installed.mjs'
import {checkTrial} from './win-trial-checks.mjs'
import {trialShots} from './window-evidence.mjs'

/** 按单一场景选择固定目录、核对方法和预期启动数。不同实测不能相互借用库、截图或补写原报告。 */
function scenario(flags) {
  // 两种程序调用同一套检查，但证据目录不能混用。安装原件必须额外核对当前用户登记及运行前后的完整清单。
  const installed=flags.includes('--installed')
  // 安装后的未决队列必须重开同一实体库。不给旧目录副本增加能写入实装证据目录的入口。
  if(flags.includes('--queue'))return {
    target:resolve('docs/evidence','p4-win-single-queue'),filename:'未决队列与迟到回报.json',
    expected:{profiles:3,starts:6},run:checkQueue}
  if(flags.includes('--navigation'))return {
    target:resolve('docs/evidence',installed?'p4-win-single-navigation':'p4-win-single-copy-navigation'),filename:'同窗切换与取消退出.json',
    expected:{profiles:3,starts:6},run:checkNavigation}
  // 个人键盘只在一个新库内切换宽度，退出重开时才能检查最后一档的原稿。
  if(flags.includes('--personal'))return {
    target:resolve('docs/evidence',installed?'p4-win-single-input':'p4-win-single-copy-input'),filename:'实窗键盘复核.json',
    expected:{profiles:1,starts:2},run:checkPersonal}
  // 手动终端单独启一次，三档回报各自重开一次。默认场景沿用已归档的双回报测试口径。
  return {target:resolve('docs/evidence',installed?'p4-win-single':'p4-win-single-copy'),filename:'实窗包复核.json',
    expected:{profiles:4,starts:7},run:checkTrial}
}

/** 归档只接受与已验安装包逐件相同的运行文件。目标独占创建，原报告和其他包的截图均不得补用。 */
function publish({shots,runs,report,counts,location,installed}) {
  const {target,filename}=location
  const scope=installed?'当前用户实际安装的单窗测试程序':'实窗测试 MSI 同清单的未安装程序副本'
  const document={时间:new Date().toISOString(),范围:scope+'，固定虚构目录，未调用真实引擎',安装核对:installed,
    安装包摘要:report.校验.msiSha256,清单摘要:report.清单摘要,逐件一致:report.校验.files,
    构建:report.构建,新建配置:counts.profiles,启动次数:counts.starts,截图摘要:shots.verify(runs.截图),实测:runs}
  const text=safeJson(document)
  // 旧流程在归档后才核对目录，且等尺寸替换无法识别。只从刚核过身份和内容的本批临时目录取图。
  if(relative(dirname(target),realpathSync.native(dirname(target))))throw Error('实窗证据父目录被替换')
  mkdirSync(target)
  for(const name of runs.截图)
    copyFileSync(join(shots.output,name),join(target,name),constants.COPYFILE_EXCL)
  // 目标中的同名图必须与首次校验的原件逐字节一致，确认全部复制成功后才生成报告。
  shots.verify(runs.截图,target)
  writeFileSync(join(target,filename),text,{flag:'wx'})
}

/** work 只接收新样本工厂。dry 仅用于试跑，其余场景先静态复核 MSI，再对照运行清单，返回实测、次数及对应回执。 */
export async function withTrial(work,{dry=false}={}) {
  const original=dry?null:recheck(true)
  const pack=installerTree(true)
  try {
    const bin=dirname(pack.executablePath),before=complete(manifestOf(bin,true),true)
    // 不比较压缩时间和随机产品号。逐件比对相对名称、文件大小、摘要和构建条件。
    if(original&&(!isDeepStrictEqual(before,original.manifest)||!isDeepStrictEqual(pack.versions,original.report.构建)))
      throw Error('实窗程序与已验测试包不同')
    const {counts,fresh}=createSessions(pack)
    const runs=await work(fresh)
    // 运行后不能产生额外程序文件。只有专用夹具持有原库与本轮重开许可。
    if(!isDeepStrictEqual(before.files,manifestOf(bin,true)))throw Error('实窗运行文件已改变')
    return {runs,counts,report:original?.report,files:before.files.length}
  } finally {
    pack.release()
    rmdirSync(pack.profile)
    rmdirSync(pack.root)
  }
}

/** 使用同款个人输入驱动，按三档键盘、焦点、抽屉与原稿核对。只允许归档已确认算法产生的四张图。 */
async function checkPersonal({fresh,output}) {
  const {personal}=await import('./win-input.mjs')
  const account=await personal(fresh(),output)
  const pictures=[]
  for(const [i,width] of [1440,1280,1024].entries()){
    const row=account.三档[i],names=['实窗包-中文草稿-'+width+'.png']
    if(width===1024)names.unshift('实窗包-详情抽屉-1024.png')
    // 三栏与窄屏抽屉各按原宽度检查，不能用一次缩放前的画面代替。
    assert.equal(row.宽度,width)
    assert.deepEqual(row.截图,names)
    for(const file of names)checkImage(join(output,file),width)
    pictures.push(...names)
  }
  return {个人输入:account,截图:pictures}
}

/** 三档各建一个新项目库，逐档核对同窗切换和同一终端。只保留本次驱动明确给出的遮罩图。 */
async function checkNavigation({fresh,output}) {
  const {navigation}=await import('./win-trial-navigation.mjs')
  const rows=[]
  for(const width of [1440,1280,1024]){
    const row=await navigation(fresh(),width,output)
    assert.deepEqual(row.截图,['无工具-回到原项目-'+width+'.png'])
    rows.push(row)
  }
  return {同窗:rows,截图:rows.flatMap(row=>row.截图)}
}

/** 队列专项只接受本次实装的样本工厂。复用恢复演练操作，分开记录首次退出与重开后迟到回报。 */
async function checkQueue(context) {
  const {checkInstalledQueue}=await import('./win-installed-queue.mjs')
  return checkInstalledQueue(context)
}

/** 使用选定的运行入口 launch 对照本场景，没有安装回执时禁止写到实装归档。日常复跑不覆盖原证据。 */
async function exercise({archive,launch,location}) {
  const {target,expected,run}=location
  if(archive&&(relative(dirname(target),realpathSync.native(dirname(target)))||lstatSync(target,{throwIfNoEntry:false})))
    throw Error('归档目标不为空或不在原位置')
  const shots=trialShots(),{output}=shots
  const {runs,counts,report,files,installed}=await launch(fresh=>run({fresh,output}))
  assert.equal(!!installed,launch===withInstalledTrial)
  // 一档多开或未重开都不能算作该场景通过，即使恰好获得了同样张数的截图。
  assert.deepEqual(counts,expected)
  // 同一脚本的日常自测与正式归档共用完整核验。检测到额外文件时既不归档，也不误报成功。
  if(archive)publish({shots,runs,report,counts,location,installed})
  else shots.verify(runs.截图)
  shots.release(runs.截图)
  console.log('核对',files,'件运行文件，',counts.profiles,'个隔离库、',counts.starts,'次启动、',runs.截图.length,'张截图全部通过。')
}

/** 用 launch 指定的原件或副本只开一扇主窗。显式传入 reopen 才在用户正常退出后重开一次。 */
async function preview(reopen,launch) {
  const {inWindow}=await import('./win-window.mjs')
  await launch(async fresh=>{
    const session=fresh()
    for(let i=0;i<(reopen?2:1);i++) {
      await inWindow(session,async({app})=>{
        // 控制器不代按确认或附加命令。操作者可以一直保留窗口，也可取消真实的退出询问。
        console.log('仅供虚构资料演练。目录选择限本次样本。手动终端按本机用户权限运行。')
        if(reopen&&!i)console.log('退出整个应用后，本次演练会重开一次。')
        await app.waitForEvent('close',{timeout:0})
      },{manual:true})
    }
  })
}

/** 手工体验和自动化证据严格分开。错误仅保留固定类别和代码位置，屏蔽临时路径与引擎原文。 */
async function main(flags) {
  const scenes=['--personal','--navigation','--queue']
  const allowed=['--report','--dry',...scenes,'--preview','--reopen','--installed']
  const installed=flags.includes('--installed')
  const manual=flags.includes('--preview'),archive=flags.includes('--report'),dry=flags.includes('--dry')
  // 一个进程只跑一组场景，避免操作者误以为两个选项都已生效。
  if(scenes.filter(flag=>flags.includes(flag)).length>1)throw Error('请分别运行各项实窗检查')
  if(flags.includes('--queue')&&!installed)throw Error('队列恢复须使用已安装的实窗原件')
  if(flags.length!==new Set(flags).size||flags.some(f=>!allowed.includes(f))||dry&&(archive||installed)||
    (manual?flags.some(f=>!['--preview','--reopen','--installed'].includes(f)):flags.includes('--reopen')))
    throw Error('不支持的实窗检查选项')
  // 实装模式没有重建及试跑路径。查不到登记时不得悄悄启动目录包。
  const launch=installed?withInstalledTrial:work=>withTrial(work,{dry})
  if(manual)return preview(flags.includes('--reopen'),launch)
  await exercise({archive,launch,location:scenario(flags)})
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try {await main(process.argv.slice(2))} catch(error) {
    const places=[...error.stack?.matchAll(/(?:win|file|queue|home)-[\w-]+\.mjs:\d+:\d+/g)??[]].map(match=>match[0])
    // 受控错误里含中文逗号时曾只剩错误类型，操作者无法区分缺少原包与清单冲突。仍不输出带路径的原始异常。
    const category=/^[\p{Script=Han}、，。 ]{1,80}$/u.test(error.message)?error.message:error.name
    console.error('实窗核验失败',category,places.slice(0,4))
    process.exitCode=1
  }
}
