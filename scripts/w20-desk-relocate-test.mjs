import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {checkFailure,checkProject,deskRelocate,projectScope,relocateProof,relocateShots,reserve} from './w20-desk-relocate.mjs'
import {identity} from './w20-project-originals.mjs'

const mode='desk-relocate',stage='stage',file='周一例会.md'
const text='例会记录\n\n讨论上线时间。\n\n计划 6 月 18 日上线，周三再核对准备情况。'
const version='a'.repeat(64),warning='不可读，请核对位置、大小、编码或表格格式'
const status={detail:'第 3 段 · '+version.slice(0,10),name:file,warning,chip:file+' · '+warning,
  previewName:file,previewError:warning,previewVersion:version.slice(0,10),parts:0,selectable:0,confirmDisabled:true,
  reason:'资料已变化或不可读，请移除或重新选择',original:true,review:0,sendDisabled:true,session:{state:'idle'}}
const local={heading:'虚构灯会物料 · 资料 Bot · Codex',draft:'仅核对本项目的道具清单。',local:true,
  titles:['已确认的任职规则 · 0','已授权的目录索引 · 0'],attachments:0,excerpts:0,personal:false}

/** 每项只在新临时根造本机虚构目录。标记和库名都是空占位件，不运行控制器、SQLite 文件或程序。 */
function prepare(t){
  const parent=join(fs.realpathSync.native(tmpdir()),'bandi-w20-'+randomBytes(4).toString('hex'))
  fs.mkdirSync(parent)
  const output=join(parent,'shots')
  fs.mkdirSync(output)
  const environment={TEMP:parent,TMP:parent,TMPDIR:parent,BANDI_W20_CANDIDATE:'1',BANDI_WIN_ACCEPTANCE:stage}
  // 仅读写当前测试进程环境。退出后保留本例独占的样本，不遍历或清理其他资料。
  const previous=Object.keys(environment).map(k=>[k,process.env[k]])
  t.after(()=>{for(const [key,value] of previous)if(value===undefined)delete process.env[key];else process.env[key]=value})
  Object.assign(process.env,environment)
  assert.equal(tmpdir(),parent)
  return {mode,stage,output,parent}
}

/** 复现原控制器建库后固定绑定所需的文件形态，不授予任何窗口或外部服务能力。 */
function sample(t){
  const scope=prepare(t),bind=reserve(scope),{parent}=scope
  const root=fs.mkdtempSync(join(parent,'bandi-org-')),profile=join(root,'profile'),source=join(root,'虚构资料')
  const path=join(source,file),database=join(profile,'bandi-p3-review.sqlite')
  for(const folder of [profile,source,join(parent,'.w20-created')])fs.mkdirSync(folder)
  // 三件陪衬只具备预期文件名，不能打开或代替被选中的原件。空占位库不作为业务数据读取。
  for(const name of [database,join(parent,'workspace-w20.json'),...['周三评审.md','本周任务清单.xlsx','不可读.md'].map(n=>join(source,n))])
    fs.writeFileSync(name,'',{flag:'wx'})
  fs.writeFileSync(path,text,{flag:'wx'})
  return {...scope,bind,source,path,ui:{root,profile,database,git:true,acceptance:'desk',projectDelivery:false}}
}

test('不接受其他角色、已开工作区、重入及签发前替换父根',async t=>{
  const data=sample(t)
  let opened=false
  await assert.rejects(deskRelocate({...data,mode:'desk-material',launch:()=>{opened=true}}),/MATERIAL_MODE/)
  assert.equal(opened,false)
  assert.throws(()=>reserve(data),/MATERIAL_FRESH/)
  fs.renameSync(data.output,join(data.parent,'旧图'))
  fs.mkdirSync(data.output)
  assert.throws(()=>data.bind(data.ui),/MATERIAL_CHANGED/)
  assert.throws(()=>data.bind(data.ui),/MATERIAL_OCCUPIED/)
})

test('只移位本轮单一原件，原路径永久用于账本，不准重复移位或原处补同名',t=>{
  const {ui,bind,path,source}=sample(t),before=identity(path,true),guard=bind(ui)
  guard.check(ui)
  assert.equal(guard.path,path)
  assert.equal(guard.move(),1)
  assert.equal(fs.lstatSync(path,{throwIfNoEntry:false}),undefined)
  const folder=join(source,fs.readdirSync(source).find(name=>name.startsWith('移存-')))
  const [name]=fs.readdirSync(folder)
  assert.match(name,/^[a-f0-9]{48}\.md$/)
  assert.deepEqual(identity(join(folder,name),true),before)
  assert.equal(fs.readFileSync(join(folder,name),'utf8'),text)
  guard.check(ui)
  assert.throws(guard.move,/MATERIAL_REPEAT/)
  // 补造同内容的新文件也不能算旧源已经恢复，试验原件须保留在独占位置。
  fs.writeFileSync(path,text,{flag:'wx'})
  assert.throws(()=>guard.check(ui),/MATERIAL_CONTENTS/)
  assert.deepEqual(identity(join(folder,name),true),before)
})

for(const [label,change] of [
  ['引擎计量出现',({ui})=>fs.writeFileSync(join(ui.profile,'meter.jsonl'),'',{flag:'wx'})],
  ['工作区改为无工具',({ui})=>{ui.git=false}],
  ['切换入口',({ui})=>{ui.acceptance='desktext'}],
  ['出现双仓许可',({ui})=>{ui.projectDelivery=true}],
  ['打开项目管道',({ui})=>{ui.project={}}],
  ['原件外加硬链',({path,parent})=>fs.linkSync(path,join(parent,'副本'))],
  ['内容已变化',({path})=>fs.appendFileSync(path,'新段落')],
  ['同名换件',({path,parent})=>{fs.renameSync(path,join(parent,'第一件'));fs.writeFileSync(path,text,{flag:'wx'})}],
  ['替换资料根',({source,parent})=>{fs.renameSync(source,join(parent,'首个目录'));fs.mkdirSync(source)}],
  ['替换库占位',({ui,parent})=>{fs.renameSync(ui.database,join(parent,'首个占位'));fs.writeFileSync(ui.database,'',{flag:'wx'})}],
  ['多出同级文件',({source})=>fs.writeFileSync(join(source,'额外原件'),'',{flag:'wx'})]
])test('移位前立即阻断'+label+'且不重试',t=>{
  const data=sample(t),guard=data.bind(data.ui)
  change(data)
  assert.throws(guard.move)
  assert.throws(guard.move,/MATERIAL_REPEAT/)
  assert.equal(fs.readdirSync(data.source).some(name=>name.startsWith('移存-')),false)
})

test('独占目标在终检时被占用，不覆盖、清理或另找位置',t=>{
  const {ui,path,bind}=sample(t),guard=bind(ui),original=identity(path,true)
  const stat=fs.lstatSync
  let taken
  // 精确模拟最后一次缺位检查前的同名出现。只在本次随机目录内放入本测试独占创建的占位件。
  const mock=t.mock.method(fs,'lstatSync',(name,options)=>{
    if(!taken&&/[\\/]移存-[a-zA-Z0-9]{6}[\\/][a-f0-9]{48}\.md$/.test(name)){
      taken=name
      fs.writeFileSync(name,'占用',{flag:'wx'})
    }
    return stat(name,options)
  })
  syncBuiltinESMExports()
  try{assert.throws(guard.move,/MATERIAL_COLLISION/)}
  finally{mock.mock.restore();syncBuiltinESMExports()}
  assert.equal(fs.readFileSync(taken,'utf8'),'占用')
  assert.deepEqual(identity(path,true),original)
  assert.throws(guard.move,/MATERIAL_REPEAT/)
})

test('失效必须同时保留位置、原稿、不可读预览和明确缺源回执，通用缺证不算',()=>{
  checkFailure(status,version)
  for(const edit of [{detail:'第 2 段 · '+version.slice(0,10)},{detail:'第 3 段'},{name:'同名替身'},
    {warning:''},{chip:file+' · 第 3 段'},{previewName:''},{previewError:''},{previewVersion:'旧版'},
    {parts:1},{selectable:1},{confirmDisabled:false},{original:false},{review:1},{reason:'验证不可用'},
    {sendDisabled:false},{session:{state:'blocked'}}])
    assert.throws(()=>checkFailure({...status,...edit},version),/MATERIAL_/)
  assert.throws(()=>checkFailure(status,'a'.repeat(10)),/MATERIAL_LOCATION/)
})

test('跨范围不能把没有输入或不同执行者当作隔离，任职无资料仍必须核对独立稿件',()=>{
  checkProject(local)
  for(const edit of [{heading:'资料 Bot'},{draft:''},{local:false},{titles:[]},{attachments:1},{excerpts:1},{personal:true}])
    assert.throws(()=>checkProject({...local,...edit}),/MATERIAL_/)
})

test('公共身份须同一人、不同任职、无目录与问答，仅使用内存库',
  {skip:Number(process.versions.node.split('.')[0])<22},async t=>{
    const {DatabaseSync}=await import('node:sqlite')
    const builtin=process.getBuiltinModule,profile='空白内存'
    const input={project:'甲',projectText:'甲的新稿',profile,database:join(profile,'bandi-p3-review.sqlite')}
    let edit=''
    /** 将应用的只读数据库构造器替换为内存正反例，校验打开参数，绝不读取磁盘数据库。 */
    class Memory{
      constructor(path,flags){
        assert.equal(path,input.database)
        assert.deepEqual(flags,{readOnly:true,allowExtension:false})
        const db=new DatabaseSync(':memory:')
        db.exec("PRAGMA application_id=0x42445233; PRAGMA user_version=1;"+
          "CREATE TABLE org_scopes(id,kind,name,leadId,leadRevision);INSERT INTO org_scopes VALUES(2,'project','甲',3,1);"+
          "CREATE TABLE org_posts(id,scope,active,botId,draft);INSERT INTO org_posts VALUES(3,2,1,'research','');"+
          "CREATE TABLE org_bots(id,name,home);INSERT INTO org_bots VALUES('research','资料 Bot',NULL);"+
          "CREATE TABLE org_lead_terms(scope,postId,leadRevision,endedAt,draft);INSERT INTO org_lead_terms VALUES(2,3,1,NULL,'甲的新稿');"+
          "CREATE TABLE chats(id,scope,bot,title);INSERT INTO chats VALUES(4,1,'research','主会话');"+
          "CREATE TABLE scopes(id,kind);INSERT INTO scopes VALUES(1,'personal');"+
          "CREATE TABLE sources(scope,chat);INSERT INTO sources VALUES(1,4)")
        for(const table of ['org_grants','org_resources','org_rules','organization_answers','plan_drafts','lead_tasks','queue_items'])
          db.exec('CREATE TABLE '+table+'(id)')
        if(edit)db.exec(edit)
        return db
      }
    }
    t.mock.method(process,'getBuiltinModule',name=>name==='node:sqlite'?{DatabaseSync:Memory}:builtin(name))
    const check=()=>projectScope({app:{isPackaged:true,getPath:()=>profile}},input)
    assert.equal(check(),true)
    // 旧任职、同名其他人、个人附件丢失及问答记录均需真实拒绝。
    for(edit of ["UPDATE org_lead_terms SET endedAt=1","UPDATE org_lead_terms SET draft=''","UPDATE chats SET bot='other'",
      "UPDATE org_bots SET home=1","UPDATE org_posts SET active=0","UPDATE org_posts SET draft='私聊'","DELETE FROM sources",
      "INSERT INTO organization_answers VALUES(1)","INSERT INTO org_grants VALUES(1)","INSERT INTO org_rules VALUES(1)",
      "INSERT INTO lead_tasks VALUES(1)","INSERT INTO queue_items VALUES(1)"])assert.throws(check,/MATERIAL_/)
  })

test('独立登记只收三张定名图及全部零外发事实，不接收任意补充说明或原始字段',()=>{
  const data={操作:'脚本代点',来源:'独立工作区入口',原生角色:'desk',有Git:true,双仓绑定:0,系统选材:1,资料段数:1,
    同一公共身份:true,项目本地核对:1,项目带入附件:0,项目授权目录:0,项目任职规则:0,原选段回查:2,同一引用原件:true,
    移动原件:1,原位置失效:true,原段与版本保留:true,原预览不可读:true,核对已阻断:true,原稿逐字相同:true,
    任务:0,受理:0,外发:0,主窗新增:0,截图:['T08-移位前原段-1440.png','T08-项目无个人选材-1280.png','T08-移位后原位置-1024.png']}
  assert.deepEqual(relocateShots[mode].split(' ').map(label=>label+'.png'),data.截图)
  assert.equal(relocateProof(mode,data),true)
  assert.throws(()=>relocateProof('desk-material',data))
  assert.throws(()=>relocateProof(mode,{...data,原题:text}))
  for(const [key,value] of Object.entries(data)){
    const missing={...data}
    delete missing[key]
    assert.throws(()=>relocateProof(mode,missing))
    const invalid=typeof value==='number'?value+1:typeof value==='boolean'?!value:'其他'
    assert.throws(()=>relocateProof(mode,{...data,[key]:invalid}))
  }
})
