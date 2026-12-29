import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {transformSync} from 'esbuild'
import {briefProbe,countDeskRead} from './w20-brief-probe.mjs'
import {exerciseBrief,validAt,verifyCards,verifyVisit} from './w20-brief-live.mjs'

/** 用原主入口核对打包插入点，只在内存转译，不执行主进程、不改入口、不产生构建产物。 */
function instrument(options){
  let load
  const path=fileURLToPath(new URL('../desktop/main.ts',import.meta.url))
  briefProbe(options).setup({onLoad({filter},callback){assert.ok(filter.test(path));load=callback}})
  const {contents,loader}=load({path})
  assert.equal(loader,'ts')
  return contents
}

test('默认角色保持原观察点，只有显式构建才在原校验后同步计数',()=>{
  const normal=instrument(),observed=instrument({countDesk:true})
  assert.ok(!normal.includes('__T15_READS__'))
  const gate=observed.indexOf('if (__W20_COUNT_BRIEF__===true && globalThis.__T15_READS__ instanceof Map)')
  const start=observed.indexOf('const parsed=orgActions.safeParse(raw)')
  const send=observed.indexOf("const reply=await ask({op:'organization'")
  assert.ok(start>0&&gate>start&&send>gate)
  // 比较去掉计数以外的每一个字节，保证原处理和专门角色的迟到回报试验都未被替换。
  assert.equal(observed.slice(0,gate)+observed.slice(send),normal)
  assert.doesNotMatch(observed.slice(gate,send),/new Map|async|await|Promise|reply|writeFile|postMessage|requestId/)
  const compile=enabled=>transformSync(observed,{loader:'ts',define:{
    __W20_BRIEF__:'false',__W20_COUNT_BRIEF__:String(enabled)},minifySyntax:true}).code
  assert.doesNotMatch(compile(false),/__T15_READS__/)
  assert.match(compile(true),/__T15_READS__/)
})

test('只计取卡，不计返回复查、总览或任职。重复和额外项目均原样计数',()=>{
  const counts=new Map()
  for(const [op,kind] of [['inbox','read'],['brief','begin'],['brief','verify'],['brief','revoke'],['brief','locate'],['visit','read']])
    countDeskRead(counts,{op,command:{kind,scopeId:'丙'}})
  assert.equal(counts.size,0)
  // 即使受控调用对象拥有其他字段，统计也不触及其他内容，不依赖回包或页面参数。
  for(const scopeId of ['甲','乙','甲','丙']){
    const command=Object.freeze({kind:'read',scopeId,get proof(){throw Error('不得读取查看权')}})
    countDeskRead(counts,Object.freeze({op:'brief',command,get body(){throw Error('不得读取正文')}}))
  }
  assert.deepEqual([...counts],[['甲',2],['乙',1],['丙',1]])
})

test('拒绝缺少候选用途的调用，尚未开窗或核查任何工作区',async()=>{
  let calls=0
  const launch=()=>{calls++;throw Error('不应到达开窗方法')}
  await assert.rejects(exerciseBrief({stage:null,launch}),assert.AssertionError)
  assert.equal(calls,0)
})

/** 虚构卡面仅含本次选择的计数和等待方。把未选数据加入整行时，即使两个选中值未变也要拒绝。 */
function cards(){
  return [{name:'导出服务',badge:'仅可见部分',total:'可见范围内 1 项待决定（待授权 1）',wait:'代表事项　等我',
    open:1,decisions:0,text:'可见范围内 1 项待决定（待授权 1） 代表事项　等我 建议依据　等我优先'},
    {name:'乙排班组',badge:'完整可见',total:'0 项待决定',wait:'',open:0,decisions:0,text:'0 项待决定'}]
}

test('从简报离开项目再从总览进入时，只接受原申请和新窗口核对号',()=>{
  const first={approvalId:'00000000-0000-4000-8000-000000000001',stamp:'a'.repeat(64)}
  const current={...first,stamp:'b'.repeat(64)}
  assert.doesNotThrow(()=>verifyVisit(first,current))
  // 不重放任何真实申请或核对号。重提、旧印记和截断值都不能视为重返原件。
  for(const bad of [first,{...current,approvalId:'00000000-0000-4000-8000-000000000002'},
    {...current,approvalId:''},{...current,stamp:'x'.repeat(64)},{...current,stamp:current.stamp.slice(1)},
    {...current,decided:true},{approvalId:current.approvalId},null])assert.throws(()=>verifyVisit(first,bad),assert.AssertionError)
  assert.throws(()=>verifyVisit({...first,stamp:''},current),assert.AssertionError)
})

test('回原项目不延长申请期限，拒绝也必须在有效期内作出',()=>{
  const action={申请:'2026-01-01T10:00:00Z',有效至:'2026-01-01T10:10:00Z',决定:'2026-01-01T10:09:59Z'}
  const start=Date.parse(action.申请),end=Date.parse(action.有效至)
  assert.doesNotThrow(()=>validAt(action,false,start))
  assert.doesNotThrow(()=>validAt(action,true,end+1))
  // 已到期不能再签，尚未到决定时点也不能以未来回执作为证据。
  assert.throws(()=>validAt(action,false,start-1),assert.AssertionError)
  assert.throws(()=>validAt(action,false,end),assert.AssertionError)
  assert.throws(()=>validAt(action,true,start),assert.AssertionError)
  for(const 决定 of [action.有效至,'',undefined])assert.throws(()=>validAt({...action,决定},true,end),assert.AssertionError)
})

test('部分授权的原审批与完整空项目能区分',()=>assert.doesNotThrow(()=>verifyCards(cards())))
for(const [reason,change] of [
  ['将原申请当成待验收',rows=>rows[0].total='可见范围内 1 项待决定（待验收 1）'],
  ['把部分可见当完整',rows=>rows[0].badge='完整可见'],
  ['错误等待方',rows=>rows[0].wait='代表事项　AI 执行中'],
  ['重复决定入口',rows=>rows[0].open=2],
  ['简报直接授权',rows=>rows[0].decisions=1],
  ['缺权冒充空项目',rows=>rows[1].badge='未知'],
  ['空项目冒用原请求',rows=>rows[1].open=1],
  ['同一事项跨项目重计',rows=>rows[1].total=rows[0].total],
  ['未选项目有卡',rows=>rows.push({...rows[1],name:'丙巡检组'})],
  ['不可见下游泄露',rows=>rows[0].text+='独立复核'],
  ['未选字段泄露',rows=>rows[0].text+='影响未设置'],
  ['原文件内容泄露',rows=>rows[0].text+='姓名,房间,电话'],
  ['丙的身份泄露',rows=>rows[0].text+='小光']
])test('拒绝'+reason,()=>{
  const result=cards()
  change(result)
  assert.throws(()=>verifyCards(result),assert.AssertionError)
})

test('用内存回执区分真实传输、无权限、未决、额外领取、漏图与错误计量',()=>{
  // Python 只导入统计校验函数，不创建真实接收方、不调用 run，不读取系统配置。
  const source=String.raw`
from copy import deepcopy
from scripts.w20_brief_live import _checked
brief = dict(场景='T15', 明选项目=2, 查询次数=[1, 1, 0], 字段=['待决定数', '等待方'], 甲='仅可见部分', 甲待授权=1,
             甲等待方='等我', 乙待决定=0, 丙未选=True, 原步骤一致=True, 原申请一致=True, 待批未执行=True,
             独立拒绝=1, 任务尝试=1, 开发结算='已停止', 写入=0, 命令=0, 复核=0, 聊天新增=0, 记忆新增=0)
images = ['T15-'+label+'-1280.png' for label in ('明选两项', '单项待授权', '返回原申请')]
window = dict(settled='stopped', frames=1, bytes=12, brief=brief, images=images, extra=0)
row = dict(index=0, attempts=1, status=200, verified=True, requestBytes=10, responseBytes=12, elapsedMs=2)
report = dict(attempts=1, completed=1, http=[row])
usage = dict(total_tokens=3)
assert _checked(window, report, usage)['开发用量'] == 3
# 同一份真实成功回报仅允许唯一受控上传，不能补造拒绝、误填待授权或使用真假值代替计量。
for index, key, value in [
    (0,'settled','done'), (0,'extra',1), (0,'bytes',13), (0,'images',images[:-1]),
    (1,'查询次数',[1,1,1]), (1,'原申请一致',False), (1,'复核',1), (1,'独立拒绝',True),
    (2,'attempts',2), (2,'completed',True), (3,'verified',False), (3,'status',500), (4,'total_tokens',0)]:
    data = deepcopy([window,brief,report,row,usage])
    data[index][key] = value
    try:
        _checked(data[0],data[2],data[4])
    except ValueError:
        continue
    raise AssertionError('反例未拒绝')
`
  const result=spawnSync('python',['-B','-X','utf8','-'],{input:source,encoding:'utf8',windowsHide:true,timeout:15000})
  assert.equal(result.status,0)
})
