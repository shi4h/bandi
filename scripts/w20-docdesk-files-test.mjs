import assert from 'node:assert/strict'
import {linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {test} from 'node:test'
import {originals} from './w20-docdesk-files.mjs'
import {identity} from './w20-project-originals.mjs'

const original='旧虚构稿',changed='另一编辑者的虚构修改'

/** 仅在本例独立创建的临时目录里验证物理身份，不读取外部文件、表格或已登记的业务库。 */
function sample(t){
  const parent=tmpdir(),root=mkdtempSync(join(parent,'bandi-org-')),mark=identity(root)
  const input=join(root,'虚构资料'),output=join(root,'文档导出')
  t.after(()=>{
    assert.ok(realpathSync.native(root)===root&&dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
    assert.deepEqual(identity(root),mark)
    rmSync(root,{recursive:true})
  })
  // 原件解析由实际应用验证，本例只测试文件边界；这四件短文本不是业务样本或可用工作簿。
  mkdirSync(input)
  mkdirSync(output)
  for(const name of ['不可读.md','周一例会.md','周三评审.md','本周任务清单.xlsx'])
    writeFileSync(join(input,name),'独立测试占位',{flag:'wx'})
  return {root,input,output,target:join(output,'文档-v3.md')}
}

test('当批自定义文档保留第三、第五段，旧样本不改，不可复用或重复造样',t=>{
  const {root,input}=sample(t)
  const data=originals(root)
  assert.deepEqual(data.names,['飞舟周一.md','飞舟周三.md','本周任务清单.xlsx'])
  assert.ok(readFileSync(join(input,'飞舟周一.md'),'utf8').split('\n\n')[2].includes('6 月 18 日'))
  assert.ok(readFileSync(join(input,'飞舟周三.md'),'utf8').split('\n\n')[4].includes('6 月 20 日'))
  assert.equal(readFileSync(join(input,'周一例会.md'),'utf8'),'独立测试占位')
  assert.throws(()=>originals(root))
  data.check()
})

test('文件只能在预期阶段改动，覆盖前保持原件，成品按字节和物理身份固定',t=>{
  const {root,target}=sample(t),data=originals(root)
  assert.throws(()=>data.seed('其他旧稿'))
  assert.throws(()=>data.alter(changed))
  data.seed(original)
  const mark=identity(target,true)
  assert.throws(()=>data.seed(original))
  assert.throws(data.saved)
  data.alter(changed)
  assert.deepEqual(identity(target,true),mark)
  assert.equal(readFileSync(target,'utf8'),changed)
  assert.throws(()=>data.alter(changed))
  assert.throws(data.content)
  // 仅替代外部成品用于验证文件层。以上操作不能当作验收、写入或真实引擎调用。
  writeFileSync(target,'本例最终文件')
  data.saved()
  assert.equal(data.content(),'本例最终文件')
  writeFileSync(target,'本例篡改文件')
  assert.throws(data.content)
})

test('有旧稿、原件换件、同名目录重建或链接均拒绝，不向其他文件写入',t=>{
  const old=sample(t)
  writeFileSync(old.target,original,{flag:'wx'})
  assert.throws(()=>originals(old.root))
  for(const action of ['外链','换件','改目录','原件变更','意外文件']){
    const {root,input,output,target}=sample(t),data=originals(root)
    data.seed(original)
    if(action==='外链')linkSync(target,join(root,'副本.md'))
    if(action==='换件'){
      renameSync(target,join(root,'原稿.md'))
      writeFileSync(target,original,{flag:'wx'})
    }
    // 每轮只引入一项变化。即使文件名和字节相同，也不能沿用旧目录或旧原件的核验结果。
    if(action==='改目录'){
      renameSync(output,join(root,'原目录'))
      mkdirSync(output)
      writeFileSync(target,original,{flag:'wx'})
    }
    if(action==='原件变更')writeFileSync(join(input,data.names[0]),'新内容')
    if(action==='意外文件')writeFileSync(join(input,'额外.md'),'额外',{flag:'wx'})
    assert.throws(()=>data.alter(changed))
    assert.equal(readFileSync(target,'utf8'),original)
  }
})
