import {isDeepStrictEqual as same} from 'node:util'
import {approved} from './win-accept-archive.mjs'

// 原审批四张另在主档核验。交付六张都属于同批唯一题号目录，最后一张须来自原库冷启。
export const reviewDriftStages=Object.freeze(['首版退回意见','新版待补测','本版补测回执','复核未签收','旧依据失效','冷启仍失效'])
export const reviewDriftShots=Object.freeze(reviewDriftStages.map(label=>'双仓交付-'+label+'-1280.png'))

/** 拒绝时不泄露候选、控制帧或含有本机信息的未知字段。 */
function check(ok){
  if(!ok)throw Error('REVIEW_DRIFT_PROOF')
}

/** 只用于首次交付前反例。原独立复核确已生成两项肯定意见，签收失败后不能声称已复核、已结算或已停止。 */
export function driftDelivery(delivered,drift){
  check(same(delivered,{宽度:1280,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:1,
    写入:1,命令启动:1,命令正常退出:1,用户备注保留:true,服务约定未变:false,用户修改保留:true,虚构用例单独新增:true,
    首版:{阶段:'已退回',测试项:1,原回执一致:true,独立复核:false,已提交:false},
    二版:{阶段:'旧依据失效',测试项:2,意见核对:['01'],复核尝试:1,复核回执:0,已提交:false,已验收:false,核对意见均失效:true},
    计量:{尝试:3,额度:3,已用:2,预留:1,占用:1,模拟事件:0},截图:reviewDriftShots}))
  // 只有原肯定候选第一次交给仍在工作的真实服务，且原任务保留待核实占用，才成立。非联网在途改动。
  check(same(drift,{开发在途绑定:true,复核正文在途绑定:true,原肯定候选同源:true,首次交付前等长改动:1,
    正式回包转交:1,服务结果:'unknown',本机尝试待核实:1,同库冷启:1,冷启新增尝试:0,冷启新增投递:0,额外窗口:0}))
  return true
}

/** 归档以外层核准的 mode、同批结果 data 和正式计量校验器 measured 为准。原审批与实报计费和本机占用分开校验。 */
export function reviewDriftProof(mode,data,measured){
  check(mode==='w20-review-drift'&&data?.开发计量&&typeof measured==='function')
  const {开发用量,进度次数,进度字节,响应字节,复核用量,交付,变化}=data
  check(Array.isArray(复核用量)&&复核用量.length===3&&[开发用量,进度次数,进度字节,响应字节,...复核用量]
    .every(n=>Number.isSafeInteger(n)&&n>0))
  // 与普通双仓一致，进度是已收响应的一部分；控制器只确认实际观测量，不能用进度冒充全部字节。
  const {请求字节,耗时毫秒}=data.开发计量
  check(进度次数<=32&&进度次数<=进度字节&&进度字节<=响应字节&&响应字节<=4194304)
  check(Number.isSafeInteger(请求字节)&&请求字节>0&&请求字节<=65536&&
    Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&耗时毫秒+1>=(进度次数-1)*150)
  const 开发计量={状态:200,传输次数:1,请求字节,响应字节,耗时毫秒,实报Token:开发用量,费用:null}
  // 交付前服务文件当时未变，审批阶段已经完成一步。只允许变化发生于正式收件前，不能提前到开发审批或推迟至提交。
  const 审批=approved()
  审批.结果.已完成步骤=1
  driftDelivery(交付,变化)
  check(same(data,{来源:'本机 Codex 与已选第三方及 Antigravity',场景:'T09',开发计量,操作:'脚本代点',
    开发用量,进度次数,进度字节,响应字节,复核用量,复核费用:null,审批,交付,变化}))
  measured(开发计量)
  return true
}
