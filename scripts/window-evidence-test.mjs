import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import test from 'node:test'
import {trialShots,windowEvidence} from './window-evidence.mjs'

test('交接服务分流后仍能观察原生撤权、真实 Git 和工作台答复，不落盘或启动服务',async()=>{
  // 仅运行截图反例时无需加载组织演练和 Electron 依赖，构建观察由本例独立完成。
  const {build}=await import('esbuild')
  const {closeWitness}=await import('./review-close.mjs')
  // 在实际服务入口上触发观察插件的唯一性检查。只测模拟表达式无法发现项目交接改变真实分支。
  const result=await build({entryPoints:['desktop/service.ts'],bundle:true,platform:'node',target:'node24',
    external:['electron','node-pty'],write:false,logLevel:'silent',plugins:[closeWitness()]})
  assert.equal(result.outputFiles.length,1)
})

/** 用本进程独有的空目录代替验收目录。即使归档保护失效，反例也只能触及刚写入的虚构文件。 */
function isolated(run) {
  const before=process.cwd(),root=mkdtempSync(join(tmpdir(),'bandi-proof-test-'))
  const dest=join(root,'docs','evidence','p3-review')
  mkdirSync(dest,{recursive:true})
  process.chdir(root)
  try {run(dest)} finally {
    process.chdir(before)
    // 测试生成的三种固定名逐个释放。目录出现额外文件就让测试失败，不能递归删除未知内容。
    for(const name of ['版本与交付.json','变化与重开.json','复核-1024.png']) {
      const file=join(dest,name)
      if(existsSync(file))unlinkSync(file)
    }
    for(const path of [dest,join(root,'docs','evidence'),join(root,'docs'),root])rmdirSync(path)
  }
}

/** 仅构造截图头以验证格式与尺寸边界。此样本没有页面内容，不得用来填充真实验收。 */
function picture(output) {
  const data=Buffer.alloc(24)
  data.write('89504e470d0a1a0a','hex')
  data.writeUInt32BE(1024,16)
  data.writeUInt32BE(900,20)
  writeFileSync(join(output,'复核-1024.png'),data,{flag:'wx'})
  return [{宽度:1024,截图:['复核-1024.png']}]
}

test('实窗截图经原件与副本核对后只释放临时原件，不删除目标',()=>isolated(dest=>{
  const run=trialShots(),names=picture(run.output)[0].截图
  // 清理不能自行把当前文件认作核验基准。第一次核验由发布者在复制前主动发起。
  assert.throws(()=>run.release(names))
  const hashes=run.verify(names)
  const file=join(dest,names[0]),original=readFileSync(join(run.output,names[0]))
  writeFileSync(file,original,{flag:'wx'})
  // 此时临时目标尚无报告，仅含本次复制的同一份占位图。
  const copied=run.verify(names,dest)
  run.release(names)
  assert.equal(existsSync(run.output),false)
  assert.deepEqual(readFileSync(file),original)
  // 归档的逐图值应为首次原图的完整字节摘要，并在原件释放后仍可用于离线复核。
  assert.deepEqual(hashes,{[names[0]]:createHash('sha256').update(original).digest('hex')})
  assert.deepEqual(copied,hashes)
}))

test('实窗截图同名等长替换时，即使副本和原件相同也不能换掉首次核对结果',()=>isolated(dest=>{
  const run=trialShots(),names=picture(run.output)[0].截图
  const source=join(run.output,names[0]),target=join(dest,names[0])
  const original=readFileSync(source),changed=Buffer.from(original)
  // 仅改占位区字节，原有 PNG 标记和宽高仍能通过尺寸校验。
  changed[12]=1
  run.verify(names)
  writeFileSync(target,changed,{flag:'wx'})
  try {
    assert.throws(()=>run.verify(names,dest),/截图内容/)
    // 若只比较两份当前文件会漏掉同步变化，必须和复制前独立保存的摘要比较。
    writeFileSync(source,changed)
    assert.throws(()=>run.verify(names,dest),/截图内容/)
    assert.throws(()=>run.release(names),/截图内容/)
    assert.deepEqual(readFileSync(source),changed)
  } finally {
    // 还原本例占位后仍可按首次核验值释放临时目录。目标副本不得被改写。
    writeFileSync(source,original)
    run.release(names)
  }
  assert.deepEqual(readFileSync(target),changed)
}))

test('实窗截图不能在复制后才建立基准，临时区也不能冒充独立目标',()=>isolated(dest=>{
  const run=trialShots(),names=picture(run.output)[0].截图
  picture(dest)
  try {
    // 目标已写好才核对时没有独立的复制前证据。失败后不能偷偷取得释放资格。
    assert.throws(()=>run.verify(names,dest),/首次/)
    assert.throws(()=>run.release(names))
    run.verify(names)
    assert.throws(()=>run.verify(names,run.output),/目标/)
  } finally {
    run.verify(names)
    run.release(names)
  }
}))

test('实窗截图出现额外文件时禁止发布或清理，错误也不带出陌生文件名',()=>isolated(dest=>{
  const run=trialShots(),names=picture(run.output)[0].截图
  picture(dest)
  run.verify(names)
  // 只留本次占位，验证发布端在报告写入前必须恰好只有已核实的截图。
  const unknown='虚构未登记内容.txt'
  /** 依次模拟源与目标的未知文件，避免某一处失败掩盖另一处允许的行为。 */
  function extraFile(folder){
    const extra=join(folder,unknown)
    writeFileSync(extra,'占位',{flag:'wx'})
    try {
      assert.throws(()=>run.verify(names,dest),error=>!error.message.includes(unknown))
      if(folder===run.output)assert.throws(()=>run.release(names))
      assert.equal(readFileSync(extra,'utf8'),'占位')
      assert.ok(existsSync(join(run.output,names[0])))
    } finally {
      // 仅撤下刚构造的额外文件，两份图继续由各自创建方管理。
      unlinkSync(extra)
    }
  }
  try {extraFile(dest);extraFile(run.output)} finally {run.release(names)}
}))

test('实窗截图目录换成同名同内容的新目录后不得核验或释放',()=>isolated(dest=>{
  const run=trialShots(),names=picture(run.output)[0].截图
  run.verify(names)
  // 只在本次分配的两个临时区域之间移动本例占位目录，排除重定向或脱离临时根的位置。
  assert.equal(dirname(realpathSync.native(run.output)),realpathSync.native(tmpdir()))
  assert.equal(realpathSync.native(run.output),run.output)
  const original=join(realpathSync.native(dest),'原图')
  renameSync(run.output,original)
  mkdirSync(run.output)
  try {
    picture(run.output)
    assert.throws(()=>run.verify(names),/位置变化/)
    assert.throws(()=>run.release(names),/位置变化/)
    assert.deepEqual(readdirSync(run.output),names)
  } finally {
    // 仅撤下本例新建的同名占位并归还原目录，原件再由正常释放流程逐项核验。
    unlinkSync(join(run.output,names[0]))
    rmdirSync(run.output)
    renameSync(original,run.output)
    run.release(names)
  }
}))

test('实窗截图错宽、重复、夹带路径和空清单均不能作为发布或释放依据',()=>{
  const run=trialShots(),names=picture(run.output)[0].截图
  const file=join(run.output,names[0]),original=readFileSync(file)
  const wrong=Buffer.from(original)
  // 保留文件名和 PNG 标记，只改变物理宽度。核对必须读实际截图头。
  wrong.writeUInt32BE(1440,16)
  writeFileSync(file,wrong)
  assert.throws(()=>run.verify(names),/尺寸/)
  writeFileSync(file,original)
  // 失败的第一次检查不得冻结错误清单。随后的错误释放也必须保留已核实的原图。
  const invalid=[[],names.concat(names),['../复核-1024.png']]
  for(const list of invalid)assert.throws(()=>run.verify(list))
  run.verify(names)
  for(const list of invalid)assert.throws(()=>run.release(list))
  assert.deepEqual(readFileSync(file),original)
  run.release(names)
})

test('实窗截图末件变化时前件也必须保留，调用方缩短清单不能改写基准',()=>{
  const run=trialShots(),names=picture(run.output)[0].截图
  const first=join(run.output,names[0]),bytes=readFileSync(first)
  const last='双回报-预编辑-1024.png',file=join(run.output,last)
  writeFileSync(file,bytes,{flag:'wx'})
  names.push(last)
  run.verify(names)
  // 临时清单与原目录同步缺一件，简单比对当前文件集合无法识别，必须依赖首轮快照。
  names.pop()
  unlinkSync(file)
  assert.throws(()=>run.release(names),/截图内容/)
  assert.deepEqual(readFileSync(first),bytes)
  // 补回同名异图仍应整批拒绝，不能边检查边删除。恢复原件后才允许正常释放。
  names.push(last)
  const changed=Buffer.from(bytes)
  changed[12]=1
  writeFileSync(file,changed,{flag:'wx'})
  assert.throws(()=>run.release(names),/截图内容/)
  assert.deepEqual(readFileSync(first),bytes)
  writeFileSync(file,bytes)
  run.release(names)
  assert.equal(existsSync(run.output),false)
})

test('日常复跑验证当前临时截图，历史截图和报告逐字节保留',()=>isolated(dest=>{
  const record=join(dest,'版本与交付.json'),shot=join(dest,'复核-1024.png')
  writeFileSync(record,'原记录')
  writeFileSync(shot,'原图')
  const run=windowEvidence('版本与交付')
  const rows=picture(run.output)
  run.finish({样本:rows},rows)
  assert.equal(existsSync(run.output),false)
  assert.equal(readFileSync(record,'utf8'),'原记录')
  assert.equal(readFileSync(shot,'utf8'),'原图')
}))

test('只允许显式新增本轮证据，旧记录冲突时一张图也不能覆盖',()=>isolated(dest=>{
  const report=join(dest,'版本与交付.json')
  writeFileSync(report,'原记录')
  const run=windowEvidence('版本与交付',true)
  const rows=picture(run.output)
  assert.throws(()=>run.finish({样本:rows},rows),/已有/)
  assert.deepEqual(readdirSync(dest),['版本与交付.json'])
  assert.equal(readFileSync(report,'utf8'),'原记录')
  // 仅移除本次临时空仓的占位，确认没有历史记录时可首次归档当前报告与配套截图。
  unlinkSync(report)
  run.finish({样本:rows},rows)
  assert.deepEqual(JSON.parse(readFileSync(report,'utf8')),{样本:rows})
  assert.ok(existsSync(join(dest,'复核-1024.png')))
}))

test('错宽、复用、漏件和敏感字段一律拒绝，不能用旧图或空样本顶替',()=>isolated(dest=>{
  assert.throws(()=>windowEvidence('../旧目录'))
  const run=windowEvidence('变化与重开',true),rows=picture(run.output)
  const wrong={宽度:1440,截图:rows[0].截图}
  for(const invalid of [[wrong],rows.concat(rows),[],[{宽度:1024,截图:['../复核-1024.png']}]])
    assert.throws(()=>run.finish({样本:invalid},invalid))
  assert.throws(()=>run.finish({样本:rows,附加:'样本标记-不予收件'},rows))
  assert.deepEqual(readdirSync(dest),[])
  run.finish({样本:rows},rows)
  assert.equal(existsSync(run.output),false)
}))
