import assert from 'node:assert/strict'
import {test} from 'node:test'
import type {BriefBasis,BriefCard,BriefDue,BriefField,BriefItem} from '../shared/brief'
import {chooseRepresentative,explainOrder,moveCard,nearestDeadline,orderCards} from '../shared/briefOrder'

const fields:BriefField[]=['todo','risk','due','wait','impact','duration']

/** 仅构造虚构的已投影字段与不透明定位引用，不需要数据库、模型或任何会话资料。 */
function item(id:string,basis:BriefBasis):BriefItem{
  return {...basis,ref:{key:id,stamp:id+'-修订'}}
}

/** 六组样例沿用评审稿的可见顺序。无负责人只给未知状态，不能假报为零个待办。 */
function card(scopeId:string,todo:number|undefined,basis?:BriefBasis):BriefCard{
  return {scopeId,viewId:'本次查看',stamp:scopeId+'-版本',state:todo===undefined?'unknown':'full',todo,
    at:'2026-12-23T10:32:00+08:00',fields,item:basis&&item(scopeId,basis)}
}

/** 固定带时区的演练日期，使本机时区和执行日期不影响期限对照。 */
function known(at:string):BriefDue{
  return {state:'known',at}
}

/** 复刻评审稿周四外部、周五周报与养老、下月核对、执行中及未知六组。月度五个决定不等于五倍紧急。 */
function samples(){
  const care=card('养老',1,{risk:'approval',wait:'user',impact:{source:'confirmed',level:'blocker'},
    due:known('2026-12-25T17:00:00+08:00'),duration:{state:'waiting',ms:120000}})
  const weekly=card('内部周报',1,{risk:'accept',wait:'user',impact:{source:'user',level:'normal'},
    due:known('2026-12-25T12:00:00+08:00'),duration:{state:'waiting',ms:10800000}})
  const legal=card('外部合作',0,{risk:'external',wait:'external',impact:{source:'confirmed',level:'important'},
    due:known('2026-12-24T18:00:00+08:00'),duration:{state:'waiting',ms:172800000}})
  const audit=card('月度核对',5,{risk:'answer',wait:'user',impact:{source:'confirmed',level:'normal'},
    due:known('2027-01-10T10:00:00+08:00'),duration:{state:'waiting',ms:3600000}})
  const store=card('商城',0,{risk:'running',wait:'ai',impact:{source:'suggested',level:'important'},
    due:{state:'unset'},duration:{state:'none'}})
  return [care,weekly,legal,audit,store,card('内容周刊',undefined)]
}

/** 项目顺序只比较本次的虚构范围标识，不把另外一栏的显示名称当作去重键。 */
function names(cards:BriefCard[]){
  return cards.map(c=>c.scopeId)
}

test('六组对照按所选字段改变顺序，数量、阻塞名称与字段勾选顺序都不影响同分项',()=>{
  const cards=samples()
  assert.deepEqual(names(orderCards(cards,['due'])),['外部合作','内部周报','养老','月度核对','商城','内容周刊'])
  assert.deepEqual(names(orderCards(cards,['duration'])),['外部合作','内部周报','月度核对','养老','商城','内容周刊'])
  // 商城的重要只是建议，已确认普通仍排在建议之前。无依据的两行保持原次序。
  assert.deepEqual(names(orderCards(cards,['impact'])),['养老','外部合作','内部周报','月度核对','商城','内容周刊'])
  const ranked=['养老','内部周报','月度核对','商城','外部合作','内容周刊']
  assert.deepEqual(names(orderCards(cards,['wait','impact'])),ranked)
  assert.deepEqual(names(orderCards(cards,fields)),ranked)
  assert.deepEqual(names(orderCards(cards,fields.slice().reverse())),ranked)
  assert.deepEqual(orderCards(cards,['todo','risk']),cards)
  assert.deepEqual(orderCards(cards,[]),cards)
})

test('同等等待方与影响先比较明确期限，同一期限才比较连续等待，完全相同保持原位置',()=>{
  const [care]=samples()
  const longer=card('等待更久',1,{...care.item,duration:{state:'waiting',ms:7200000}})
  const later=card('更晚到期',1,{...longer.item,due:known('2026-12-26T00:00:00Z')})
  const tied=card('同一顺序',1,{...care.item})
  // 等待较久不能提前跨过更早期限。字段取消后两个等待时长相同的项目恢复原来的相对次序。
  const cards=[later,tied,care,longer]
  assert.deepEqual(orderCards(cards,fields),[longer,tied,care,later])
  assert.deepEqual(orderCards(cards,['wait','impact','duration']),[later,longer,tied,care])
  assert.equal(chooseRepresentative([tied.item!,care.item!],fields),tied.item)
  assert.equal(explainOrder(care,fields),'等我优先 · 按已确认影响 · 截止从早到晚 · 等待从长到短')
})

test('项目内先选同一代表事项，项目最近期限另算，跨项目不得拼接不同原卡',()=>{
  const tomorrow=item('甲',{wait:'user',impact:{source:'user',level:'normal'},
    due:known('2026-12-24T16:00:00+08:00'),duration:{state:'waiting',ms:2700000}})
  const nextWeek=item('乙',{wait:'user',impact:{source:'confirmed',level:'blocker'},
    due:known('2026-12-30T17:00:00+08:00'),duration:{state:'waiting',ms:120000}})
  const options=[tomorrow,nextWeek]
  assert.equal(chooseRepresentative(options,fields),nextWeek)
  assert.equal(chooseRepresentative(options,['due']),tomorrow)
  assert.equal(chooseRepresentative(options,['duration']),tomorrow)
  assert.equal(chooseRepresentative(options,['risk','todo']),tomorrow)
  assert.equal(chooseRepresentative([],fields),undefined)
  // 两个项目都阻塞上线。另一项目的代表周五到期，本项目不能借甲的明日期限插到它前面。
  const combined={...card('双任务',2),item:chooseRepresentative(options,fields),nearest:nearestDeadline(options,fields)}
  assert.equal(combined.nearest,tomorrow.due)
  const [care]=samples()
  assert.deepEqual(orderCards([combined,care],fields),[care,combined])
  assert.equal(combined.item?.ref,nextWeek.ref)
  assert.equal(combined.item?.duration,nextWeek.duration)
})

test('截止比较以明确时区为准，已过期优先，未设置与不可核实分别返回且不冒充已逾期',()=>{
  const valid=card('有效',1,{due:known('2026-12-23T02:00:00Z')})
  const tied=card('同刻',1,{due:known('2026-12-23T10:00:00+08:00')})
  const earlier=card('更早',1,{due:known('2026-12-23T09:59:59.999+08:00')})
  // 缺时区、二月溢出、无效字符串都不得交由本机日期解析器猜测。
  const invalid=['2026-01-01T00:00','2026-02-30T00:00:00Z','不详'].map((value,i)=>card('缺值'+i,1,{due:known(value)}))
  const cards=[...invalid,tied,valid,earlier]
  assert.deepEqual(orderCards(cards,['due']),[earlier,tied,valid,...invalid])
  assert.equal(nearestDeadline(cards.map(c=>c.item!),['due']),earlier.item!.due)
  assert.deepEqual(nearestDeadline(invalid.map(c=>c.item!),['due']),{state:'unknown'})
  assert.deepEqual(nearestDeadline([{due:{state:'unset'}}],['due']),{state:'unset'})
  assert.deepEqual(nearestDeadline([{due:{state:'unset'}},{}],['due']),{state:'unknown'})
  assert.equal(nearestDeadline([valid.item!],['todo']),undefined)
})

test('连续等待时长只认本次有效值，执行、未知和未来起点不等于等待零毫秒',()=>{
  const notWaiting=card('未在等待',0,{wait:'ai',duration:{state:'none'}})
  const missing=card('起点未知',1,{duration:{state:'unknown'}})
  const zero=card('刚进入等待',1,{duration:{state:'waiting',ms:0}})
  const longer=card('较久',1,{duration:{state:'waiting',ms:60000}})
  const invalid=[-1,NaN,Infinity].map((ms,i)=>card('异常'+i,1,{duration:{state:'waiting',ms}}))
  assert.deepEqual(orderCards([notWaiting,missing,...invalid,zero,longer],['duration']),
    [longer,zero,notWaiting,missing,...invalid])
  assert.match(explainOrder(zero,['duration']),/等待从长到短/)
  assert.match(explainOrder(notWaiting,['duration']),/缺少可比依据/)
})

test('建议经用户确认才有排序效果，解释不披露未选字段或未知卡的旧内容',()=>{
  const [care,weekly,,,store,unknown]=samples()
  const confirmed=card('商城',0,{...store.item,impact:{source:'confirmed',level:'important'}})
  assert.deepEqual(orderCards([store,weekly],['impact']),[weekly,store])
  assert.deepEqual(orderCards([confirmed,weekly],['impact']),[confirmed,weekly])
  assert.match(explainOrder(store,['impact']),/建议不参与排序/)
  assert.match(explainOrder(confirmed,['impact']),/已确认影响/)
  // 未选和不可见字段都不允许被读取。即使交给纯函数的测试对象含旧信息，也不能让它参与排序或说明。
  const hidden=card('无权限',1,{due:{state:'unset'}})
  Object.defineProperty(hidden.item!,'impact',{get(){throw Error('读取了未授权字段')}})
  const masked={...hidden,fields:['due'] as BriefField[]}
  assert.equal(orderCards([masked,weekly],['impact'])[0],weekly)
  assert.match(explainOrder(masked,['impact']),/缺少可比依据/)
  assert.equal(explainOrder(hidden,['due']),explainOrder(store,['due']))
  assert.equal(nearestDeadline([hidden.item!],['todo']),undefined)
  assert.match(explainOrder({...unknown,item:care.item},fields),/缺少可比依据/)
  assert.match(explainOrder(care,['risk','todo']),/未选排序字段/)
  assert.equal(explainOrder(care,['due']),'截止从早到晚')
})

test('相邻手调和恢复只改变当前显示，撤权、切换字段后用新一轮原序重算',()=>{
  const cards=samples()
  const original=structuredClone(cards)
  const advised=orderCards(cards,fields)
  const raised=moveCard(advised,'内部周报',-1)
  assert.deepEqual(names(raised),['内部周报','养老','月度核对','商城','外部合作','内容周刊'])
  assert.equal(raised[0],cards[1])
  assert.deepEqual(moveCard(raised,'内部周报',1),advised)
  // 失权后不复用旧项目位置或引用，越界和不存在的项目都不影响其他行。
  const authorized=cards.filter(c=>c.scopeId!=='养老')
  const updated=orderCards(authorized,['due'])
  assert.deepEqual(names(updated),['外部合作','内部周报','月度核对','商城','内容周刊'])
  assert.equal(moveCard(updated,'养老',1),updated)
  assert.equal(moveCard(updated,'外部合作',-1),updated)
  assert.equal(moveCard(updated,'内容周刊',1),updated)
  assert.deepEqual(orderCards(cards,fields),advised)
  assert.deepEqual(cards,original)
})
