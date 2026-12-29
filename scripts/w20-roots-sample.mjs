import assert from 'node:assert/strict'
import {lstatSync,readdirSync,readFileSync,readlinkSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,relative} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {replaceService} from './file-actions.mjs'
import {fileDigest} from './win-msi-files.mjs'
import {checkImage} from './win-report.mjs'

/** 按卷、文件号和创建时间识别实际目录及文件。只返回供本轮比对的物理身份，不将其传给页面或归档端。 */
function identity(path,file=false) {
  const info=lstatSync(path,{bigint:true})
  assert.ok(info.ino>0n&&(file?info.isFile()&&info.nlink===1n:info.isDirectory())&&realpathSync.native(path)===path)
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 只核对本轮 Git 夹具的两个主检出和已登记的复核树，不调用外部 Git 或读取未勾选目录正文。 */
function original(path,branch,linked=false) {
  const root=identity(path),meta=join(path,'.git')
  const git=identity(meta,linked)
  // 复核检出使用主仓的已知登记项。不跟随 .git 中任何外来指针。
  const main=linked?join(dirname(path),'前端','.git'):meta
  const worktree=linked?join(main,'worktrees','复核'):main
  const ref=join(main,'refs','heads',branch),head=join(worktree,'HEAD')
  for(const file of [head,ref])identity(file,true)
  const commit=readFileSync(ref,'utf8').trim()
  assert.ok(readFileSync(head,'utf8').trim()==='ref: refs/heads/'+branch&&/^[0-9a-f]{40}$/.test(commit))
  // 同名正文、原索引和原提交始终留在临时包，界面只显示提交短号，报告只保留一致性结论。
  const entries=[join(path,'字段说明.md'),join(worktree,'index'),head,ref]
  const files=entries.map(file=>({id:identity(file,true),...fileDigest(file)}))
  return {root,git,commit,files}
}

/** 只接受本批 orgSample 和 prepareFileSample 的固定布局。后续写入限制为新增一份虚构清单及移动服务原件。 */
export function rootsSample(ui) {
  const {root,profile,sample,paths,database}=ui
  assert.ok(!!ui.git&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&!relative(dirname(root),realpathSync.native(tmpdir())))
  assert.ok(profile===join(root,'profile')&&dirname(database)===profile&&sample===join(root,'商城研发'))
  assert.ok(paths.front===join(sample,'前端')&&paths.service===join(sample,'服务')&&paths.review===join(sample,'复核'))
  const roots=[root,profile,sample].map(dir=>identity(dir)),db=identity(database,true)
  // 未选目录只核对链接指向，不展开它的内容。既不能因链接未建立而误判阻断，也不允许链接越出隔离区。
  const link=join(paths.front,'外接'),mini=join(sample,'小程序')
  assert.ok(lstatSync(link).isSymbolicLink()&&!relative(readlinkSync(link),mini))
  const front=original(paths.front,'main'),service=original(paths.service,'main'),review=original(paths.review,'review',true)
  assert.equal(new Set([front,service,review].map(row=>row.commit.slice(0,10))).size,3)
  let moved=false
  const actual=()=>moved?join(sample,'服务原件'):paths.service
  const unknown=identity(join(paths.service,'待识别'))
  /** 文件读取前后复查本轮原根及全部受测原件。不得按相同名称重新认领替换的项目、库或 Git 索引。 */
  function unchanged(){
    assert.ok(isDeepStrictEqual([root,profile,sample].map(dir=>identity(dir)),roots)&&identity(database,true)===db)
    assert.ok(isDeepStrictEqual(original(paths.front,'main'),front)&&isDeepStrictEqual(original(actual(),'main'),service))
    assert.ok(isDeepStrictEqual(original(paths.review,'review',true),review)&&identity(join(actual(),'待识别'))===unknown)
  }
  /** 模拟同一未知模块新出现清单。仅独占新文件，不改动用户配置、原仓索引、说明和已有工作树。 */
  function identifyModule(){
    unchanged()
    writeFileSync(join(actual(),'待识别','tsconfig.json'),'{}\n',{flag:'wx'})
    unchanged()
  }
  /** 在核对旧界面后才移动一次。新目录只写虚构同名替身，恢复必须主动选回原件。 */
  function move(){
    assert.ok(!moved)
    unchanged()
    const target=replaceService(ui)
    moved=true
    assert.ok(target===actual()&&identity(paths.service)!==service.root)
    unchanged()
  }
  return {unchanged,identifyModule,move,heads:{前端:front.commit,服务:service.commit,复核:review.commit,服务原件:service.commit}}
}

/** 截图只允许本批空目录、固定图名和真实内容区。路径遮罩后才写出，原件、输入及标识不得进入报告。 */
export function recorder(ui,output,watch) {
  const {page,root,errors}=ui
  const original=identity(output),files=[]
  assert.equal(readdirSync(output).length,0)
  /** 按当前主窗核对尺寸和滚动区，不通过临时改页面样式来掩盖裁切。图名只由场景和宽度决定。 */
  async function shot(label,width){
    watch.check()
    assert.ok(!errors.length&&identity(output)===original)
    const ok=await page.evaluate(width=>{
      const selector='.feed,.side,.top,.fileTree,.fileStatus,.manualTools,.fileName,.fileRows,.fileRoot,.fileRow,.fileChooser,.fileSplit,dialog[open],dialog[open] .choices'
      const nodes=[document.documentElement,...document.querySelectorAll(selector)]
      return innerWidth===width&&innerHeight===900&&nodes.every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
    },width)
    assert.ok(ok)
    // 目录取真实显示值核对，禁止误收第二个本机位置、配置标记和导出的题号。终端定位回显由调用方先清屏。
    const visible=(await page.locator('body').innerText()).replaceAll(root,'')
    assert.ok(!/[a-z]:[\\/]|https?:|bandi-org-|W17-[a-f0-9]{16}|access[_-]?token|api[_-]?key/i.test(visible))
    const name='T01-'+label+'-'+width+'.png',file=join(output,name)
    const mask=[page.getByText(root),page.locator('.orgPick .small,.source>small,.checkoutLocation>span:first-child')]
    const data=await page.screenshot({scale:'css',maskColor:'#d9dbe6',mask})
    // 独占写入，防止复跑覆盖以前的证据。只把已核过文件类型及内容区尺寸的名称交给上级。
    assert.ok(identity(output)===original)
    writeFileSync(file,data,{flag:'wx'})
    checkImage(file,width)
    files.push(name)
  }
  return {shot,files}
}
