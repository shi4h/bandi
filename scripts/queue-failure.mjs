import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,writeFileSync} from 'node:fs'
import {buildSync} from 'esbuild'
import electron from 'electron'

// 临时构建和业务库均只用内存。只加载本机测试模块，不启动桌面应用或读取个人配置。
const {outputFiles}=buildSync({entryPoints:['tests/queueFailure.ts'],platform:'node',target:'node24',bundle:true,write:false})
const result=spawnSync(electron,['-'],{encoding:'utf8',input:outputFiles[0].contents,env:{SystemRoot:process.env.SystemRoot,
  WINDIR:process.env.WINDIR,PATH:'',ELECTRON_RUN_AS_NODE:'1',BANDI_QUEUE_FAILURE:'evidence'}})
// 失败改派与同项目单任务暂停分别在测试模块内核对。任一断言失败都不能发布部分报告。
assert.equal(result.status,0,result.stderr)
const report=JSON.parse(result.stdout)
// 仅保存固定虚构样本。任职号、尝试号、内部凭据和路径都不得进入阶段证据。
const json=JSON.stringify(report,null,2)+'\n'
assert.doesNotMatch(json,/[a-z]:[\\/]|\/(?:home|Users|tmp)\/|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[a-f\d]{64}/i)
mkdirSync('docs/evidence/p2-queue',{recursive:true})
writeFileSync('docs/evidence/p2-queue/失败改派与单任务暂停.json',json)
console.log('失败改派和单任务暂停已通过本地模拟，未启动真实客户端。')
