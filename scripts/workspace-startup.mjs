import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join} from 'node:path'
import {passedChecks} from './suite-report.mjs'
import {createTestDirectory} from './test-directory.mjs'
import {safeJson} from './win-report.mjs'

const names=['空闲','单路','客户端默认','无声明','模型同号','配置同号','模型异号','声明冲突','无声明双路握手']

// 输出只容纳固定枚举与非负数。未走的阶段必须同时缺时长，不能用零毫秒补齐。
function schema(z){
  const ms=z.number().nonnegative()
  const stage=z.strictObject({次数:z.literal(1),毫秒:ms})
  const optional=z.union([stage,z.strictObject({次数:z.literal(0),毫秒:z.null()})])
  const lane=z.strictObject({协议:z.enum(['ACP','Codex']),预留至启动毫秒:ms,预留至投递毫秒:ms,
    请求次数:z.int().positive(),创建起至投递毫秒:ms,单调分段:z.strictObject({
      创建替身:stage,初始化:stage,读取配置:optional,建会话:stage,选模:optional,末次应答至投递:stage})})
  const fields={首次列表毫秒:ms,各路:z.array(lane)}
  return z.union([
    z.strictObject({...fields,离线对照:z.enum(names.slice(0,-1)),启动方式:z.literal('顺序启动'),路数:z.int()}),
    z.strictObject({...fields,离线对照:z.literal(names.at(-1)),启动方式:z.literal('两两重叠（含屏障等待，非真实时延）'),
      路数:z.literal(4),握手重叠毫秒:z.array(ms.positive()).length(2)})
  ])
}

/** 只运行原生队列合成库。与 W20 一样直接读取已安装的 Electron，避免缺件时下载。 */
async function diagnose(){
  assert.equal(process.argv.length,2)
  // 缺依赖也只走本入口的固定错误，避免模块加载器将本机路径写到终端。
  const {build}=await import('esbuild')
  const {z}=await import('zod')
  const sample=schema(z)
  const installed=dirname(createRequire(import.meta.url).resolve('electron'))
  const electron=join(installed,'dist',readFileSync(join(installed,'path.txt'),'utf8').trim())
  const {root,env,cleanup}=createTestDirectory('bandi-t06-',{alwaysIsolate:true})
  try{
    const outfile=join(root,'startup.cjs')
    await build({entryPoints:['tests/workspaceStartup.ts'],platform:'node',target:'node24',bundle:true,outfile,logLevel:'silent'})
    const result=spawnSync(electron,['--test','--test-reporter=spec',outfile],{
      cwd:root,encoding:'utf8',env:{...env,HOME:root,USERPROFILE:root,PATH:'',
        SystemRoot:process.env.SystemRoot,ELECTRON_RUN_AS_NODE:'1',FORCE_COLOR:'0'}})
    assert.equal(result.status,0)
    const {lines,total}=passedChecks(result.stdout)
    // 失败堆栈、原始终端输出与自定义协议内容都不得回显。所有检查通过后才交付整组匿名结果。
    const prefix='ℹ T06 '
    const samples=lines.filter(line=>line.startsWith(prefix)).map(line=>sample.parse(JSON.parse(line.slice(prefix.length))))
    assert.equal(total,names.length+1)
    assert.deepEqual(samples.map(row=>row.离线对照),names)
    assert.deepEqual(samples.map(row=>row.路数),[0,1,4,4,4,4,4,4,4])
    for(const row of samples)assert.equal(row.路数,row.各路.length)
    safeJson(samples)
    return samples
  }finally{cleanup()}
}

try{
  for(const sample of await diagnose())console.log(JSON.stringify(sample))
}catch{
  console.error('T06 离线启动诊断失败，请核对本地依赖、测试结果与临时目录。')
  process.exitCode=1
}
