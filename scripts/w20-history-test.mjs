import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {build} from 'esbuild'
import {localGitTool} from './file-tools.mjs'

/** 在独立子进程加载实窗前后核对和真实业务服务。入口只模拟 app 环境与 getPath，不启动窗口或获取任何原生资格。 */
const entry=`
import {join} from 'node:path'
import {audit} from './tests/w20History.ts'
import {beforeHistory} from './scripts/w20-history.mjs'
import {orgSample} from './scripts/org-sample.mjs'
import {prepareFileSample} from './scripts/file-sample.mjs'

/** 隔离根由子进程自行创建，不接受用户传入数据库。Git 只为本次新夹具建立无远端的两个仓库。 */
async function check(){
  const sample=orgSample(),{root,profile,env}=sample
  const paths=prepareFileSample({...sample,git:process.env.BANDI_TEST_GIT,approval:true,delivery:true,projectDelivery:true})
  const database=join(profile,'bandi-p3-review.sqlite')
  const app={
    /** 模拟主进程只读调用。仅在同步核对期间切到样本私有临时目录，其他时刻与实窗父控制器一致。 */
    evaluate(run,data){
      const {TEMP,TMP}=process.env
      Object.assign(process.env,env)
      try{return run({app:{isPackaged:true,getPath:()=>profile}},data)}
      finally{Object.assign(process.env,{TEMP,TMP})}
    }
  }
  for(const key of ['HOME','USERPROFILE','PATH','APPDATA','LOCALAPPDATA'])process.env[key]=root
  const ui={...sample,app,paths,git:true,database}
  const report=await audit(ui,()=>beforeHistory(ui))
  process.stdout.write(JSON.stringify(report))
}
check().catch(error=>{
  // 失败只保留本脚本中的行号。即使断言失败也不把原目录或未知历史材料写入记录。
  const line=/history[.]cjs:(\\d+)/.exec(error?.stack??'')?.[1]??'0'
  process.stdout.write('失败 '+line)
  process.exitCode=1
})
`

/** 仅在 Electron 的 Node 模式运行离线检查，工具位置由仓内解析器获取，禁用用户环境和可继承的客户端入口。 */
async function verify(root){
  const installed=dirname(createRequire(import.meta.url).resolve('electron'))
  const binary=join(installed,'dist',readFileSync(join(installed,'path.txt'),'utf8').trim())
  const git=localGitTool(),outfile=join(root,'history.cjs')
  assert.ok(git)
  await build({stdin:{contents:entry,resolveDir:process.cwd()},outfile,bundle:true,platform:'node',
    target:'node24',external:['electron','node-pty'],logLevel:'silent'})
  const {SystemRoot,WINDIR}=process.env
  const env={SystemRoot,WINDIR,PATH:'',TEMP:root,TMP:root,TMPDIR:root,HOME:root,USERPROFILE:root,
    APPDATA:root,LOCALAPPDATA:root,XDG_CONFIG_HOME:root,ELECTRON_RUN_AS_NODE:'1',BANDI_TEST_GIT:git}
  const result=spawnSync(binary,[outfile],{cwd:root,env,windowsHide:true,encoding:'utf8',
    timeout:60000,stdio:['ignore','pipe','pipe']})
  // 仅固定统计可到达外层，失败和意外输出不携带文件、任职或用户路径。
  if(result.status!==0)throw Error(/^失败 \d+$/.test(result.stdout)?result.stdout:'未核实')
  const report=JSON.parse(result.stdout)
  assert.deepEqual(report,{来源:'本地应用层与窗口替身',阳性:11,手选目录:2,外部历史访问:0,错归属阻断:4,
    同库原记录:'待核实',重领:false,外部请求:0,原生能力:null})
  process.stdout.write(JSON.stringify(report)+'\n')
}

const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-w20-history-'))
const initial=lstatSync(root,{bigint:true})
try{await verify(root)}catch(error){
  console.error(/^失败 \d+$/.test(error?.message)?error.message:'本轮离线历史未核实')
  process.exitCode=1
}finally{
  // 只回收本次独占的试验树。名称相同的链接、同名新目录或位于其他卷的对象均不可删除。
  const end=lstatSync(root,{bigint:true})
  if(root!==realpathSync.native(root)||initial.dev!==end.dev||initial.ino!==end.ino)throw Error('临时根已变化')
  rmSync(root,{recursive:true})
}
