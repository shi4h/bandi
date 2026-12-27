import {execFileSync} from 'node:child_process'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'

// 两个数据库和构建结果只存在于本轮新建的目录，不接收命令行指定的路径、配置或凭据。
const repo=fileURLToPath(new URL('../',import.meta.url))
const temp=realpathSync(resolve(tmpdir()))
const root=mkdtempSync(join(temp,'bandi-memory-fixture-'))
const outfile=join(root,'fixture.cjs')
const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,
  HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root}
// 显式接管两路输出，构建或取样异常时不让子进程把日志、路径和原始输入透传至控制器。
const child={windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']}

/** 只准转交取样子进程的一行规范 UTF-8。重新序列化会丢失重复键的前值，因此只用于逐字节检查。 */
function validateOutput(bytes) {
  const rows=JSON.parse(bytes.toString('utf8'))
  if (!Buffer.from(JSON.stringify(rows)+'\n','utf8').equals(bytes) ||
      !isDeepStrictEqual(Object.keys(rows).sort(),['cancel','confirm','other','revoke'])) throw Error('INVALID_SAMPLE')
  // 拒绝诊断对象或多余字段，正文与虚构标记另由取样端和独立环回端分别验证。
  for (const [stage,packet] of Object.entries(rows)) {
    if (!isDeepStrictEqual(Object.keys(packet).sort(),['excerpts','memories','question','rule']) ||
        typeof packet.rule!=='string'||typeof packet.question!=='string'||
        !isDeepStrictEqual(packet.excerpts,[])||!Array.isArray(packet.memories)||
        packet.memories.length!==Number(stage==='confirm')) throw Error('INVALID_SAMPLE')
  }
  // 固定样本的唯一偏好仅含一次性标记，避免把错误对象或额外材料当成记忆条目。
  const [item]=rows.confirm.memories
  if (!isDeepStrictEqual(Object.keys(item).sort(),['body','kind'])||item.kind!=='preference'||
      typeof item.body!=='string'||!/^MEM-[0-9A-F]{12}$/.test(item.body)) throw Error('INVALID_SAMPLE')
}

try {
  // 内存反例通过模块导入复用批量入口，没有脚本路径参数。只检查用户选项，未知选项仍拒绝。
  const args=process.argv.slice(2)
  const session=args.length===1&&['--session','--tagged-session'].includes(args[0])
  if (args.length&&!session) throw Error('INVALID_ARGUMENT')
  // 使用仓库现有工具和白名单环境，不经安装、下载或正式应用启动入口。
  execFileSync(process.execPath,[join(repo,'node_modules/esbuild/bin/esbuild'),'scripts/memory-fixture.ts',
    '--bundle','--platform=node','--target=node24','--log-level=error','--outfile='+outfile],
    {...child,cwd:repo,env})
  const runtime=join(repo,'node_modules/electron/dist/electron.exe')
  const options={...child,cwd:root,env:{...env,ELECTRON_RUN_AS_NODE:'1'}}
  // 逐组会话由临时库子进程直接核对请求和回执，父进程不缓存、不重试。异常输出始终留在私有管道。
  if (session) {
    // 仅透传已精确匹配的单一模式，题号由临时库内部独立生成，控制器不能指定题面或编号。
    execFileSync(runtime,[outfile,args[0]],{...options,stdio:['inherit','inherit','pipe'],timeout:180000})
  } else {
    // 原批量入口仍只允许一行规范样本，保留子进程交付的原始字节。
    const output=execFileSync(runtime,[outfile],options)
    validateOutput(output)
    process.stdout.write(output)
  }
} catch {
  // 禁止把子进程报错、文件路径和样本内容写到诊断日志。
  process.stderr.write('本地记忆取样失败。\n')
  process.exitCode=1
} finally {
  // 只清理本次创建且真实路径仍为原临时目录直接子项的工作目录。
  if (dirname(root)===temp && /^bandi-memory-fixture-[a-z0-9]{6}$/i.test(basename(root)) && realpathSync(root)===root)
    rmSync(root,{recursive:true,maxRetries:3})
}
