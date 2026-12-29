import assert from 'node:assert/strict'
import {test} from 'node:test'
import {thirdProof,thirdShots} from './w20-third-proof.mjs'

// 完全独立的内存夹具。固定图名不从待测映射反推，既不读真实报告，也不访问本机目录或启动窗口。
const desktop='w20-desk-fail',brief='w20-brief-live'
const images={
  qisolate:['T08-原会话核对-1440.png','T08-拒绝沿用-1440.png','T08-切换仍隔离-1280.png','T08-重开仍隔离-1024.png'],
  [brief]:['T15-明选两项-1280.png','T15-单项待授权-1280.png','T15-返回原申请-1280.png'],
  [desktop]:['T05-附加条件-1440.png','T05-命令失败-1280.png','T05-无关任务完成-1024.png','T05-确认变更-1280.png']
}

/** 每次新建独立计量行，以不等字节数核对调用者是否看到了原行顺序，绝不作为真实计量归档。 */
function rows(count){
  return Array.from({length:count},(_,i)=>({用途:i===4?'ask':'verify',请求字节:300+i,响应字节:900+i,
    耗时毫秒:100+i,实报Token:70+i,费用:null}))
}

/** 按固定用途生成三种脱敏结构，故意保留项目计量与问答计量的差异，不共用待测映射。 */
function sample(mode){
  const 截图=[...images[mode]],meta={操作:'脚本代点',来源:'真实第三方 Codex'}
  if(mode==='qisolate')return {...meta,结果:{场景:'T08',要求系统隔离:true,强隔离已验证:false,普通四证:true,原会话保稿:true,
    受限草稿重开:true,切换引擎仍拒绝:true,实传:rows(4),受限验证:0,普通题外发:0,受理:0,重开新增计量:0,额外窗口:0,截图}}
  // 简报只收一笔项目提议，待批后独立拒绝，不能计入开发落盘或任务执行。
  if(mode===brief)return {...meta,范围:'虚构双仓固定表头',请求:1,开发用量:127,进度次数:3,响应字节:3400,
    请求字节:800,耗时毫秒:600,费用:null,额外窗口:0,截图,结果:{场景:'T15',明选项目:2,查询次数:[1,1,0],
      字段:['待决定数','等待方'],甲:'仅可见部分',甲待授权:1,甲等待方:'等我',乙待决定:0,丙未选:true,原步骤一致:true,
      原申请一致:true,待批未执行:true,独立拒绝:1,任务尝试:1,开发结算:'已停止',写入:0,命令:0,复核:0,聊天新增:0,记忆新增:0}}
  // 命令明确失败，另一个无关任务仍可完成。没有开发耗时、费用、来源或复核计量字段。
  assert.equal(mode,desktop)
  return {开发用量:63,进度次数:1,响应字节:3200,操作:'脚本代点',开发:'测试失败',写入:1,命令启动:1,
    退出码:1,审批:2,已用额度:1,依赖复核:'已暂停',复核调用:0,无关任务:'已完成',等待名额:true,最终占用:0,自动补发:0,
    模拟事件:0,新增任职:1,新增目录:0,确认版本:2,旧许可复用:0,新版执行:0,截图,实传:rows(5)}
}

/** 单次只修改一份新回执，要求在传给公共计量前拒绝，不把任意值复制到错误信息。 */
function reject(mode,change){
  const data=sample(mode),seen=[]
  change(data)
  assert.throws(()=>thirdProof(mode,data,row=>seen.push(row)),{message:'第三候选的实传、用途或原窗证据不符'})
  assert.deepEqual(seen,[])
}

/** 将每个错误值分别应用于指定层，验证局部字段缺证不能被其他正确记录抵消。 */
function variants(mode,select,patch){
  for(const [name,value] of Object.entries(patch))reject(mode,data=>{select(data)[name]=value})
}

test('只登记三种真实用途且逐张固定顺序，预检和跨组套用不接受',()=>{
  assert.deepEqual(Object.keys(thirdShots).sort(),Object.keys(images).sort())
  assert.ok(Object.isFrozen(thirdShots))
  for(const [mode,files] of Object.entries(images)){
    assert.deepEqual(thirdShots[mode].split(' ').map(file=>file+'.png'),files)
    for(const other of Object.keys(images))if(other!==mode)assert.throws(()=>thirdProof(mode,sample(other),()=>{}))
  }
  for(const mode of ['qisolate-local','w20-preflight-fail','w20-preflight-brief','w20-late','constructor',['qisolate']])
    assert.throws(()=>thirdProof(mode,sample('qisolate'),()=>{}))
})

for(const mode of Object.keys(images)){
  test(mode+' 只把本组完整收发计量交给上级，不补造或合并其他阶段',()=>{
    const data=sample(mode),seen=[]
    thirdProof(mode,data,row=>seen.push(row))
    const expected=mode===brief?[{请求字节:800,响应字节:3400,耗时毫秒:600,实报Token:127,费用:null}]:rows(mode===desktop?5:4)
    assert.deepEqual(seen,expected)
    assert.deepEqual(data,sample(mode))
    assert.throws(()=>thirdProof(mode,data,()=>{throw Error('上级计量未核实')}),/上级计量未核实/)
  })

  test(mode+' 全部键必需，拒绝附带原文、同名截图替换与目录片段',()=>{
    const top=data=>data,inner=data=>data.结果
    for(const select of mode===desktop?[top]:[top,inner]){
      for(const key of Object.keys(select(sample(mode))))reject(mode,data=>{delete select(data)[key]})
      variants(mode,select,{附带原文:'虚构私密字段'})
    }
    const shots=data=>mode==='qisolate'?data.结果.截图:data.截图
    reject(mode,data=>shots(data).reverse())
    reject(mode,data=>shots(data).pop())
    reject(mode,data=>{shots(data)[1]=shots(data)[0]})
    reject(mode,data=>{shots(data)[0]='../'+shots(data)[0]})
    variants(mode,top,{操作:'本人操作',来源:'本机合成提议'})
  })
}

test('系统隔离缺证时不得发送或复用，额外验证和重开补发各自阻断',()=>{
  variants('qisolate',data=>data.结果,{场景:'T15',要求系统隔离:false,强隔离已验证:true,普通四证:false,原会话保稿:false,
    受限草稿重开:false,切换引擎仍拒绝:false,受限验证:1,普通题外发:1,受理:1,重开新增计量:1,额外窗口:1})
})

test('简报不扩大可见范围，不能多查、替原申请批准或执行，费用未知',()=>{
  variants(brief,data=>data,{范围:'任意项目',请求:2,额外窗口:1,请求字节:65537,耗时毫秒:100,费用:0})
  variants(brief,data=>data.结果,{场景:'T08',明选项目:3,查询次数:[1,1,1],字段:['待决定数','等待方','影响'],甲:'全部可见',
    甲待授权:0,甲等待方:'等同事',乙待决定:1,丙未选:false,原步骤一致:false,原申请一致:false,待批未执行:false,
    独立拒绝:true,任务尝试:2,开发结算:'已完成',写入:1,命令:1,复核:1,聊天新增:1,记忆新增:1})
})

test('原开发命令失败后只能暂停依赖复核，独立任务结算不代表旧许可或新版已启动',()=>{
  variants(desktop,data=>data,{开发:'已完成',写入:0,命令启动:2,退出码:0,审批:1,已用额度:2,依赖复核:'已完成',复核调用:1,
    无关任务:'等待',等待名额:1,最终占用:1,自动补发:1,模拟事件:1,新增任职:0,新增目录:1,确认版本:1,旧许可复用:1,
    新版执行:1,费用:null,复核用量:[]})
})

test('项目开发只接受正整数用量与可成立的进度字节，最多 32 次且不得伪造完成计量',()=>{
  for(const mode of [brief,desktop]){
    for(const n of [true,0,null,0.5,Number.MAX_SAFE_INTEGER+1])
      variants(mode,data=>data,{开发用量:n,进度次数:n,响应字节:n})
    variants(mode,data=>data,{进度次数:33,响应字节:4194305})
    reject(mode,data=>{data.响应字节=1;data.进度次数=2})
  }
})

test('每笔个人实传职责唯一，四验和一答均逐笔核对原始计量与完整键集',()=>{
  for(const mode of ['qisolate',desktop]){
    const list=data=>(data.结果??data).实传
    reject(mode,data=>list(data).pop())
    reject(mode,data=>list(data).push(rows(5)[4]))
    for(const [index,row] of list(sample(mode)).entries()){
      const select=data=>list(data)[index]
      for(const key of Object.keys(row))reject(mode,data=>{delete select(data)[key]})
      variants(mode,select,{用途:index===4?'verify':'ask',请求字节:0,响应字节:0,耗时毫秒:-1,费用:0,
        附加项:'虚构正文',实报Token:null})
      for(const value of [false,-1,1.2,0,Number.MAX_SAFE_INTEGER+1])variants(mode,select,{实报Token:value})
    }
  }
})
