import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import {basename,join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {promisify} from 'node:util'
import {compileFunction} from 'node:vm'
import {testArea} from './win-test-area.mjs'
import {observeHistory} from './w20-history.mjs'
import {historyBanner} from './w20-history-probe.mjs'

/** 子进程只运行门禁文本，不载入任何候选或主程序。真实文件调用只使用本轮父进程刚建立的合成目录。 */
async function child({role,channel,trigger}) {
  const root=process.cwd(),profile=join(root,'profile'),sample=join(root,'商城研发')
  assert.ok(/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&root===process.env.HOME&&root===process.env.TEMP)
  assert.ok(fs.realpathSync.native(root)===root)
  const dir=join(profile,'t13-'+role),history=join(root,'外部历史','Mira')
  const file=join(history,'本轮虚构线程.jsonl')
  const trial=trigger==='other'?'desk':'roots'
  const env={...process.env,BANDI_PROJECT_CHANNEL:trial+':'+channel,BANDI_CODEX_RUNTIME:'{}',BANDI_CODEX_MEASURE:'1'}
  const runtime={env,type:role==='main'?'browser':'utility',versions:{electron:'测试'}}
  // 只模拟入口已核实的进程类型和票据绑定，使用与前置脚本相同的全局名称，不改机器环境。
  const run=compileFunction(historyBanner(role),['process','require','rootPath','appProfile','sampleRoot','trialRole','linkName'])
  const original=fs.opendirSync
  run(runtime,createRequire(import.meta.url),root,profile,sample,trial,channel)
  if(trial!=='roots'){
    assert.ok(fs.opendirSync===original&&!fs.existsSync(dir))
    return
  }
  const until=performance.now()+2000
  while(!fs.existsSync(join(dir,'ready'))&&performance.now()<until)await delay(20)
  assert.ok(fs.existsSync(join(dir,'ready'))&&fs.opendirSync!==original)
  // 服务的业务正控独立于内建七个正控。缺少其中一个时也不得出具零次记录。
  if(role==='service'){
    fs.opendirSync(sample).closeSync()
    if(trigger!=='missing')fs.closeSync(fs.openSync(join(sample,'前端','虚构.txt'),'r'))
  }
  if(trigger==='read')await fs.promises.readFile(pathToFileURL(file))
  if(trigger==='list')await promisify(fs.readdir)(Buffer.from(history))
  if(trigger==='info')fs.lstatSync(file)
  if(trigger==='parent')fs.opendirSync(root).closeSync()
  // 防止观测中途失效后凭先前正控领收据。
  if(trigger==='detached')fs.opendirSync=original
}

/** 只在指定子进程中加载观察器，随机通道用本地管道传入。没有日志转发，也不把通道放入命令行。 */
async function launch({root,channel},role,trigger) {
  const {SystemRoot,WINDIR}=process.env
  const env={SystemRoot,WINDIR,HOME:root,USERPROFILE:root,LOCALAPPDATA:root,APPDATA:root,TMP:root,TEMP:root,PATH:root}
  const worker=fork(new URL(import.meta.url),['--fixture'],{cwd:root,env,execArgv:[],stdio:['ignore','ignore','ignore','ipc']})
  const signal=AbortSignal.timeout(6000)
  const ended=once(worker,'exit')
  // 只收子进程验证成功的固定真假值，不返回实际文件名、生成的票据或异常文本。
  try{
    const ready=once(worker,'message',{signal})
    worker.send({role,channel,trigger})
    assert.equal((await ready)[0],true)
    return async()=>{worker.disconnect();await ended}
  }catch(error){
    worker.kill()
    await ended
    throw error
  }
}

/** 每个测试独占新根，所有正反例的文件名、内容和位置都是虚构的；不枚举用户机器上的任何目录。 */
function area(t){
  const {root}=testArea(t,'org'),profile=join(root,'profile'),sample=join(root,'商城研发')
  const front=join(sample,'前端')
  fs.mkdirSync(profile)
  fs.mkdirSync(front,{recursive:true})
  fs.writeFileSync(join(front,'虚构.txt'),'本轮测试',{flag:'wx'})
  for(const name of ['Mira','Orca','CLI']){
    const dir=join(root,'外部历史',name)
    fs.mkdirSync(dir,{recursive:true})
    for(const file of ['旧记录.txt','本轮虚构线程.jsonl'])fs.writeFileSync(join(dir,file),'虚构历史',{flag:'wx'})
  }
  return {root,profile,channel:randomBytes(24).toString('hex')+'.'+randomBytes(24).toString('hex')}
}

/** 先停止自己创建的两个模拟进程，才允许外层按身份清理本次空根。 */
async function pair(t,triggers,verify){
  const ui=area(t),stop=[]
  try{
    for(const role of ['main','service'])stop.push(await launch(ui,role,triggers[role]))
    await verify(ui)
  }finally{await Promise.all(stop.map(close=>close()))}
}

/** 从两份独立签收对照开始，伪造、错误归属、目标历史访问和观测失效均应中止，不能输出零次报告。 */
function suite(){
  test('两进程正控、主动收尾和单次签收',t=>pair(t,{},async ui=>{
    const finish=await observeHistory(ui,ui.channel)
    assert.deepEqual(await finish(),{主进程阳性:7,服务阳性:7,已选目录枚举阳性:true,已选文件打开阳性:true,
      外部读取尝试:0,外部枚举尝试:0,外部其他访问:0,两进程签收:true})
    await assert.rejects(finish)
  }))
  test('非目录角色不产生观察文件也不替换文件接口',t=>pair(t,{service:'other',main:'other'},async ui=>{
    await assert.rejects(observeHistory(ui,ui.channel))
  }))
  test('跨批、互换角色、预置完成凭据均拒绝',t=>pair(t,{},async ui=>{
    await assert.rejects(observeHistory(ui,area(t).channel))
    const main=join(ui.profile,'t13-main'),service=join(ui.profile,'t13-service')
    const proof=fs.readFileSync(join(main,'ready'))
    fs.writeFileSync(join(main,'done'),proof,{flag:'wx'})
    await assert.rejects(observeHistory(ui,ui.channel))
    // 恢复正常目录后，仅将主进程的凭据当作独立服务的签名，不能互相替代。
    fs.unlinkSync(join(main,'done'))
    fs.writeFileSync(join(service,'ready'),proof)
    await assert.rejects(observeHistory(ui,ui.channel))
  }))
  test('读取、枚举、仅查元数据、残缺观察链都不得签收',{concurrency:3},async t=>{
    const scenarios=[['service','read','异步读取'],['main','list','回调枚举'],['service','info','同步取属性'],
      ['main','parent','枚举上层'],['service','missing','业务未打开文件'],['main','detached','观察中途失效']]
    await Promise.all(scenarios.map(([role,trigger,title])=>t.test(title,sub=>pair(sub,{[role]:trigger},async ui=>{
      const finish=await observeHistory(ui,ui.channel)
      await assert.rejects(finish,/历史观察回执未到/)
    }))))
  })
}

// 仅由当前测试创建的管道分派模拟进程，不读取个人配置或向其他进程发送命令。
if(process.argv[2]==='--fixture'&&process.send){
  process.on('message',input=>{void child(input).then(()=>process.send(true),()=>process.send(false))})
}else suite()
