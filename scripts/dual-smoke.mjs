import assert from 'node:assert/strict'
import {windowEvidence} from './window-evidence.mjs'
import {inspectClients} from './dual-tools.mjs'
import {checkPath,previewProject} from './dual-path.mjs'
import {checkUnavailable} from './dual-unavailable.mjs'

const routes=[
  [1440,'拒绝写入'],
  [1280,'允许一次写入后拒绝测试'],
  [1024,'分别允许写入与测试并验收']
]
const descriptions={matched:'程序字节与归档一致',different:'摘要不同，版本待核实',
  ambiguous:'存在多个副本，版本待核实',missing:'限定路径未找到程序',unverified:'未核实'}

/** 按各自的二进制与归档记录对照版本。不记录安装位置，也不根据上次的问答、登录或审批试验推断本次能力。 */
function identify() {
  const clients=inspectClients()
  return Object.entries(clients).map(([name,data])=>{
    assert.equal(data.admitted,false)
    assert.equal(data.defaultEntry,'unknown')
    assert.ok(Object.hasOwn(descriptions,data.status))
    // 版本只在同字节时引用，摘要变化可能来自另一构建，不能由此推断版本升级或降级。
    assert.equal(data.version,data.status==='matched'?data.referenceVersion:null)
    return {客户端:name,版本对照:descriptions[data.status],归档版本:data.referenceVersion,
      本机文件对应版本:data.version??'未知',本机文件摘要:data.sha256??'未知',默认命令指向:'未知',启动客户端:false,本次准入:false}
  })
}

/** 只查本机程序文件，不执行客户端。按原路线和不可用对照分批开窗，清单完整后才结束本轮检查。 */
async function exercise() {
  const trial=windowEvidence('双引擎预检'),stage=trial.output
  const started=new Date().toISOString(),clients=identify()
  const paths=[],unavailable=[]
  for(const [width,intent] of routes) {
    paths.push(await checkPath(width,stage,intent))
    console.log('DUAL-01',width,intent,'已核对普通预览限制，本次未接入真实客户端。')
  }
  // 另建无检出、无队列的空包。不能把本轮程序对照或零字节入口当作运行中的接收方。
  for(const [width] of routes) {
    unavailable.push(await checkUnavailable(width,stage))
    console.log('DUAL-01',width,'不可用、重检与原项目草稿核对通过。')
  }
  assert.deepEqual(identify(),clients,'核对期间本机程序发生变化，需分开复验。')
  trial.finish({开始:started,结束:new Date().toISOString(),平台:process.platform,架构:process.arch,
    验收结论:'此批仅测普通预览限制。已核对三组独立样本的共同前置条件，均未到达用户决定。',
    版本依据:'仅只读比对本机固定程序与 P0-WIN-08 的 SHA-256，未核实登录、模型、原生策略及系统级隔离。',
    本机程序:clients,试验环境:'各包仅在新建虚构目录查入口，不接入已安装的客户端、外部历史、真实账号或 Orca。',
    三组前置核验:paths,客户端不可用:unavailable},[...paths,...unavailable])
}

if (process.argv.includes('--preview')) await previewProject()
else await exercise()
