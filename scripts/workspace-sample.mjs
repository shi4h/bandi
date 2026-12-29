import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {stamp} from './native-project-check.mjs'

/** 只认可本主控进程新建的 Windows 虚构测试区。任何调用都不能指定任意库名或根据已有配置寻找数据库。 */
export function workspaceSampleScope(root) {
  if(process.platform!=='win32'||dirname(root)!==realpathSync.native(tmpdir())||
    !/^native-check-[A-Za-z0-9]{6}$/.test(basename(root)))throw Error('SAMPLE_ROOT')
  const profile=join(root,'profile'),file=join(profile,'bandi-workspace.sqlite'),marker=join(profile,'fiction.scope')
  const paths=[root,profile,marker,file],started=Date.now()-process.uptime()*1000
  const identity=paths.map((item,i)=>stamp(item,i>=2,i===2))
  // 防止同目录下的旧库或路径替换通过单纯前缀检查。原件或范围标志失效时停止，保留当前批次供核对。
  if(paths.some(item=>lstatSync(item).birthtimeMs<started-1500))throw Error('SAMPLE_NEW')
  function verify() {
    if(paths.some((item,i)=>identity[i]!==stamp(item,i>=2,i===2))||
      readFileSync(marker,'utf8')!=='bandi-workspace-isolated-1')throw Error('SAMPLE_CHANGED')
  }
  verify()
  return {profile,file,verify}
}
