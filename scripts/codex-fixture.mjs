import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

// 只运行仓库内已安装的构建器和 Electron 的 Node 模式，避免触发 Electron 包的下载入口。
const repo=fileURLToPath(new URL('../',import.meta.url))
const temp=resolve(tmpdir())
const root=mkdtempSync(join(temp,'bandi-codex-input-'))
const outfile=join(root,'fixture.cjs')

// 两个子进程都使用白名单环境，应用目录、临时目录和工具查找位置都指向本次独立目录。
const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,
  HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root}
try {
  execFileSync(process.execPath,[join(repo,'node_modules/esbuild/bin/esbuild'),'scripts/codex-fixture.ts',
    '--bundle','--platform=node','--target=node24','--log-level=error','--outfile='+outfile],
    {cwd:repo,env,windowsHide:true,timeout:30000})
  // 运行时只执行取样，不启动应用、引擎或任何网络服务。标准输出仅允许完整 JSON。
  // 联测时仅用标准输入输出持有本次临时库，题目和回执不得出现在命令行。
  const session=process.argv[2]==='--session'
  const bytes=execFileSync(join(repo,'node_modules/electron/dist/electron.exe'),session?[outfile,'--session']:[outfile],{
    cwd:root,env:{...env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,timeout:session?300000:30000,encoding:'utf8',stdio:session?'inherit':'pipe'
  })
  if (!session) process.stdout.write(JSON.stringify(JSON.parse(bytes))+'\n')
} finally {
  // 清理仅限本次 mkdtemp 新建的直接子目录，异常时也不触及原有测试记录。
  if (dirname(root)===temp && /^bandi-codex-input-[a-z0-9]{6}$/i.test(basename(root)))
    rmSync(root,{recursive:true,maxRetries:3})
}
