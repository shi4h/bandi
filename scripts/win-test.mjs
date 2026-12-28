import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {checkStage,packLocalQueue} from './win-portable.mjs'
import {record,safeJson} from './win-report.mjs'
import {testArea} from './win-test-area.mjs'

test('测试样本只能由创建者释放，同名替换或自定目录均不允许',t=>{
  let dispose
  const owner={after:fn=>{dispose=fn}}
  assert.throws(()=>testArea(owner,'../已有位置'),/用途/)
  const {root}=testArea(owner,'win-report'),other=testArea(t,'win-report')
  // 两个位置均由本例刚刚创建。暂借第二个样本存放原件，验证首个释放方法不会删除同名替代目录。
  const original=join(other.root,'本轮原件')
  renameSync(root,original)
  mkdirSync(root)
  try {
    assert.throws(dispose,/位置变化/)
    assert.ok(existsSync(root)&&existsSync(original))
  } finally {
    // 仅撤下本例新建的空占位，恢复首次身份后再释放本例根目录。
    rmdirSync(root)
    renameSync(original,root)
    dispose()
  }
  assert.ok(!existsSync(root)&&existsSync(other.root))
})

/** 给用例 t 建立独有的空目录模拟文件包边界，测试结束后按原件身份释放。不引入安装程序、客户端或 SQLite，也不依赖仓库已有构建。 */
function stage(t) {
  const {root}=testArea(t,'org')
  const profile=join(root,'profile'),sample=join(root,'商城研发'),folder=join(root,'app')
  for(const dir of [profile,sample,join(folder,'ui','assets')])mkdirSync(dir,{recursive:true})
  return {root,profile,sample,folder}
}

const windows={skip:process.platform!=='win32'}
test('只接受本轮根内的新建空目录且不得开启队列或工具搜索',windows,t=>{
  const current=stage(t)
  checkStage(current)
  // 即使都是新建目录，也不能把第二份夹具的任一部分接入当前试验。
  const other=stage(t)
  for(const key of ['profile','sample','folder'])assert.throws(()=>checkStage({...current,[key]:other[key]}))
  for(const key of ['queue','git'])assert.throws(()=>checkStage({...current,[key]:true}))
  // 双回报只能用独立模拟端，不能用普通包、带检出的文件包或审批包替代。
  const trial={...current,queue:true,database:join(current.profile,'bandi-p2.sqlite')}
  for(const change of [{queue:false},{paths:{}},{database:join(current.profile,'bandi-p3-auth.sqlite')}])
    assert.throws(()=>packLocalQueue({...trial,...change}),/独立模拟队列包/)
})

test('目标目录出现内容后停止，不创建程序、不清空或读写资料',windows,t=>{
  const current=stage(t)
  const marker=join(current.profile,'本轮占位')
  writeFileSync(marker,'虚构占位')
  assert.throws(()=>checkStage(current),/空资料目录/)
  assert.equal(readFileSync(marker,'utf8'),'虚构占位')
  assert.ok(!readdirSync(current.root).includes('Bandi'))
})

test('允许版本、统计和虚构截图名，拒绝路径、标识、终端回显及认证字段',()=>{
  const normal={系统:'Windows 11',版本:'0.1.0',CPU百分比:0.01,截图:['普通包-中文草稿-1024.png']}
  assert.deepEqual(JSON.parse(safeJson(normal)),normal)
  // 脱敏错误不能把触发拒绝的原文带入堆栈或公开记录。
  for(const value of ['C:\\虚构目录','D:/新建','\\\\虚构\\共享','file:///临时','https://example.invalid',
    'bandi-org-TEST00','00000000-0000-4000-8000-000000000000','FILE>echo','Bearer 虚构','api_key','sessionId'])
    assert.throws(()=>safeJson({不应归档:value}),{message:'预检记录含有不可归档的信息'})
})

test('截图名称只取固定清单，遇到夹带文件或路径时不得写入半份结果',t=>{
  const {root:output}=testArea(t,'win-report')
  const group=name=>({三档:[{宽度:1440,截图:[name]}]})
  const report={普通包:group('../本轮包体.exe'),独立文件包:group('无工具-便携包终端-1440.png')}
  assert.throws(()=>record(report,output,false),/截图清单不匹配/)
  assert.deepEqual(readdirSync(output),[])
})
