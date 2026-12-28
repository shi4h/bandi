import assert from 'node:assert/strict'
import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {join,relative,resolve} from 'node:path'
import {checkImage,safeJson} from './win-report.mjs'

const widths=[1440,1280,1024]

/** 仅登记调用方新建的演练配置。不同场景必须换库，只有同档回读原稿时才由该场景重开自己的包。 */
function nextPack(fresh,used) {
  const pack=fresh()
  assert.ok(pack?.trial===true&&pack.database===join(pack.profile,'bandi-p2.sqlite'),'需要隔离的集成演练包')
  // 只在内存按 Windows 路径去重，不打开数据库，不使用真实路径作为断言输出。
  const key=resolve(pack.profile).toLowerCase()
  assert.ok(!used.has(key),'各档必须独立分配演练配置')
  used.add(key)
  return pack
}

/** 依据窗口实测和固定文件名逐张核对，返回扁平清单。沿用原遮罩和尺寸检查，不从目录枚举补齐漏拍项。 */
function screenshots(output,terminal,receipts) {
  const names=[]
  for(const [index,width] of widths.entries()) {
    const view=terminal.三档[index],pair=receipts[index]
    assert.ok(view.宽度===width&&pair.宽度===width,'实测窗宽与场景次序不符')
    // 两种场景共用同一输出目录，须能按用途和宽度唯一对应原截图。
    const actual=[...view.截图,...pair.截图]
    assert.deepEqual(actual,['无工具-便携包终端-'+width+'.png','双回报-预编辑-'+width+'.png','双回报-未发稿-'+width+'.png'])
    for(const name of actual)checkImage(join(output,name),width)
    names.push(...actual)
  }
  return names
}

/** 用同一构建依次验证手动终端及三档模拟双回报。fresh 提供隔离配置，output 仅接收遮罩截图，返回脱敏读数。 */
export async function checkTrial({fresh,output}) {
  assert.ok(lstatSync(output).isDirectory()&&!relative(output,realpathSync.native(output)),'截图目录不匹配')
  assert.equal(readdirSync(output).length,0,'截图目录必须为空')
  // 由外层先核实打包程序与本机运行时，随后才加载会引用组织演练依赖的窗口脚本。
  const used=new Set(),first=nextPack(fresh,used)
  const {terminal}=await import('./win-terminal.mjs')
  const {verifyReceipts}=await import('./win-compose.mjs')
  const consoleResult=await terminal(first,output)
  // 各档按顺序独占焦点。前一档重开验证后再建新库，首次进入主会话时必须没有前一档的草稿或任务。
  const receipts=[]
  for(const width of widths) {
    const pack=nextPack(fresh,used)
    assert.deepEqual(pack.versions,first.versions,'不同构建的结果不能合并')
    receipts.push(await verifyReceipts(pack,width,output))
  }
  // 只返回本轮测得的脱敏对象。程序、临时库及归档的生命周期均由创建它们的调用方管理。
  const result={终端:consoleResult,双回报:receipts,截图:screenshots(output,consoleResult,receipts)}
  safeJson(result)
  return result
}
