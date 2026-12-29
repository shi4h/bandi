import test from 'node:test'
import assert from 'node:assert/strict'
import {appendFileSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {stamp} from '../scripts/native-project-check.mjs'
import {before,editRepository,patches} from '../scripts/native-edit-test.mjs'

/** 只为用例 t 分配全新的物理临时根。清理先核归属和目录身份，不枚举旧根，不接受命令行传入的路径。 */
function fresh(t) {
  const parent=realpathSync.native(tmpdir())
  const root=realpathSync.native(mkdtempSync(join(parent,'native-check-')))
  const key=stamp(root)
  t.after(()=>{
    assert.ok(dirname(root)===parent&&/^native-check-[A-Za-z0-9]{6}$/.test(basename(root))&&key===stamp(root))
    rmSync(root,{recursive:true})
  })
  return root
}

/** 构造本地虚构审批事实，和真实验收报告彻底分离。仅测试初始化、一次预定改动与复算入口，绝不连接模型或窗口。 */
function fixture(t,number=42) {
  const root=fresh(t)
  const state={许可框:1,许可点击:0,许可回执:1,修改回执:1,材料回执:1,审核通过:true,冷启一致:true,差异匹配:true}
  const sample=editRepository(root,number,state),file=join(sample.folder,'light.mjs')
  assert.equal(readFileSync(file,'utf8'),before+'\n')
  assert.equal(sample.verify(),false)
  // 先记录本例的合成点击事实，再写入这一个新文件。复算不能靠自己改成正确内容来通过。
  state.许可点击=1
  writeFileSync(file,sample.after+'\n')
  assert.equal(sample.verify(),true)
  const patch='@@ -1 +1 @@\n-'+before+'\n+'+sample.after+'\n'
  return {sample,file,state,root,patch}
}

for(const value of [10,99])test('负数、零与正数按已核字节复算，随后拒绝重复执行 '+value,t=>{
  const {sample,patch,file}=fixture(t,value)
  const key=stamp(file,true,true)
  const actual=sample.test(value===10?patch:patches(sample.after).at(-1).replaceAll('\n','\r\n'))
  assert.deepEqual(actual,{执行方:'脚本独立功能验证',运行时:'Node 24',实件全文一致:true,实际差异一致:true,
    负数:true,零值:true,正数:true,断言:3,模型命令审批:0,人工操作:0})
  assert.equal(stamp(file,true,true),key)
  assert.throws(()=>sample.test(patch),/EDIT_REUSE/)
})

test('题号加数只允许两位整数，拒绝传入字符串、越界值和小数',t=>{
  const root=fresh(t)
  for(const value of ['42','42;\n',9,100,10.5])assert.throws(()=>editRepository(root,value,{}),/EDIT_NUMBER/)
})

test('未经许可的目标文件即使完全正确也拒绝',t=>{
  const sample=editRepository(fresh(t),32,{许可点击:0})
  writeFileSync(join(sample.folder,'light.mjs'),sample.after+'\n')
  assert.throws(()=>sample.verify(),/EDIT_UNAPPROVED/)
})

test('未冷启、审批重复和审核未通过不得进入独立测试',t=>{
  for(const change of [{冷启一致:false},{许可点击:2},{审核通过:false}]) {
    const {sample,state,patch}=fixture(t)
    Object.assign(state,change)
    assert.throws(()=>sample.test(patch),/EDIT_RECEIPT/)
  }
})

test('批复中目标行不同或出现第二个补丁均不能复算',t=>{
  for(const extra of [false,true]) {
    const {sample,patch}=fixture(t)
    assert.throws(()=>sample.test(extra?patch+patch:patch.replace('+ 42;','+ 43;')),/EDIT_APPROVED_PATCH/)
  }
})

test('核准后同名换件、额外字节和额外文件均在子进程启动前拒绝',t=>{
  for(const mode of ['替换','附加','额外文件','硬链接']) {
    const {sample,file,root,patch}=fixture(t)
    if(mode==='替换') {
      renameSync(file,join(root,'被替换的虚构原件'))
      writeFileSync(file,sample.after+'\n',{flag:'wx'})
    } else if(mode==='硬链接')linkSync(file,join(root,'虚构副本'))
    else if(mode==='附加')appendFileSync(file,'// 多余的说明\n')
    else writeFileSync(join(sample.folder,'未许可的虚构文件'),'',{flag:'wx'})
    // 断言返回的是明确核对失败，并核对尚未创建任何执行目录。
    assert.throws(()=>sample.test(patch),/EDIT_FILE_CHANGED|EDIT_EXTRA_FILE|PROJECT_IDENTITY/)
    assert.equal(existsSync(join(root,'单行独立验证')),false)
  }
})

test('新增检出规则或替换索引后禁止使用旧审批',t=>{
  for(const target of ['index','attributes']) {
    const {sample,patch}=fixture(t)
    if(target==='index')appendFileSync(join(sample.folder,'.git','index'),'x')
    else {
      // 空白模板通常不建 info。先在本例新仓创建缺失目录，再加入规则，确保断言针对前置检查而非夹具缺目录。
      const info=join(sample.folder,'.git','info')
      if(!existsSync(info))mkdirSync(info)
      stamp(info)
      writeFileSync(join(info,'attributes'),'light.mjs -diff\n',{flag:'wx'})
    }
    assert.throws(()=>sample.test(patch),/EDIT_GIT_CHANGED|EDIT_ADMIN_CHANGED/)
  }
})
