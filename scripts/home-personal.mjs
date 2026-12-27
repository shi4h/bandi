import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {build} from 'esbuild'

// 只有本脚本完成样本准备后才能模拟原版验收与失权，手动预览没有入口。
const sessions=new WeakMap()

/** 先核对队列试验包的主窗、临时目录与库版本，再向本次进程装载固定样本。禁止接受自选文件或数据库。 */
async function verify(context) {
  const {app,root,folder,profile}=context
  assert.equal(dirname(root),tmpdir())
  assert.equal(folder,join(root,'app'))
  assert.equal(profile,join(root,'profile'))
  const page=await app.firstWindow()
  // 正式构建、组织副窗以及没有明确开启演练的临时包，均不能使用这个夹具。
  assert.ok(await page.evaluate(()=>window.queueTrial===true&&window.orgSecondary===false))
  await app.evaluate(({app},{root,folder,profile})=>{
    const {join,basename}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder||app.getName()!=='bandi-org-test'||
      !/^bandi-org-[A-Za-z0-9]+$/.test(basename(root))) throw Error('非本轮组织试验窗口')
    // 配置和临时目录必须仍为普通目录。不得经符号链接或硬链接访问同名文件。
    const file=join(profile,'bandi-p2.sqlite')
    if (![root,profile,folder].every(dir=>lstatSync(dir).isDirectory())||!lstatSync(file).isFile()||
      lstatSync(file).nlink!==1) throw Error('隔离目录已变化')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const db=new (load('node:sqlite').DatabaseSync)(file,{readOnly:true})
    try {
      // 只读探针核实已初始化的本轮版本。拒绝旧库或普通应用库，不尝试建表和修订。
      if (db.prepare('PRAGMA application_id').get().application_id!==0x42445032||
        db.prepare('PRAGMA user_version').get().user_version!==4) throw Error('需要已打开的版本 4 演练库')
    } finally {db.close()}
  },{root,folder,profile})
}

/** 只在已验证的同一个主进程内调用固定三个操作。路径和样本均由本模块创建，运行期间不再从页面接收。 */
async function run(context,op) {
  const session=sessions.get(context)
  if (!session||session.app!==context.app||session.folder!==context.folder) throw Error('本轮样本不存在')
  await verify(context)
  return session.app.evaluate((_,{file,op})=>{
    const load=process.getBuiltinModule('node:module').createRequire(file)
    return load(file)[op]()
  },{file:session.file,op})
}

/** 仅供 fixture({queue:true}) 的自动实窗用例，在新建包内生成一份正式文档和独立的待核实问答。 */
export async function seedPersonal(context) {
  if (sessions.has(context)) throw Error('本轮已准备个人样本')
  await verify(context)
  const {app,folder,profile}=context
  const file=join(folder,'inbox-sample-'+randomUUID()+'.cjs')
  // 固定编译时目录和随机样本标记。每次写入新文件，已有试验包和正式构建均不替换。
  const {outputFiles}=await build({entryPoints:['tests/inboxSample.ts'],platform:'node',target:'node24',bundle:true,
    write:false,define:{__INBOX_SAMPLE_PROFILE__:JSON.stringify(profile)}})
  writeFileSync(file,outputFiles[0].contents,{flag:'wx'})
  sessions.set(context,{app,folder,file})
  return run(context,'seed')
}

/** 两次明确接受同一原版，只返回验收次数和结果，不能向页面暴露请求号。 */
export async function acceptOriginal(context) {
  return run(context,'accept')
}

/** 仅使本档个人资料任职的旧权限版本失效，不能暂停组织队列或改变其他任职。 */
export async function revokePersonal(context) {
  return run(context,'revoke')
}
