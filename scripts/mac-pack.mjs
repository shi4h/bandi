import {execFileSync} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {build} from 'esbuild'
import electron from 'electron'
import {application} from './live-build.mjs'
import {notices} from './win-portable.mjs'

/** 用仓库图标生成各档 ICNS。root（string）为本次独占构建目录，resources（string）为包内资源目录。 */
function icon(root,resources) {
  const set=join(root,'oncue.iconset')
  mkdirSync(set)
  for(const size of [16,32,128,256,512]) {
    for(const scale of [1,2]) {
      const px=String(size*scale),suffix=scale===2?'@2x':''
      const file=join(set,'icon_'+size+'x'+size+suffix+'.png')
      execFileSync('/usr/bin/sips',['-s','format','png','-z',px,px,'src/logo.svg','--out',file])
    }
  }
  execFileSync('/usr/bin/iconutil',['-c','icns',set,'-o',join(resources,'oncue.icns')])
  rmSync(set,{recursive:true})
}

/** 在 folder（string）内装入个人问答所需模块和预编译取样器，返回 Promise<void>。用户配置只在运行时由宿主读取。 */
async function host(folder) {
  const scripts=join(folder,'scripts')
  mkdirSync(scripts)
  writeFileSync(join(scripts,'__init__.py'),'')
  const files=['codex_host','codex_selected','codex_probe','codex_admission','codex_context','codex_followup',
    'codex_stream','codex_trial','codex_memory','codex_memory_trial','codex_task_trial','codex_task','project_relay']
  for(const file of files)copyFileSync(join('scripts',file+'.py'),join(scripts,file+'.py'))
  await build({entryPoints:['scripts/codex-fixture.ts'],bundle:true,platform:'node',target:'node24',
    outfile:join(scripts,'codex-fixture.cjs')})
  await build({entryPoints:['scripts/codex-fixture.mjs'],platform:'node',format:'esm',define:{__PACKED_MAC__:'true'},
    outfile:join(scripts,'codex-fixture.mjs')})
}

/** 在 root（string，本次新建目录）制作 Apple 芯片本机应用，签名验证后返回应用路径 Promise<string>。 */
async function pack(root) {
  const dist=resolve(dirname(electron),'../../..')
  const bundle=join(root,'OnCue.app'),contents=join(bundle,'Contents'),resources=join(contents,'Resources')
  const plist=join(contents,'Info.plist'),folder=join(resources,'app')
  const {version}=JSON.parse(readFileSync('package.json','utf8'))
  execFileSync('/usr/bin/ditto',[join(dist,'Electron.app'),bundle])
  renameSync(join(contents,'MacOS/Electron'),join(contents,'MacOS/OnCue'))
  rmSync(join(resources,'default_app.asar'))
  rmSync(join(resources,'electron.icns'))
  execFileSync('/usr/bin/plutil',['-remove','ElectronAsarIntegrity',plist])
  const fields={CFBundleDisplayName:'OnCue',CFBundleName:'OnCue',CFBundleExecutable:'OnCue',CFBundleIconFile:'oncue.icns',
    CFBundleIdentifier:'com.shi4h.bandi.workbench',CFBundleShortVersionString:version,CFBundleVersion:version}
  for(const [key,value] of Object.entries(fields))execFileSync('/usr/bin/plutil',['-replace',key,'-string',value,plist])
  icon(root,resources)
  for(const name of ['LICENSE','LICENSES.chromium.html'])copyFileSync(join(dist,name),join(resources,name))
  notices(resources,false)
  // Mac 窗口中的 Markdown、表格和代码高亮依赖分别使用 MIT、MIT 和 BSD-3-Clause。
  for(const name of ['react-markdown','remark-gfm','highlight.js']) {
    const license=name==='highlight.js'?'LICENSE':'license'
    copyFileSync(join('node_modules',name,license),join(resources,'licenses',name+'.txt'))
  }
  // 工作台服务随包携带 TypeScript 解析器，同步保留 Apache-2.0 许可和第三方声明。
  for(const file of ['LICENSE.txt','ThirdPartyNoticeText.txt'])
    copyFileSync(join('node_modules','typescript',file),join(resources,'licenses','typescript-'+file))
  await application(folder,undefined,true)
  await host(folder)
  execFileSync('/usr/bin/codesign',['--force','--deep','--sign','-',bundle])
  execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',bundle])
  return bundle
}

if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('需要 Apple 芯片 Mac')
mkdirSync('release',{recursive:true})
const root=mkdtempSync(resolve('release/mac-'))
try {
  console.log(await pack(root))
} catch(error) {
  rmSync(root,{recursive:true,force:true})
  throw error
}
