import assert from 'node:assert/strict'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {validate,groups} from './w20-archive.mjs'

// 固定已核准的 R2 脱敏报告。仅读这些 JSON，测试不扫描临时批次、不执行送存、不接触库文件或截图原件。
const approved={
  qproposals:'57czf50w',qexpand:'knl2e1pv',qamend:'hnu7sfk9','qamend-next':'2_4s4za7',
  qdenied:'zzr6ezdt',qversion:'agxaliph','w20-changes':'4kq4sc32',
  'w20-cut-before':'hczo08dg','w20-cut-during':'s3u_39i1','w20-cut-after':'xlfr68t8',
  'w20-late':'fx4ak8yf',exit:'0b7kl9i9'
}

/** 取固定用途对应的原件。不得由报告字段决定路径，拒绝非普通文件、代链或内容异常扩大的报告。 */
function archived(mode){
  assert.ok(Object.hasOwn(approved,mode))
  const url=new URL('../docs/evidence/p4-w20-r2/实装/'+approved[mode]+'/result.json',import.meta.url)
  const path=fileURLToPath(url),stat=lstatSync(path)
  assert.ok(realpathSync.native(path)===path&&stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=65536)
  const report=JSON.parse(readFileSync(path,'utf8'))
  assert.ok(report.场景===mode&&report.原件.安装.产品==='Bandi W20 Candidate 2')
  return report
}

// 以一份固定报告的安装绑定交叉核对其他批次，不从改坏后的反例生成它自己的基准。启动次数由各用途独立判断。
const {profiles,starts,...proof}=archived('qproposals').原件
assert.ok(profiles===1&&starts===1&&proof.原件复核===true)

/** 复用真实归档校验和图片声明检查。只处理已归档模式，未传目录，验收不会读取图片或写出文件。 */
function verify(report){
  assert.ok(Object.hasOwn(approved,report.场景))
  validate(report,proof)
  return groups(undefined,report,true)
}

/** 先验证对照成立。每个修改仅作用于新副本，要求确有变化且遭拒，最后重查原件排除前一例的副作用。 */
function reject(mode,changes){
  const base=archived(mode)
  verify(base)
  for(const [reason,change] of Object.entries(changes)){
    const copy=structuredClone(base)
    change(copy.结果,copy)
    assert.ok(!isDeepStrictEqual(copy,base),mode+' 反例无变化 '+reason)
    assert.throws(()=>verify(copy),mode+' 误收 '+reason)
  }
  verify(base)
}

/** 将同一层的独立字段变动拆成单项反例，防止一个真正被拦截的字段掩盖其他漏检。 */
function patches(fields,target=data=>data){
  return Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,data=>{
    target(data)[key]=value
  }]))
}

/** 逐题计量必须满足本次真实用途、完整键集与顺序。费用未知，不得用零或真值替代。 */
function meter(mode,body){
  reject(mode,{
    计量缺项:data=>body(data).实传.pop(),
    额外请求:data=>body(data).实传.push({...body(data).实传.at(-1)}),
    调换验证和问题:data=>{
      const rows=body(data).实传
      const last=rows.at(-1)
      rows[rows.length-1]=rows[0]
      rows[0]=last
    },
    删除费用:data=>{delete body(data).实传[0].费用},
    ...patches({实报Token:0,费用:0,耗时毫秒:-1,响应字节:0,请求字节:true,额外原文:'虚构文字'},data=>body(data).实传[0])
  })
}

for(const mode of Object.keys(approved)){
  test(mode+' 原始报告可复核，拒绝换包、换阶段、伪造重开、额外原文和错图',()=>{
    const changes={
      借用其他包:(_,report)=>{report.原件.包='0'.repeat(64)},
      反转外发:(_,report)=>{report.实际外发模式=!report.实际外发模式},
      跨库重开:(_,report)=>{report.原件.profiles++},
      启动次数错误:(_,report)=>{report.原件.starts=report.原件.starts===1?2:1},
      冒充本人:data=>{data.操作='本人完成'},
      夹带正文:data=>{data.原消息='虚构文字'}
    }
    // 迟到回执不需图，但不能因报告多写了图名便接受额外图片。其他用途均须保留原名单。
    const source=data=>mode.startsWith('qamend')?data.结果:data
    if(mode==='w20-late')changes.擅加图名=data=>{data.截图=['额外图-1280.png']}
    else{
      changes.缺图=data=>source(data).截图.pop()
      changes.新增图=data=>source(data).截图.push('额外图-1280.png')
      changes.同名替代=data=>{source(data).截图[0]='同名替身-1280.png'}
    }
    reject(mode,changes)
  })
}

test('R2 新增用途不能仅凭原件字段相等借用首包的资格',()=>{
  // 使两端登记的产品名一起改变，避免误把“报告不等于基准”当作版本资格校验。首包原有的退出场景另测。
  const previous={...proof,安装:{...proof.安装,产品:'Bandi W20 Candidate'}}
  for(const mode of Object.keys(approved).filter(mode=>mode!=='exit')){
    const report=archived(mode)
    report.原件.安装.产品=previous.安装.产品
    assert.throws(()=>validate(report,previous),/首包无此交付能力/,mode)
  }
})

test('T04 三份提议须有三份任职原答复、独立确认和零提前执行',()=>{
  reject('qproposals',{
    ...patches({提议角色:['专业成员','项目负责人','项目负责人'],任职实答:2,原件关联:1,独立草案:2,保存后任务:1,
      确认任务:1,步骤:5,依赖:2,唯一交付:1,原件回查:2,执行尝试:1,模型自动填表:true}),
    角色顺序倒置:data=>data.提议角色.reverse(),
    角色对照图交换:data=>data.截图.reverse()
  })
  meter('qproposals',data=>data)
})

test('T05 扩目录之前的原执行权、任职缺省权限和确认后旧步骤均须受检',()=>{
  reject('qexpand',patches({原生父目录:0,新增任职:0,新任职默认目录:1,原执行目录:2,新执行目录:1,
    原版:2,新版:1,确认前原版不变:false,旧步骤失效:false,原任务不变:false,重载一致:false,执行尝试:1,操作审批:1,外发:1}))
})

for(const mode of ['qamend','qamend-next']){
  const independent=mode==='qamend',body=data=>data.结果
  test('T05 '+mode+' 仅记录指定步骤，不能拼接其他入口的冻结、接收或执行证据',()=>{
    reject(mode,patches({任务:independent?2:3,步骤:independent?3:4,验证:7,启动:3,完成:1,名额:1,依赖:0,
      A1:'已暂停',B1:'待核实',A2:independent?'已暂停':'可核对',影响步骤:independent?2:1,首次核对:Number(!independent),
      旧核对被拒:Number(!independent),补充入口:'主会话',补充已记录:false,已纳入:1,补充外发:1,
      原版:2,最终占用:1,重开逐字一致:1,重开新增计量:1,自动补发:1,额外窗口:1},body))
    meter(mode,body)
  })
  test('T05 '+mode+' 两卡在运行不能推断 HTTP 在途，零余量或负余量不能晋升为已观测',()=>{
    const report=archived(mode),data=body(report.结果)
    assert.ok(data.双卡同时执行&&data.登记时两项执行中&&data.中转覆盖余量毫秒<0&&data.结论==='未观测')
    data.中转覆盖余量毫秒=0
    verify(report)
    // 零余量严格算作未命中。正余量只说明本机推导的保守区间，不能替代另一种实测。
    data.中转覆盖余量毫秒=1
    data.中转保守覆盖=true
    data.结论='已观测'
    verify(report)
    data.双卡同时执行=false
    assert.throws(()=>verify(report))
    reject(mode,patches({HTTP在途:true,中转覆盖余量毫秒:true,结论:'已观测',中转保守覆盖:true,登记时两项执行中:1},body))
  })
  test('T05 '+mode+' 原两笔计量不可能覆盖超长余量，时长与登记顺序须一致',()=>{
    const report=archived(mode),data=body(report.结果)
    const [short,long]=data.实传.slice(-2).map(row=>row.耗时毫秒).sort((a,b)=>a-b)
    // 最短本地跨度至少为较长中转计时减 32 毫秒。两端各留误差后，余量至多为剩余区间的一半。
    const upper=Math.floor((2*short-long-32)/2)
    assert.ok(upper>0)
    Object.assign(data,{中转覆盖余量毫秒:upper,中转保守覆盖:true,结论:'已观测'})
    verify(report)
    data.中转覆盖余量毫秒=upper+1
    assert.throws(()=>verify(report),'超出保守区间一毫秒仍被接收')
  })
  test('T05 '+mode+' 拒绝虚增余量及正余量时否认两项运行',()=>{
    reject(mode,{
      虚增余量:({结果:s})=>Object.assign(s,{中转覆盖余量毫秒:1+Math.max(...s.实传.slice(-2).map(row=>row.耗时毫秒)),
        中转保守覆盖:true,结论:'已观测'}),
      登记时间在区间外:({结果:s})=>Object.assign(s,{登记时两项执行中:false,中转覆盖余量毫秒:1}),
      中转耗时为零:({结果:s})=>{s.实传.at(-1).耗时毫秒=0}
    })
  })
}

for(const mode of ['qdenied','qversion']){
  test('T08 '+mode+' 窗口阻断与独立宿主拒绝原因分开，重开不能投递或改动原程序',()=>{
    const version=mode==='qversion'
    reject(mode,patches({原窗拒绝码:version?'BINARY_CHANGED':'UNVERIFIED',独立宿主拒绝码:version?'UNVERIFIED':'BINARY_CHANGED',
      核验点击:0,原窗阻断:false,同库重开:0,原稿逐字相同:false,受理:1,新增主窗:1,
      本机收件:1,外部请求:1,原配置未变:false,原程序未变:false,版本对照:version?[]:['0.180.0'],
      边界:version?'已知串用配置':'客户端版本不匹配'}))
  })
}

test('T07 真实提议后的旧许可、写入与撤销须保留两次编辑和原回合待核实',()=>{
  reject('w20-changes',patches({写入:2,命令:1,失效:1,重提新许可:false,后续编辑保留:1,回执:2,
    旧待办失效:false,原回合待核实:false,下游未启动:0},data=>data.结果))
})

for(const [i,mode] of ['w20-cut-before','w20-cut-during','w20-cut-after'].entries()){
  test('T12 '+mode+' 三断点不可串用，启动、正常退出、落库回执不得相互替代',()=>{
    const probe=i===1?['写入','启动','空输入退出']:['写入','启动']
    const fields={宽度:i===1?1024:1280,中断时:i?'已授权':'已领取',重开:i?'已失效':'待核实',观察:probe,
      写入:0,命令回执:1,旧待办失效:false,旧决定被拒:false,原回合待核实:false,重开新增执行:1,取消退出保留原窗:false}
    if(i===1)Object.assign(fields,{输入写完未关闭:false,失联后检查器已退出:false})
    reject(mode,{...patches(fields,data=>data.结果),...patches({进度次数:33,请求:2,费用:0,开发用量:null,额外窗口:1})})
  })
}

test('T12 迟到结果只有首次管道交接，不能凭发送完成推断原服务收件、批准或重开补发',()=>{
  reject('w20-late',{...patches({外发:2,HTTP状态:500,实报Token:null,费用:0}),
    ...patches({已核验后打断:false,原管道首次交接:2,服务关闭:false,完成结算:1,待核实:0,占用:0,
      启动:2,已用:2,审批:1,重开:false,原尝试一致:false,重开新增启动:1,自动补发:1,额外窗口:1,
      服务拒绝原因:'已拒绝'},data=>data.原窗)})
})

test('T12 关面板应保稿，两次退出可取消，确认关闭不得外发或新增启动',()=>{
  reject('exit',patches({关面板原稿保留:false,标题栏取消:0,系统退出取消:0,提示无正文:false,关闭后新增启动:1,
    未保存类别:['队列草稿'],模拟启动:1,未决停止:0,仍在运行:0,排队:0,外部请求:1}))
})
test('T12 重开后保留未知，迟到回执不能代替主动调度',()=>{
  reject('exit',patches({原库重开:false,原尝试待核实:0,模拟迟到回执:1,迟到回执新增启动:1,
    主动调度新增启动:0,最终占用:1,外部请求:1,新增窗口:1,宽度:[1440,1280,1024]},data=>data.重开))
})
