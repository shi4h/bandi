import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join} from 'node:path'
import {checkReview,checkSelection,deskMaterial,materialProof,materialShots,reference} from './w20-desk-material.mjs'

const mode='desk-material',question='虚构题号 MAT-010203040506。例会计划在几月几日上线？'
const version='a'.repeat(64),text='计划 6 月 18 日上线，周三再核对准备情况。'
const location='第 3 段',name='周一例会.md'
const selection={name,version:version.slice(0,10),parts:['例会记录','讨论上线时间。',text],count:1,
  location,chosen:true,readable:true,unchanged:true}

/** 构造三次发送前核对的固定投影。仅验证本地页面读取和服务状态，不调用原生窗、引擎或浏览器。 */
function preview(phase){
  return {draft:question,message:question,recipient:'个人空间 · 资料 Bot · Codex',notice:'未发送',local:true,
    names:[name+' · '+location],counts:['#1',text.length+' 字'],
    explanation:'问题 '+question.length+' 字 · 资料 '+text.length+' 字 · 不含历史消息和记忆',
    items:['身份与目标','资料范围','记忆隔离','问答权限'],reasons:['当前账号、客户端版本与模型目标未核实',
      '尚未验证引擎只会收到本次选中的资料','尚未验证新会话能排除其他范围的摘要和已撤销记忆','尚未在同一配置下验证原生只读、审批和宿主限制'],
    delivery:0,sendDisabled:true,canVerify:true,blocked:phase===1,status:{state:phase===1?'blocked':'idle'}}
}

test('验证前、失败后和重开后都要核同一原文及可用资料，不可跳过明确失败',()=>{
  for(const phase of [0,1,2])checkReview(preview(phase),phase,question)
  checkSelection(selection,version)
  assert.throws(()=>checkReview(preview(0),1,question),/MATERIAL_STATE/)
  assert.throws(()=>checkReview(preview(1),2,question),/MATERIAL_STATE/)
  assert.throws(()=>checkReview(preview(0),3,question),/MATERIAL_STATE/)
})

for(const [label,edit] of [
  ['仅保留文字',{names:[]}],['选区已失效',{names:[name+' · 资料已变化，请重新选择']}],
  ['多余引用',{names:[name+' · '+location,'其他原件']}],['整份代替一段',{names:[name+' · 整个文件']}],
  ['选区字符数不符',{counts:['#1','0 字']}],['选段序号不符',{counts:['#2',text.length+' 字']}],
  ['问题保留但选段为空',{explanation:'资料 0 字'}],['草稿被改',{draft:question+'多余'}],
  ['核对消息被改',{message:'另一题'}],['错任职',{recipient:'另一执行者'}],['旧许可仍可见',{delivery:1}],
  ['发送已开放',{sendDisabled:false}],['本地验证入口丢失',{canVerify:false}],
  ['只列三项检查',{items:preview(0).items.slice(0,3)}],['有一项通过',{reasons:['当前配置已核实',...preview(0).reasons.slice(1)]}],
  ['没有服务回执',{status:null}],['伪造不可用提示',{status:{state:'ready'}}],['没有明确提示',{blocked:false}]
])test('缺引擎保稿核对拒绝'+label,()=>{
  assert.throws(()=>checkReview({...preview(1),...edit},1,question),/MATERIAL_/)
})

for(const [label,edit] of [
  ['同名替换',{version:'b'.repeat(10)}],['同段异文',{parts:[...selection.parts.slice(0,2),'改写']}],
  ['缺失段落',{parts:[]}],['另一个位置',{location:'第 2 段'}],['所选不可读',{readable:false}],
  ['仅展示无选中',{chosen:false}],['多项选中',{count:2}],['允许再次确认',{unchanged:false}]
])test('再次预览拒绝'+label,()=>{
  assert.throws(()=>checkSelection({...selection,...edit},version),/MATERIAL_/)
})

/** 仅向 SQLite 内存实例写入最小虚构表。通过测试替身强制忽略文件名，断言产品侧查询始终只读且无扩展能力。 */
async function memory(t){
  const {DatabaseSync}=await import('node:sqlite')
  const profile='示例资料根',database=join(profile,'bandi-p3-review.sqlite')
  const app={isPackaged:true,getPath:()=>profile}
  const args={profile,database,question,path:'虚构位置',version}
  let changed=''
  const builtin=process.getBuiltinModule
  /** 仅单测打开空白内存。每次调用重建本例，既不导入实际数据也不依赖工作区目录。 */
  class Local{
    constructor(path,flags){
      assert.equal(path,database)
      assert.deepEqual(flags,{readOnly:true,allowExtension:false})
      const db=new DatabaseSync(':memory:')
      db.exec("PRAGMA application_id=0x42445233; PRAGMA user_version=1;"+
        "CREATE TABLE scopes(id,kind); INSERT INTO scopes VALUES(1,'personal');"+
        "CREATE TABLE chats(scope,id,revision,bot,title,body); CREATE TABLE posts(scope,bot,permission,active);"+
        "INSERT INTO posts VALUES(1,3,1,1); CREATE TABLE sources(scope,chat,id,path,version,location,position)")
      // 生成原问答、任务、调用、许可计数所用的空表，不需要任何服务、迁移器、原生选择器或真实文件。
      for(const table of ['attempts','chat_history','local_tasks','task_runs','queue_attempts','queue_calls','auth_actions'])
        db.exec('CREATE TABLE '+table+'(id)')
      db.prepare("INSERT INTO chats VALUES(1,2,2,3,'主会话',?)").run(question)
      db.prepare("INSERT INTO sources VALUES(1,2,'原引用',?,?,?,0)").run(args.path,version,location)
      if(changed)db.exec(changed)
      return db
    }
  }
  // 原数据库模块的构造器在这里完全隔离。替换仅对本项测试生效，由测试框架在结束后立即恢复。
  t.mock.method(process,'getBuiltinModule',name=>name==='node:sqlite'?{DatabaseSync:Local}:builtin(name))
  return operation=>{
    changed=operation
    return reference({app},args)
  }
}

test('原聊天与物理选段的只读核验拒绝错位、改版、换源、续写和隐式受理',
  {skip:Number(process.versions.node.split('.')[0])<22},async t=>{
    const inspect=await memory(t),first=inspect()
    assert.equal(first,inspect())
    assert.match(first,/^[a-f0-9]{64}$/)
    // 原文相同也不能复用另一条引用或任职修订。程序侧只返回不可逆的同一性比对值。
    for(const edit of ["UPDATE sources SET id='重新选入'","UPDATE chats SET revision=3","UPDATE posts SET permission=2"])
      assert.notEqual(inspect(edit),first)
    for(const edit of ["DELETE FROM sources","UPDATE sources SET position=1","UPDATE sources SET chat=3",
      "UPDATE sources SET location='第 1 段'","UPDATE sources SET version='旧版本'","UPDATE sources SET path='其他位置'",
      "UPDATE chats SET body='另一份草稿'","UPDATE posts SET active=0","UPDATE scopes SET kind='project'",
      "INSERT INTO queue_calls VALUES(1)","INSERT INTO attempts VALUES(1)","INSERT INTO auth_actions VALUES(1)"])
      assert.throws(()=>inspect(edit),/MATERIAL_/)
  })

test('归档只认固定脱敏数据和三张图，不能冒称本人操作、补选、漏核或已有外发',()=>{
  const data={操作:'脚本代点',来源:'独立工作区入口',首启及重开无Git:true,原生角色:'desktext',双仓机会:0,系统选材:1,资料段数:1,本地核对:3,个人验证:1,验证不可用:true,
    四项未核实:true,原稿逐字相同:true,同一引用原件:true,原选段回查:2,重建控制器:true,原库复用:true,
    原资格复用:false,任务:0,受理:0,外发:0,主窗新增:0,
    截图:['T08-无引擎选区-1440.png','T08-验证拒绝保稿-1280.png','T08-原库选区回查-1024.png']}
  assert.deepEqual(materialShots[mode].split(' ').map(label=>label+'.png'),data.截图)
  assert.equal(materialProof(mode,data),true)
  assert.throws(()=>materialProof('desk-check',data))
  assert.throws(()=>materialProof(mode,{...data,原文:question}))
  for(const [key,value] of Object.entries(data)){
    const copy={...data}
    delete copy[key]
    assert.throws(()=>materialProof(mode,copy),/MATERIAL_PROOF/)
    const other=typeof value==='number'?value+1:typeof value==='boolean'?!value:'其他'
    assert.throws(()=>materialProof(mode,{...data,[key]:other}),/MATERIAL_PROOF/)
  }
})

test('其他场景在准备目录和启动程序前被拒绝',async()=>{
  let launches=0
  await assert.rejects(deskMaterial({mode:'desk-check',launch:()=>{launches++}}),/MATERIAL_MODE/)
  assert.equal(launches,0)
})
