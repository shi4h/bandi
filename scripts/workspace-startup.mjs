import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

/** 只运行本仓已安装的 Electron Node。独占目录内仅有合成库、合成项目与两个本次构建的入口。 */
async function diagnose() {
  assert.equal(process.argv.length,2)
  const {build}=await import('esbuild')
  const repo=realpathSync.native(fileURLToPath(new URL('../',import.meta.url)))
  const installed=dirname(createRequire(import.meta.url).resolve('electron'))
  const electron=join(installed,'dist',readFileSync(join(installed,'path.txt'),'utf8').trim())
  const root=mkdtempSync(join(repo,'bandi-t06-'))
  const created=lstatSync(root,{bigint:true})
  try {
    await build({absWorkingDir:repo,entryPoints:['tests/workspaceBench.ts','tests/workspacePeer.ts'],
      bundle:true,platform:'node',target:'node24',outdir:root,outExtension:{'.js':'.cjs'},logLevel:'silent'})
    const result=spawnSync(electron,[join(root,'workspaceBench.cjs')],{cwd:root,encoding:'utf8',windowsHide:true,
      stdio:['ignore','pipe','pipe'],timeout:120000,env:{ELECTRON_RUN_AS_NODE:'1',TEMP:root,TMP:root,TMPDIR:root,
        SystemRoot:process.env.SystemRoot,PATH:'',GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:''}})
    assert.equal(result.status,0)
    return JSON.parse(result.stdout)
  } finally {
    const current=lstatSync(root,{bigint:true})
    assert.ok(realpathSync.native(root)===root&&current.dev===created.dev&&current.ino===created.ino)
    rmSync(root,{recursive:true})
  }
}

try {console.log(JSON.stringify(await diagnose(),null,2))}
catch {console.error('T06 离线诊断未完成，请核对本机依赖、原回合及完整采样。');process.exitCode=1}
