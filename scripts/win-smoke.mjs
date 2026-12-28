import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {packWindows,preparePreview} from './win-portable.mjs'
import {personal} from './win-input.mjs'
import {record,summarize} from './win-report.mjs'

/** 先从本地完整构建组装普通包，再装载演练依赖。两个包均只在全新环境启动，绝不附着到已有进程。 */
async function run() {
  const preview=packWindows(preparePreview())
  const output=join(preview.root,'shots')
  let file
  try {
    // 等本机程序与版本核对完成后再导入旧夹具，避免在缺少 Electron 时触发其依赖包的自动补装。
    const {prepareFixture}=await import('./org-fixture.mjs')
    const {terminal}=await import('./win-terminal.mjs')
    file=packWindows(await prepareFixture({checkout:true,noGit:true}))
    mkdirSync(output)
    // 两个程序依次运行，避免另一个打包窗口占用空闲采样资源。普通包没有文件和终端桥。
    const regular=await personal(preview,output)
    const consoleResult=await terminal(file,output)
    const report=summarize({preview,file,personal:regular,terminal:consoleResult})
    const count=record(report,output,process.argv.includes('--report'))
    console.log('Windows 独立目录包预检通过，已核对',count,'张截图。未验证安装包或引擎执行。')
  } finally {
    // 只释放本进程创建并核过身份的运行时副本，不递归处理含链接的样本或任何资料库。
    try {file?.release()} finally {preview.release()}
  }
}

await run()
