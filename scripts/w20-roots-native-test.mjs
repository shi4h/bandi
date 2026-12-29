import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,sep} from 'node:path'
import {test} from 'node:test'
import {nativeParents} from './w20-roots-native.mjs'

/** 每例新建独占根，不打开系统选框。联接目标也完全留在本批临时目录，清理前核对根身份。 */
function fixture(t){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-org-'))
  const owner=lstatSync(root,{bigint:true}),profile=join(root,'profile'),sample=join(root,'商城研发')
  t.after(()=>{
    const end=lstatSync(root,{bigint:true})
    assert.ok(end.dev===owner.dev&&end.ino===owner.ino&&end.birthtimeNs===owner.birthtimeNs&&realpathSync.native(root)===root)
    rmSync(root,{recursive:true})
  })
  mkdirSync(profile)
  mkdirSync(sample)
  const scope={root,profile,sample}
  return {...scope,allow:nativeParents(scope)}
}

test('手选原根和新增的内层仓目录，拒绝相邻同名前缀、回退、隐藏项、文件及越界联接',t=>{
  const {root,profile,sample,allow}=fixture(t)
  const repo=join(sample,'分区','虚构仓'),external=join(root,'商城研发副本')
  mkdirSync(repo,{recursive:true})
  mkdirSync(join(external,'仓'),{recursive:true})
  mkdirSync(join(repo,'.git'))
  mkdirSync(join(repo,'node_modules'))
  writeFileSync(join(repo,'说明.md'),'虚构说明',{flag:'wx'})
  symlinkSync(external,join(repo,'越界'),'junction')
  symlinkSync(repo,join(sample,'同根链接'),'junction')
  assert.ok(allow(sample)&&allow(repo))
  for(const path of [external,profile,root,repo+sep+'..',sample+sep+'..'+sep+'商城研发',join(repo,'说明.md'),
    join(repo,'.git'),join(repo,'node_modules'),join(repo,'越界','仓'),join(sample,'同根链接'),'','相对目录',null])
    assert.equal(allow(path),false)
})

test('原生选框等待期间父根被同名替换，即使原子目录原样搬回仍须拒绝',t=>{
  const {root,sample,allow}=fixture(t)
  const child=join(sample,'虚构仓'),previous=join(root,'原位置')
  mkdirSync(child)
  assert.equal(allow(child),true)
  renameSync(sample,previous)
  mkdirSync(sample)
  renameSync(join(previous,'虚构仓'),child)
  assert.ok(!allow(sample)&&!allow(child))
})

test('子进程临时目录已收至本轮根时接受父目录及内层仓，收至相邻目录时拒绝同一组路径',t=>{
  const {root,profile,sample}=fixture(t)
  const child=join(sample,'虚构仓')
  mkdirSync(child)
  // 单独的无窗口 Node 进程只取指定的临时路径，杜绝在父进程修改临时位置而干扰其他并行测试。
  const source=`
    import {nativeParents} from './scripts/w20-roots-native.mjs'
    const [root,profile,sample,child]=process.argv.slice(1)
    try{
      const allow=nativeParents({root,profile,sample})
      process.exitCode=allow(sample)&&allow(child)&&!allow(profile)?0:2
    }catch{process.exitCode=1}
  `
  for(const [temporary,status] of [[root,0],[profile,1]]){
    const got=spawnSync(process.execPath,['--input-type=module','-e',source,root,profile,sample,child],{
      cwd:new URL('../',import.meta.url),env:{TEMP:temporary,TMP:temporary,TMPDIR:temporary},windowsHide:true
    })
    assert.equal(got.status,status)
  }
})
