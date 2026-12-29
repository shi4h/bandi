import {spawnSync} from 'node:child_process'
import {lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {build} from 'esbuild'
import {localGitTool} from './file-tools.mjs'

/** 在一次性目录以项目已安装的 Node 运行时执行离线测量。固定工具和空 PATH，拒绝自动下载或继承用户环境。 */
async function run(root) {
  const installed=dirname(createRequire(import.meta.url).resolve('electron'))
  const binary=join(installed,'dist',readFileSync(join(installed,'path.txt'),'utf8').trim())
  const git=localGitTool(),outfile=join(root,'context.cjs')
  if(!git)throw Error('缺少隔离样本所需的本机 Git')
  // 不打包外发宿主，不导入真实工作窗口。子进程仅调用本地内存管道和本批合成库。
  await build({entryPoints:['tests/w20Context.ts'],outfile,bundle:true,platform:'node',target:'node24',
    external:['electron','node-pty'],logLevel:'silent'})
  const {SystemRoot,WINDIR}=process.env
  const env={SystemRoot,WINDIR,PATH:'',TEMP:root,TMP:root,TMPDIR:root,HOME:root,USERPROFILE:root,
    APPDATA:root,LOCALAPPDATA:root,XDG_CONFIG_HOME:root,ELECTRON_RUN_AS_NODE:'1',BANDI_TEST_GIT:git}
  const result=spawnSync(binary,[outfile],{cwd:root,env,windowsHide:true,encoding:'utf8',
    timeout:90000,stdio:['ignore','pipe','pipe']})
  // 只转发预设阶段和数字，禁止把绝对文件位置和原始抛错写入验收日志。
  const stage=result.stdout?.match(/^失败 [\u4e00-\u9fff0-9]{1,20}$/u)
  if(result.status!==0)throw Error(stage?.[0]??'历史与跨域验收执行失败')
  const answer=JSON.parse(result.stdout)
  if(answer.外部调用!==0||answer.历史?.length!==3)throw Error('历史验收回执缺失')
  process.stdout.write(JSON.stringify(answer)+'\n')
}

const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-w20-context-'))
const initial=lstatSync(root,{bigint:true})
try {await run(root)} catch(error) {
  const message=error instanceof Error?error.message:''
  console.error(/^[\u4e00-\u9fff0-9 ]{1,24}$/u.test(message)?message:'本地历史验收失败')
  process.exitCode=1
} finally {
  // 回收只限本轮独占根，若目录身份遭替换则拒绝删除。
  const current=lstatSync(root,{bigint:true})
  if(root!==realpathSync.native(root)||initial.dev!==current.dev||initial.ino!==current.ino)throw Error('临时根已变化')
  rmSync(root,{recursive:true})
}
