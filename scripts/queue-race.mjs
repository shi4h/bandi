import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {buildSync} from 'esbuild'
import electron from 'electron'

/** 测试线程必须从同一文件独立加载本地服务，只把本轮构建写入新建临时目录。运行完即清除该文件。 */
function run() {
  const parent=realpathSync(tmpdir())
  const root=mkdtempSync(join(parent,'bandi-queue-build-'))
  const file=join(root,'race.cjs')
  try {
    const {outputFiles}=buildSync({entryPoints:['tests/queueRace.ts'],platform:'node',target:'node24',bundle:true,write:false})
    writeFileSync(file,outputFiles[0].contents,{flag:'wx'})
    // 显式选择本地模拟证据模式，不给进程注入客户端配置、凭据或可执行程序搜索路径。
    const result=spawnSync(electron,[file],{encoding:'utf8',env:{SystemRoot:process.env.SystemRoot,
      WINDIR:process.env.WINDIR,PATH:'',TEMP:parent,TMP:parent,ELECTRON_RUN_AS_NODE:'1',BANDI_QUEUE_RACE:'evidence'}})
    assert.equal(result.status,0,result.stderr)
    return JSON.parse(result.stdout)
  } finally {
    // 只删除匹配本次新建路径的临时构建，不递归清理任何共享目录。
    assert.equal(dirname(root),parent)
    assert.equal(realpathSync(root),root)
    unlinkSync(file)
    rmdirSync(root)
  }
}

const report=run()
const json=JSON.stringify(report,null,2)+'\n'
// 队列请求号、内部确认凭据、文件路径和线程编号不应写入验收目录。
assert.doesNotMatch(json,/[a-z]:[\\/]|\/(?:home|Users|tmp)\/|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[a-f\d]{64}/i)
mkdirSync('docs/evidence/p2-queue',{recursive:true})
writeFileSync('docs/evidence/p2-queue/并发与回执.json',json)
console.log('已验证最后一次调用竞争、重开追加、撤回竞争和模拟回执重放。')
