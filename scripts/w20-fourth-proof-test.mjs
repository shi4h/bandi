import assert from 'node:assert/strict'
import {test} from 'node:test'
import {validate} from './w20-archive.mjs'
import {fixture} from './w20-archive-fixtures.mjs'
import {approved} from './win-accept-archive.mjs'
import {visitShots} from './w20-visit-proof.mjs'

/** 从本例虚构的安装登记创建单窗回执。只给归档器已登记的产品名和数量，不接触实测目录或真实程序。 */
function inspect(t,edition,mode,data) {
  const {result}=fixture(t,edition)
  result.原件.starts=1
  const {profiles,starts,...proof}=result.原件
  return validate({...result,场景:mode,结果:data},proof)
}

/** 仅构造一笔虚构中转计量，场景字段和确认事实各行独立提供，避免从被测函数取期望结果。 */
function single(result,images) {
  return {操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量:101,进度次数:1,
    响应字节:1300,请求字节:400,耗时毫秒:30,费用:null,额外窗口:0,结果:result,截图:images}
}

test('待批换任只接受第四候选实传，不能以合成预检或少一份印记代替',t=>{
  const proof={场景:'T14',原申请:1,核对次数:7,新印记:6,目录返回保持:true,换任交付不变:true,离开拒绝读取:true,
    独立拒绝:1,任务尝试:1,开发结算:'已停止',写入:0,命令:0,复核:0,额外窗口:0}
  const data=single(proof,visitShots['w20-visit'].split(' ').map(name=>name+'.png'))
  assert.ok(inspect(t,'r4','w20-visit',data))
  assert.throws(()=>inspect(t,'r3','w20-visit',data))
  // 一次重读少核身份、出现未拒绝写入、偷换实传来源，都应在复制截图之前中止。
  for(const edit of [{来源:'本机合成提议'},{结果:{...proof,新印记:5}},{结果:{...proof,写入:1}}])
    assert.throws(()=>inspect(t,'r4','w20-visit',{...data,...edit}))
})

test('拒测同号核验须与候选一致，原号冲突不能由新号并发代替',t=>{
  const base={写入:1,命令:0,拒绝:1,回执:1,结算:'stopped',旧待办失效:true,重交冲突:true,并发批准请求:2}
  const data=single(base,['实提议-待批写入-1280.png','实提议-拒绝测试-1280.png'])
  const view={同号重读:true,同号异义拒绝:true,写入:1,命令:0,允许:1,已领取:1,回执:1}
  const mode='w20-block-test'
  assert.ok(inspect(t,'r3',mode,data))
  assert.throws(()=>inspect(t,'r4',mode,data))
  const present={...data,结果:{...base,同号核验:view}}
  assert.ok(inspect(t,'r4',mode,present))
  assert.throws(()=>inspect(t,'r3',mode,present))
  // 原号被拒、重复消费或伪造回执不能冒充一次成功。
  for(const bad of [{同号重读:false},{同号异义拒绝:1},{已领取:2},{回执:2},{命令:1},{身份:'额外'}])
    assert.throws(()=>inspect(t,'r4',mode,{...data,结果:{...base,同号核验:{...view,...bad}}}))
})

/** 复用固定审批样本，额外构造提交后原件变化。原件变化本身不能证明提交前拒绝缺失的测试。 */
function changed() {
  const names=['服务变化拒绝验收','变更后保留旧回执'].map(s=>'双仓交付-'+s+'-1280.png')
  const delivered={宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,写入:1,命令启动:1,命令正常退出:1,
    用户备注保留:true,服务约定未变:false,用户修改保留:true,虚构用例单独新增:true,
    首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{阶段:'旧依据失效',测试项:2,复核引擎:'Antigravity',复核次数:1,意见核对:['01','02'],已提交:true,已验收:false,
      旧验收已拒绝:true,原测试和复核保留:true,重新核对无可用决定:true},计量:{尝试:3,额度:3,已用:3,占用:0,模拟事件:0},截图:names}
  return {开发用量:100,进度次数:1,响应字节:200,操作:'脚本代点',复核用量:[1,2,3],审批:approved(),交付:delivered,
    手动补样入口:true,仅核对一项时阻断提交:true,重开只展开第二项:true,首版只读可查:true}
}

test('首版只读回包模拟延迟只认独立第四候选组，不能免测旧决定和提交后原件变化',t=>{
  const data=changed(),mode='w20-stale'
  data.交付.旧版展示={模拟展示延迟:true,首版实测项:1,只读转交:1,二版后释放:1,同窗同任务:true,关重开交付面板:true,旧测试未沿用:true,二版待测项已通过:0,新增尝试:0,新增决定:0}
  // 仅有延迟不够。缺测拒绝与旧决定也要各有本次原始记录，不能挂入已有漂移批次。
  assert.throws(()=>inspect(t,'r4',mode,data))
  data.交付.补测前阻断={旧版决定拒绝:true,缺测试提交拒绝:true,缺测试验收拒绝:true,新增决定:0,新增尝试:0}
  assert.ok(inspect(t,'r4',mode,data))
  assert.throws(()=>inspect(t,'r4','w20-changed',data))
  assert.throws(()=>inspect(t,'r3',mode,data))
  // 准入单独核对次数与布尔值，拒绝其它字段和旧版可用。
  const original=data.交付.旧版展示
  for(const bad of [{二版后释放:true},{二版待测项已通过:1},{旧测试未沿用:false},{附带:true}]){
    data.交付.旧版展示={...original,...bad}
    assert.throws(()=>inspect(t,'r4',mode,data))
  }
})

test('原件漂移的已提交结论与缺补测时的拒绝必须分别有证据',t=>{
  const data=changed(),mode='w20-changed'
  assert.ok(inspect(t,'r3',mode,data))
  assert.throws(()=>inspect(t,'r4',mode,data))
  const refusal={旧版决定拒绝:true,缺测试提交拒绝:true,缺测试验收拒绝:true,新增决定:0,新增尝试:0}
  data.交付.补测前阻断=refusal
  assert.ok(inspect(t,'r4',mode,data))
  assert.throws(()=>inspect(t,'r3',mode,data))
  // 实装要求先查原决定，再查二版当前核对号。错拒绝或多一次尝试都会破坏本批结论。
  for(const bad of [{旧版决定拒绝:false},{缺测试验收拒绝:false},{缺测试提交拒绝:1},{新增决定:1},{新增尝试:1}]){
    data.交付.补测前阻断={...refusal,...bad}
    assert.throws(()=>inspect(t,'r4',mode,data))
  }
})
