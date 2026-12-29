import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lstatSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {buildSync} from 'esbuild'
import {button} from './home-check.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {resize} from './win-window.mjs'

/** 只接受空白专用目录与单链接原库。记录卷、文件号和创建时刻，避免把重建的同名文件当成本轮原件。 */
function identity(path,file=false){
  const data=lstatSync(path,{bigint:true})
  assert.ok(data.ino>0n&&(file?data.isFile()&&data.nlink===1n:data.isDirectory())&&realpathSync.native(path)===path)
  return [data.dev,data.ino,data.birthtimeNs].join('/')
}

/** 只在驱动本机用已安装 Electron 的 Node 模式读取指定新库。夹具经内存编译，不向安装树写入额外代码。 */
export function snapshot({root,profile,database},role){
  const installed=dirname(createRequire(import.meta.url).resolve('electron'))
  const electron=join(installed,'dist',readFileSync(join(installed,'path.txt'),'utf8').trim())
  const dbId=[identity(root),identity(profile),identity(database,true)]
  const base=fileURLToPath(new URL('../tests/',import.meta.url))
  const {outputFiles}=buildSync({entryPoints:[join(base,'w20LeadState.ts')],platform:'node',target:'node24',
    bundle:true,write:false,format:'cjs',logLevel:'silent'})
  // 无网页、外部服务或系统配置输入。禁止继承已有用户目录、搜索路径、引擎和审批配置。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:root,TMP:root,USERPROFILE:root,
    HOME:root,APPDATA:root,LOCALAPPDATA:root,PATH:'',ELECTRON_RUN_AS_NODE:'1'}
  /** 读前复核物理原件。每次使用独立的短连接，除首装夹具及指定对端竞争外只读。 */
  function inspect(mode='read'){
    assert.deepEqual([identity(root),identity(profile),identity(database,true)],dbId)
    const data=JSON.stringify({root,dbId,mode,role})
    const input=outputFiles[0].text+'\nprocess.stdout.write(JSON.stringify(module.exports.observe('+data+')))'
    const result=spawnSync(electron,['-'],{input,cwd:root,env,encoding:'utf8',timeout:15000,windowsHide:true})
    // 底层异常可能包含本机路径和正文，禁止将标准错误流带出此处。
    assert.ok(!result.error&&result.status===0)
    return JSON.parse(result.stdout)
  }
  assert.equal(inspect('blank'),true)
  return inspect
}

/** 先核对既有主窗、隔离根、选框和空输出目录。更换档位只改变本窗尺寸，不重建页面或另开业务窗口。 */
export async function controls({ui,output},role){
  const {app,page,root,profile,database,folder}=ui
  assert.ok(/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&dirname(root)===realpathSync.native(tmpdir()))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  assert.ok(await app.evaluate(({app,dialog},{profile,folder})=>app.isPackaged&&app.getPath('userData')===profile&&
    app.getPath('sessionData')===profile&&app.getAppPath()===folder&&
    Object.getOwnPropertyDescriptor(dialog,'showOpenDialog')?.writable===false,{profile,folder}))
  // 只有隔离版前台加载成功后才允许进行离线核验，普通库不得充当样本。
  await button(page,'AI 组织').waitFor()
  const original=identity(output),files=[],prefix={lead:'T14',brief:'T15',plan:'T04-T05',qsim:'T06'}[role]
  assert.ok(prefix&&readdirSync(output).length===0)
  const inspect=snapshot(ui,role)
  let width
  /** 同窗复核三档真实布局。只输出固定标题和尺寸，遮罩临时路径、任务号和虚构私聊标记。 */
  async function shot(label){
    assert.ok(!ui.errors.length&&app.windows().length===1&&app.windows()[0]===page)
    assert.ok(await page.evaluate(width=>{
      const areas='.feed,.side,.top,dialog[open],dialog[open] .choices,.briefSelection,.briefFields,.briefRow,.briefTools,.briefProjects,.taskDeadline'
      const nodes=[document.documentElement,...document.querySelectorAll(areas)]
      return innerWidth===width&&innerHeight===900&&nodes.every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
    },width))
    const name=prefix+'-'+label+'-'+width+'.png'
    assert.ok(/^[\u4e00-\u9fffA-Za-z0-9-]+\.png$/.test(name)&&identity(output)===original)
    const mask=[page.getByText(root),page.getByText('样本标记-'),page.locator('span[title],.orgPick .small,.source>small')]
    let text=(await page.locator('body').innerText()).replaceAll(root,'').replaceAll('样本标记-','虚构')
    // 原卡只显示短号，详情栏会展示完整任务号。只遮罩当前卡绑定的已知编号，未知编号仍由脱敏检查拒绝。
    const ids=await page.locator('[data-task-id]').evaluateAll(nodes=>nodes.map(node=>node.dataset.taskId))
    for(const id of ids){
      assert.ok(/^(?:核对一号|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(id))
      mask.push(page.getByText(id))
      text=text.replaceAll(id,'任务')
    }
    // 私聊虚构标记也可能在可编辑控件内，innerText 不含输入值，须独立遮罩并检查其余字段。
    for(const field of await page.locator('textarea,input[type=text]').all()){
      const value=await field.inputValue()
      if(value.includes('样本标记-')||value.includes(root))mask.push(field)
      else safeJson(value)
    }
    safeJson(text.replaceAll('\\','/'))
    const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
    assert.ok(identity(output)===original)
    writeFileSync(join(output,name),data,{flag:'wx'})
    checkImage(join(output,name),width)
    files.push(name)
  }
  /** 使用预设档位，调用方负责安排各阶段顺序，归档前按实际生成的图名检查没有遗漏。 */
  async function size(next){
    assert.ok([1440,1280,1024].includes(next))
    await resize(ui,next)
    width=next
  }
  await size(1440)
  return {...ui,button:name=>button(page,name),field:name=>page.getByLabel(name,{exact:true}),inspect,files,shot,size}
}
