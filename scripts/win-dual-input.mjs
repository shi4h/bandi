import assert from 'node:assert/strict'
import {constants,copyFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {release,version} from 'node:os'
import {join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {installedRuntime,packLocalQueue} from './win-portable.mjs'
import {verifyReceipts} from './win-compose.mjs'
import {checkImage,safeJson} from './win-report.mjs'

const widths=[1440,1280,1024]
const reportName='双回报输入.json'

/** 固定归档只接收两种已核对的三档整窗和一份报告。先检查所有目标，再排他写入，禁止覆盖此前任何证据。 */
function publish(output,files) {
  const target=resolve('docs/evidence/p4-win-local')
  if(!lstatSync(target).isDirectory()||relative(target,realpathSync.native(target)))throw Error('预检证据目录不匹配')
  if(files.some(name=>lstatSync(join(target,name),{throwIfNoEntry:false})))throw Error('双回报证据已存在，请去掉 --report 仅复测')
  for(const name of files)copyFileSync(join(output,name),join(target,name),constants.COPYFILE_EXCL)
}

/** 三档各用一个空包。仅生成本次专属的回报证据，记录模拟来源、真实通知路径与无法覆盖的候选窗边界。 */
export async function runDualInput(stages,archive=false) {
  assert.equal(stages.length,widths.length)
  assert.equal(new Set(stages.map(stage=>stage.root)).size,widths.length)
  const results=[],files=[reportName]
  const output=join(stages[0].root,'双回报')
  for(const [i,width] of widths.entries()) {
    // 在核对本轮目录前不写入任何结果。先结束当前应用再释放本次程序，不碰虚构样本或用户资料。
    const pack=packLocalQueue(stages[i])
    try {
      if(!i)mkdirSync(output)
      const result=await verifyReceipts(pack,width,output)
      const names=['双回报-预编辑-'+width+'.png','双回报-未发稿-'+width+'.png']
      // 跨档结果不能通过改名复用，摘要涵盖该档内嵌隔离目录的三份程序和页面内容。
      assert.deepEqual(result.截图,names)
      for(const name of names)checkImage(join(output,name),width)
      results.push({...result,程序和页面摘要SHA256:pack.versions.sha256})
      files.push(...names)
    } finally {pack.release()}
  }
  const report={记录时间:new Date().toISOString(),系统:{名称:version(),版本:release(),架构:process.arch},
    范围:'WIN-01 独立 Windows 目录包，W12 模拟执行与回报，真实应用窗口、服务和本地队列',
    条件:['每档独立新库，两个虚构项目各一次模拟执行，无目录授权或真实引擎调用',
      '通过同窗模拟队列提交原条目回执，经原服务和队列通知重读主会话任务卡',
      '同一轮 Chromium 中文预编辑中分两次收到通知。时间含自动化读取和页面刷新，不代表引擎延迟'],
    未验证:['正式安装包','Windows 真人输入法候选窗','真实双引擎回报','实际执行负载及并行性能'],三档:results}
  // 默认复测结果只写隔离临时目录。显式归档也只追加本轮双回报文件，不修改原预检记录。
  writeFileSync(join(output,reportName),safeJson(report),{flag:'wx'})
  if(archive)publish(output,files)
  return {output,results}
}

// 与无队列的普通预览分开运行。开发夹具只负责编译，所有实窗均经真实打包程序启动。
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  installedRuntime()
  const {prepareFixture}=await import('./org-fixture.mjs')
  const stages=[]
  for(const width of widths)stages.push(await prepareFixture({queue:true}))
  await runDualInput(stages,process.argv.includes('--report'))
  console.log('三档内两份模拟回报均在同一次 Chromium 预编辑中到达，原收件人、焦点和未发草稿保持。')
}
