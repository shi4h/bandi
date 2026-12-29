import {isDeepStrictEqual as equal} from 'node:util'

// 与接收演练共用三档画面顺序。各批使用自己的独占目录，不能从外部回执推导文件路径或另补缺图。
export const replayShots=Object.freeze({
  'w20-replay':'T06-主会话登记待核实-1440 T06-停止后仍需签收-1440 T06-签收未纳入-1440 T06-重开原稿已签收-1280 '+
    'T06-主会话已纳入未验证-1280 T06-详情同一进度-1280 T06-项目同一进度-1024 T06-对照两项独立完成-1024'
})

/** 仅接收同一次 qsim 的全部本机事实。重复确认必须返回原决定，过时确认与签收必须被拒，均不得折算成实测收件。 */
export function replayProof(mode,data){
  if(mode!=='w20-replay')throw Error('分工重复确认用途不符')
  const 截图=replayShots[mode].split(' ').map(name=>name+'.png')
  const 结果={场景:'T05',原版:1,确认版:2,有效新版:1,原号确认次数:2,原号异意:'REQUEST_CONFLICT',
    异号旧确认:'SCOPE_DENIED',旧签收:'模拟已接收',迟到签收:'SCOPE_DENIED',尝试:3,对照模拟完成:2,
    对照任务未变:true,验证:'未验证',额外窗口:0,截图}
  // 严格对象等值同时排除额外身份、正文、计量和其他批次的成功字段，不回显收到的非法记录。
  if(!equal(data,{操作:'脚本代点与原协议重交',来源:'本机模拟队列',外发:0,结果}))
    throw Error('分工重交、旧签收或原任务回执不符')
}
