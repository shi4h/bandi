import assert from 'node:assert/strict'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {calls} from './auth-proof.mjs'
import {content,replaceService} from './file-actions.mjs'
import {finishFiles,selectCheckout,setupPair} from './file-window.mjs'
import {button} from './home-check.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const name='字段说明.md'
const widths=[1440,1024,1280]

/** 只接受控制器当批离线参数。问答临时目录只验名称，不打开它，也不探测任何实际客户端位置。 */
function offline(runtime) {
  try {
    const config=JSON.parse(runtime)
    const keys=['home','python','cli','node','repo','binary']
    // 缺项或额外配置都不能进入双仓模式，避免把真实工作台的运行位置带进只读演练。
    if(Object.keys(config).length===7&&keys.every(key=>config[key]==='offline')&&
      isAbsolute(config.scratch)&&/^bandi-questions-[a-z0-9_]{8}$/.test(basename(config.scratch)))return
  } catch {}
  throw Error('检出验收仅限本批离线参数')
}

/** 仅核对本轮派生路径。拒绝重定向和共享文件，以卷、文件号和创建时间区分原件与同名替身。 */
function identity(path,file=false) {
  const stat=lstatSync(path,{bigint:true})
  assert.ok(file?stat.isFile()&&stat.nlink===1n:stat.isDirectory())
  assert.ok(stat.ino>0n&&realpathSync.native(path)===path)
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
}

/** 从双仓夹具固定的本地分支取对照。只读检出、索引和两项样本，保留原始字节以便移位后在原件上复查。 */
function repository(folder,csv) {
  const directory=identity(folder)
  const git=identity(join(folder,'.git'))
  /** 文件在读取前先排除链接，读取后也要能定位到刚才确认的同一个文件。 */
  function original(path) {
    const file=join(folder,path),id=identity(file,true)
    const body=readFileSync(file)
    assert.ok(identity(file,true)===id)
    return {id,body}
  }
  const branch=original('.git/HEAD'),commit=original('.git/refs/heads/main')
  // 两仓均为 main，仅凭分支名无法验证当前显示来自哪一仓，必须另对照各自提交。
  const head=commit.body.toString().trim()
  assert.ok(branch.body.toString().trim()==='ref: refs/heads/main'&&/^[a-f0-9]{40}$/.test(head))
  return {directory,git,branch,commit,head,index:original('.git/index'),text:original(name),csv:original(csv)}
}

/** 以启动器已签发的新根为唯一来源。创建项目前、目录移动前和移动后核对同一批物理件，不能改取其他根。 */
function snapshot(ui,moved=false) {
  const {root,sample,profile,database,paths}=ui
  assert.ok(ui.projectDelivery===true&&ui.git===true&&dirname(root)===tmpdir()&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  // 移位的目的只能是 replaceService 使用的同级固定目录，控制器不能指定新的检出或文件。
  assert.ok(sample===join(root,'商城研发')&&paths.front===join(sample,'前端')&&paths.service===join(sample,'服务'))
  const scope=[root,profile,sample].map(path=>identity(path))
  const db=identity(database,true)
  const front=repository(paths.front,'导出模板.csv')
  const service=repository(moved?join(sample,'服务原件'):paths.service,'字段约定.csv')
  assert.ok(front.head.slice(0,10)!==service.head.slice(0,10))
  return {scope,db,front,service}
}

/** 在原窗选择指定检出，对照本地真实提交、原件及同名差异。返回仅供本次核对的分层正文，不作报告。 */
async function layers(ui,folder,source) {
  const {page,click}=ui
  await selectCheckout(page,folder)
  const browser=page.locator('.checkoutBrowser')
  assert.ok(await browser.locator('[data-git=ready]').innerText()==='main · '+source.head.slice(0,10))
  assert.equal(await browser.locator('.fileDocument').count(),0)
  // 先对照原件，切入差异页再核对状态。切换时旧检出内容必须已经撤下。
  if(folder==='前端')await content(ui,'前端甲原文',/服务乙原文|复核丙原文/)
  else await content(ui,'服务乙原文',/前端甲原文|复核丙原文/)
  assert.ok(await browser.locator('.fileDocument pre').textContent()===source.text.body.toString())
  await click('工作区变更')
  const row=button(browser,'查看差异 '+name)
  assert.ok(await row.locator('small').innerText()===(folder==='前端'?'已暂存修改 · 未暂存修改':'未跟踪'))
  // 变更在 Git 调用完成后才出现，不能把空的加载态算作没有差异。
  await row.click()
  const patch=browser.locator('.filePatch')
  await patch.getByText('未暂存',{exact:true}).waitFor()
  return {titles:await patch.locator('h4').allTextContents(),body:await patch.locator('pre').allTextContents()}
}

/** 单一宽度分别验证前端两层 Git 变更和服务未跟踪文件。仅在全部新增及移除行与夹具一致时通过。 */
async function compare(ui,initial,width) {
  await resize(ui,width)
  const front=await layers(ui,'前端',initial.front)
  assert.ok(front.titles.join('/')==='已暂存/未暂存'&&front.body.length===2)
  // 暂存和工作区各改一行，另一个层次的上下文即便出现，也不能当作该层增加的行。
  const changes=front.body.map(body=>body.split(/\r?\n/).filter(line=>/^[+-](?![+-])/.test(line)).join('\n'))
  assert.ok(changes[0]==='-# 字段说明\n+# 前端甲原文 · 已暂存甲')
  assert.ok(changes[1]==='-复核：待确认\n+复核：未暂存甲')
  // 服务只准出现其自身未跟踪的整份原文，不能沿用前端已暂存层。
  const service=await layers(ui,'服务',initial.service)
  assert.ok(service.titles.join('/')==='未暂存'&&service.body.length===1)
  assert.ok(service.body[0]===initial.service.text.body.toString().replace(/(^|\n)(?!$)/g,'$1+'))
}

/** 在最后一档保留已打开的服务差异。移动范围仅限本批新服务目录，刷新后旧入口须关闭，前端仍能读。 */
async function displace(ui,initial) {
  const {page,click,sample,paths}=ui
  // 摘要和原文都留在本次进程，错误断言也只携带是否相同，禁止把整个仓库快照写入异常。
  assert.ok(isDeepStrictEqual(snapshot(ui),initial))
  const moved=replaceService(ui)
  assert.ok(moved===join(sample,'服务原件')&&identity(paths.service)!==initial.service.directory)
  assert.ok(isDeepStrictEqual(snapshot(ui,true),initial))
  // 只有真正出现原目录失效提示、旧正文消失且终端不能使用才算阻断，普通加载错误不能通过。
  await click('刷新文件')
  await page.locator('.fileChooser [role=alert]').filter({hasText:'原目录已移动、被替换或不可访问'}).waitFor()
  assert.ok(await button(page,'打开终端').isDisabled())
  assert.equal(await page.locator('.checkoutBrowser,.manualScreen').count(),0)
  assert.ok(!/同名替身|服务乙原文/.test(await page.locator('main').innerText()))
  // 独立前端仍应按原提交提供预览。全局不可用或意外换窗不能当作目录隔离有效。
  await selectCheckout(page,'前端')
  await content(ui,'前端甲原文',/同名替身|服务乙原文|复核丙原文/)
  assert.ok(await page.locator('[data-git=ready]').innerText()==='main · '+initial.front.head.slice(0,10))
  assert.ok(isDeepStrictEqual(snapshot(ui,true),initial))
}

/** 仅读本轮新库的数量。没有提议时不能沿用要求已创建交付任务的审批凭据，须同时证明问答、队列和决定为空。 */
async function untouched(ui) {
  const {app,page,profile,database}=ui
  const states=await page.evaluate(async()=>[await window.bandi.codex('status'),await window.bandi.projectRun('status')])
  // W20 在这一步只提供独立选仓入口。选仓前必须仍为 available，已绑定、已确认或出现任务号都说明发生了越界操作。
  const project=process.env.BANDI_W20_CANDIDATE==='1'
    ?{state:'idle',bytes:0,selection:'available'}:{state:'idle',bytes:0}
  assert.deepEqual(states,[{state:'idle'},project])
  assert.deepEqual(calls(ui),{写入:0,命令启动:0,命令正常退出:0})
  const counts=await app.evaluate(({app},{profile,database})=>{
    const fs=process.getBuiltinModule('node:fs')
    if(app.getPath('userData')!==profile||fs.realpathSync.native(database)!==database||
      fs.lstatSync(database).nlink!==1)throw Error('检出验收库不符')
    // 只读当前交付库，不调用有恢复副作用的业务构造器，也不读取正文和决策内容。
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try {
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('检出验收库版本不符')
      return db.prepare('SELECT (SELECT count(*) FROM attempts) attempts,(SELECT count(*) FROM queue_calls) calls,'+
        '(SELECT count(*) FROM auth_decisions) approvals,(SELECT count(*) FROM auth_actions) actions,'+
        '(SELECT count(*) FROM queue_attempts) runs,(SELECT count(*) FROM review_tasks) reviews').get()
    }finally{db.close()}
  },{profile,database})
  assert.deepEqual(counts,{attempts:0,calls:0,approvals:0,actions:0,runs:0,reviews:0})
}

/** 启动器负责安装原件及首窗核验。只接收本批握手，不回复任务、不触发授权，正常退出后只返回状态和计数。 */
export async function checkout({launch,listen,runtime}) {
  offline(runtime)
  const pipe=await listen()
  let ui,watch
  try {
    ui=await launch({mode:'bench',channel:pipe.project,runtime})
    watch=watchMainWindow(ui)
    const host=await pipe.connected
    assert.ok(isDeepStrictEqual(await host.read(),{hello:pipe.nonce}))
    // 原控制器已核对并认领本轮空库。预先记住双仓原件，沿用原选框和组织入口，只关联两项。
    const initial=snapshot(ui)
    await resize(ui,1280)
    ui.click=label=>button(ui.page,label).click()
    await setupPair(ui)
    await ui.click('文件与终端')
    assert.ok(await ui.field('当前目录').inputValue()==='')
    // 三档沿用同一窗和项目，最后一次再移动，保证各档核对的都是两个真实检出。
    for(const width of widths)await compare(ui,initial,width)
    await displace(ui,initial)
    await untouched(ui)
    watch.check()
    assert.deepEqual(ui.errors,[])
  }finally{
    watch?.end()
    pipe.close()
    if(ui)await finishFiles(ui)
  }
  confirmTrialExit(ui.child)
  return {windows:1,widths:[...widths],repositories:2,sameName:2,staged:1,unstaged:1,untracked:1,
    movedBlocked:true,terminalBlocked:true,otherReadable:true,originals:true,attempts:0,calls:0,approvals:0}
}
