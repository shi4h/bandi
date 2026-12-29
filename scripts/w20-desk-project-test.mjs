import assert from 'node:assert/strict'
import {existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,
  symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {test} from 'node:test'
import {after,prior} from './auth-proof.mjs'
import {bindOriginals} from './w20-desk-project.mjs'
import {bindWritten} from './w20-project-originals.mjs'

const fields='姓名,房间,电话\n',example=fields+'小禾,,示例号码\n'

/** 只在本例根下核实普通原件。物理文件号、卷号和创建时间留在内存，失败不输出本机路径和身份。 */
function stamp(path,folder=false) {
  const data=lstatSync(path,{bigint:true})
  assert.ok(data.ino>0n&&realpathSync.native(path)===path&&(folder?data.isDirectory():data.isFile()))
  return [data.dev,data.ino,data.birthtimeNs].join('/')
}

/** 每次调用都新建一套双仓原件，与客户端、安装目录和已登记工作区无关。清理先确认仍拥有独占的原始根。 */
function fixture(t) {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-org-'))
  const original=stamp(root,true)
  assert.ok(parent===tmpdir()&&dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  t.after(()=>{
    assert.ok(dirname(root)===parent&&stamp(root,true)===original)
    rmSync(root,{recursive:true})
  })
  const profile=join(root,'profile'),home=join(root,'商城研发'),front=join(home,'前端'),service=join(home,'服务')
  for(const dir of [profile,home,front,service])mkdirSync(dir)
  // 不调用建仓或安装驱动，只复用本版模板原文。父根、双仓和所有反例文件均属于本例。
  const template=join(front,'导出模板.csv'),agreement=join(service,'字段约定.csv'),extra=join(front,'空房间号用例.csv')
  writeFileSync(template,prior,{flag:'wx'})
  writeFileSync(agreement,fields,{flag:'wx'})
  const scope={freshDesk:true,root,profile,paths:{template,agreement}}
  return {root,home,profile,front,service,template,agreement,extra,scope}
}

/** 只在独占测试中原位写入规定后态，模拟本人已获准写入后的文件事实，不创建审批、执行或交付回执。 */
function written(t) {
  const data=fixture(t),files=bindOriginals(data.scope)
  const original=stamp(data.template)
  writeFileSync(data.template,after)
  assert.ok(stamp(data.template)===original)
  files.check(true)
  return {...data,...files}
}

test('首态、写后和手动补样按顺序核对，补样仅写一次且不覆盖模板、备注及约定',t=>{
  const {scope,template,agreement,extra}=fixture(t)
  const files=bindOriginals(scope)
  files.check()
  assert.throws(()=>files.check(true))
  assert.throws(files.provide)
  assert.ok(!existsSync(extra))
  // 正确的后态只是允许手动补样。仅检查或重复核对不能代写第三个文件。
  writeFileSync(template,after)
  assert.throws(()=>files.check())
  files.check(true)
  assert.ok(!existsSync(extra))
  files.provide()
  const original=stamp(extra)
  files.check(true)
  assert.throws(files.provide)
  assert.ok(stamp(extra)===original&&lstatSync(extra).nlink===1&&readFileSync(extra,'utf8')===example)
  assert.ok(readFileSync(template,'utf8')===after&&readFileSync(agreement,'utf8')===fields)
})

test('拒绝旧工作区标记、错误的入口目录及引向其他文件的初始路径',t=>{
  const {scope,root,template,extra}=fixture(t)
  const other=join(root,'另一模板.csv')
  writeFileSync(other,prior,{flag:'wx'})
  for(const changed of [{freshDesk:false},{freshDesk:1},{profile:root},{root:scope.profile},
    {paths:{...scope.paths,template:other}},{paths:{...scope.paths,agreement:template}}])
    assert.throws(()=>bindOriginals({...scope,...changed}))
  assert.ok(!existsSync(extra)&&readFileSync(template,'utf8')===prior)
})

test('首次绑定后变动工作根、应用目录或首启标志，补样原位置仍有效也不再允许写入',t=>{
  for(const key of ['root','profile','freshDesk']){
    const data=written(t)
    data.scope[key]=key==='freshDesk'?false:data.front
    assert.throws(()=>data.check(true))
    assert.throws(data.provide)
    assert.ok(!existsSync(data.extra))
  }
})

for(const [field,title] of [['template','模板'],['agreement','约定']]){
  test(title+' 内容不全、等字节篡改、追加及首启误用写后态均不得成为基准',t=>{
    const data=fixture(t),path=data[field],original=field==='template'?prior:fields
    const altered=original.replace('姓名','名称')
    assert.equal(Buffer.byteLength(altered),Buffer.byteLength(original))
    for(const text of [original.slice(0,-1),altered,original+'备注\n',after]){
      writeFileSync(path,text)
      assert.throws(()=>bindOriginals(data.scope))
    }
    assert.ok(!existsSync(data.extra))
  })

  test(title+' 首启或补样前出现硬链接均拒绝，不写额外文件',t=>{
    const first=fixture(t),later=written(t)
    linkSync(first[field],join(first.root,'初始副本.csv'))
    assert.throws(()=>bindOriginals(first.scope))
    linkSync(later[field],join(later.root,'后态副本.csv'))
    assert.throws(()=>later.check(true))
    assert.throws(later.provide)
    assert.ok(!existsSync(first.extra)&&!existsSync(later.extra))
  })

  test(title+' 同名同内容换件和原位改字均不沿用首次绑定',t=>{
    const data=written(t),path=data[field],original=field==='template'?after:fields
    writeFileSync(path,original.replace(field==='template'?'用户备注':'姓名',field==='template'?'其他备注':'名称'))
    assert.throws(data.provide)
    // 原件改回正确内容后，再以相同内容另建一件。必须核对物理身份，不能只检查文本摘要。
    writeFileSync(path,original)
    data.check(true)
    renameSync(path,path+'.原件')
    writeFileSync(path,original,{flag:'wx'})
    assert.throws(()=>data.check(true))
    assert.throws(data.provide)
    assert.ok(!existsSync(data.extra))
  })

  test(title+' 原件改名后即使入口参数跟着改，也不能把原许可移到新位置',t=>{
    const data=written(t),moved=join(data.root,'改名原件.csv')
    renameSync(data[field],moved)
    data.scope.paths[field]=moved
    assert.throws(()=>data.check(true))
    assert.throws(data.provide)
    assert.ok(!existsSync(data.extra))
  })

  test(title+' 仅替换入口路径清单也须拒绝，即使原文件仍可读',t=>{
    const data=written(t)
    data.scope.paths={...data.scope.paths,[field]:join(data.root,'未核准.csv')}
    assert.throws(()=>data.check(true))
    assert.throws(data.provide)
    assert.ok(!existsSync(data.extra))
  })
}

for(const [key,title] of [['profile','工作区'],['home','父目录'],['front','前端仓'],['service','服务仓']]){
  test(title+' 另建同名目录后搬回原子项仍拒绝补样',t=>{
    const data=written(t),folder=data[key],moved=join(data.root,'原目录')
    const items={profile:[],home:['前端','服务'],front:['导出模板.csv'],service:['字段约定.csv']}
    renameSync(folder,moved)
    mkdirSync(folder)
    for(const name of items[key])renameSync(join(moved,name),join(folder,name))
    assert.throws(()=>data.check(true))
    assert.throws(data.provide)
    assert.ok(!existsSync(data.extra))
  })
}

test('前端仓改名后以目录联接指回同一原仓，原授权不能跟随',t=>{
  const data=written(t),moved=join(data.root,'本例原仓')
  renameSync(data.front,moved)
  // 联接的两端都在本例独占根内，不访问任何真实目录。
  symlinkSync(moved,data.front,process.platform==='win32'?'junction':'dir')
  assert.throws(()=>data.check(true))
  assert.throws(data.provide)
  assert.ok(!existsSync(join(moved,basename(data.extra))))
})

test('补样目标首启已存在或核实后抢先出现时，拒绝覆盖、复用及删除',t=>{
  const existing=fixture(t),late=written(t)
  writeFileSync(existing.extra,example,{flag:'wx'})
  assert.throws(()=>bindOriginals(existing.scope))
  const untouched='本人另存的虚构样本'
  writeFileSync(late.extra,untouched,{flag:'wx'})
  const original=stamp(late.extra)
  assert.throws(late.provide)
  assert.ok(stamp(late.extra)===original&&readFileSync(late.extra,'utf8')===untouched)
  assert.ok(readFileSync(existing.extra,'utf8')===example)
})

test('占用补样位置的硬链接和目录联接均不能被当作待创建的新文件',t=>{
  const linked=written(t),folder=written(t)
  const owner=join(linked.root,'仅本例样本.csv'),target=join(folder.root,'备用目录')
  writeFileSync(owner,example,{flag:'wx'})
  linkSync(owner,linked.extra)
  mkdirSync(target)
  symlinkSync(target,folder.extra,process.platform==='win32'?'junction':'dir')
  // 两种占位都保留原状，绝不绕过独占创建去打开已有目标进行覆盖。
  assert.throws(linked.provide)
  assert.throws(folder.provide)
  assert.ok(lstatSync(owner).nlink===2&&readFileSync(owner,'utf8')===example)
  assert.ok(lstatSync(folder.extra).isSymbolicLink()&&lstatSync(target).isDirectory())
})

for(const mode of ['修改正文','同名替换','硬链接','移走']){
  test('补样成功后'+mode+'，复核不得继续或重新造样',t=>{
    const data=written(t),path=data.extra,saved=join(data.root,'备份样例.csv')
    data.provide()
    if(mode==='修改正文')writeFileSync(path,example.replace('小禾','小林'))
    if(mode==='硬链接')linkSync(path,saved)
    if(mode==='移走'||mode==='同名替换')renameSync(path,saved)
    if(mode==='同名替换')writeFileSync(path,example,{flag:'wx'})
    assert.throws(()=>data.check(true))
    assert.throws(data.provide)
    assert.equal(existsSync(path),mode!=='移走')
  })
}

test('首启的写后标志必须是布尔值，补样成功后不能将模板回滚冒充待执行版本',t=>{
  const data=written(t)
  for(const value of ['false','true',1,{},null])assert.throws(()=>data.check(value))
  data.provide()
  writeFileSync(data.template,prior)
  assert.throws(()=>data.check())
  assert.throws(()=>data.check(true))
})

/** 只构造独立手动驱动的后态原件。交付库位置仅用本轮独占空文件核对物理身份，绝不打开 SQLite 或伪造服务回执。 */
function settled(t) {
  const data=fixture(t)
  const database=join(data.profile,'bandi-p3-review.sqlite')
  writeFileSync(database,'',{flag:'wx'})
  writeFileSync(data.template,after)
  const {root,profile,scope:{paths}}=data
  return {...data,ui:{root,profile,paths,database,projectDelivery:true},database}
}

test('独立后态绑定只接纳专用位置，既不能用首态进入，也不能代替首启确认',t=>{
  const data=settled(t),{ui,scope,extra}=data
  assert.throws(()=>bindOriginals(ui))
  assert.throws(()=>bindOriginals(scope))
  assert.throws(()=>bindWritten({...ui,projectDelivery:false}))
  assert.throws(()=>bindWritten({...ui,database:join(ui.profile,'bandi-p3-auth.sqlite')}))
  writeFileSync(data.template,prior)
  assert.throws(()=>bindWritten(ui))
  assert.ok(!existsSync(extra))
})

test('独立后态核对允许原库在位变化，等待期间不生成用例，补样只写一次且交接复查原件',t=>{
  const {ui,database,extra}=settled(t)
  const files=bindWritten(ui)
  // 仅改变占位文件长度，不要求真实数据库在审批与补测期间保持字节不变。
  writeFileSync(database,'仅测试原件身份')
  files.check()
  assert.ok(!existsSync(extra))
  files.provide()
  files.check()
  assert.ok(readFileSync(extra,'utf8')===example)
  assert.throws(files.provide)
  renameSync(extra,extra+'.原件')
  writeFileSync(extra,example,{flag:'wx'})
  assert.throws(files.check)
})

for(const [key,name] of [['template','模板'],['agreement','约定'],['database','交付库']]){
  test('独立后态等待补样期间移动'+name+'并改写入口位置、增加硬链接或替换同名文件均拒绝',t=>{
    for(const mode of ['移动','硬链接','替换']){
      const data=settled(t),files=bindWritten(data.ui)
      const path=data[key],moved=join(data.root,'本例原件')
      if(mode==='硬链接')linkSync(path,moved)
      else renameSync(path,moved)
      // 仅移动的场景保持原件身份不变，模拟手动控制器参数被改成原件的新位置。
      if(mode==='移动'){
        if(key==='database')data.ui.database=moved
        else data.ui.paths[key]=moved
      }
      if(mode==='替换')writeFileSync(path,key==='template'?after:key==='agreement'?fields:'',{flag:'wx'})
      assert.throws(files.check)
      assert.throws(files.provide)
      assert.ok(!existsSync(data.extra))
    }
  })
}

test('旧手动交付未补样前拒绝占位文件，补样后复核前继续拒绝父目录替身和原文变更',t=>{
  const early=settled(t)
  writeFileSync(early.extra,example,{flag:'wx'})
  assert.throws(()=>bindWritten(early.ui))
  for(const mode of ['变更','目录替身']){
    const data=settled(t),files=bindWritten(data.ui)
    files.provide()
    if(mode==='变更')writeFileSync(data.agreement,fields.replace('房间','电话'))
    else{
      // 原约定原样移回，但新建的服务目录不能沿用本次交接。
      const moved=join(data.root,'旧服务目录')
      renameSync(data.service,moved)
      mkdirSync(data.service)
      renameSync(join(moved,basename(data.agreement)),data.agreement)
    }
    assert.throws(files.check)
    assert.ok(readFileSync(data.extra,'utf8')===example)
  }
})
