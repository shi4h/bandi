import {cpSync,lstatSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {build} from 'esbuild'
import electron from 'electron'
import {_electron} from 'playwright'

/** 每档创建独立空白包，只有调用方显式指定 queue 才编译模拟入口。两进程校验同一本次临时目录。 */
export async function fixture({queue=false}={}){
  const root=mkdtempSync(join(tmpdir(),'bandi-org-'))
  const profile=join(root,'profile'),folder=join(root,'app'),sample=join(root,'商城研发')
  for(const dir of [profile,folder,sample]) mkdirSync(dir)
  // 只有虚构资料。标记文件用于检查未选和排除项不会出现在档案。
  for(const path of ['前端/.git','前端/node_modules','服务/待识别','小程序']) mkdirSync(join(sample,path),{recursive:true})
  const files=['前端/package.json','服务/go.mod','前端/.env','前端/node_modules/Cargo.toml','小程序/project.config.json']
  for(const path of files) writeFileSync(join(sample,path),'虚构样本')
  // 普通应用不带组织试验资格，测试包也不能选用已有资料库。
  writeFileSync(join(folder,'package.json'),JSON.stringify({name:'bandi-org-test',main:'main.cjs'}))
  cpSync(resolve('dist/ui'),join(folder,'ui'),{recursive:true})
  await build({entryPoints:['desktop/main.ts','desktop/preload.ts','desktop/service.ts','desktop/orgWork.ts','desktop/leadTasks.ts','desktop/planWork.ts'],
    outdir:folder,outExtension:{'.js':'.cjs'},define:{__ORG_PROFILE__:JSON.stringify(profile),__QUEUE_TRIAL__:JSON.stringify(queue)},
    bundle:true,platform:'node',target:'node24',external:['electron','node-pty']})
  // 不继承用户目录、客户端配置及工具搜索路径，无法误触已有客户端。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,TEMP:root,TMP:root,
    USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root}
  /** 只允许重开本函数刚创建的试验包，绝不接受外部传入的配置路径或切换到普通应用。 */
  async function launch() {
    if (![root,folder,profile].every(path=>lstatSync(path).isDirectory())) throw Error('试验目录已变化')
    return _electron.launch({executablePath:electron,args:['--user-data-dir='+profile,folder],env})
  }
  const app=await launch()
  // 关闭后 Playwright 会销毁应用控制实例。提前保留本次进程的只读退出依据，避免再从已销毁实例取句柄。
  const original=app.process()
  let reopened=false
  /** 原进程已退出才允许本次试验重开一次。绝不沿用外部目录或另一个运行中的服务。 */
  async function reopen() {
    if (!queue||reopened||original.exitCode===null||!lstatSync(join(profile,'bandi-p2.sqlite')).isFile())
      throw Error('需先结束本轮队列窗口并保留原试验库')
    reopened=true
    return launch()
  }
  return {app,profile,folder,sample,root,reopen}
}
