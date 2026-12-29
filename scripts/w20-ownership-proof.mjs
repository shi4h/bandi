import {isDeepStrictEqual as equal} from 'node:util'

// 原交付的十张图由主归档按普通工作区交付核对，本组只另加原库冷启图，仍在同一个题号目录。
export const ownerShots=Object.freeze({'w20-ownership':'T13-冷启原交付-1280'})

/** 只给固定错误，不把验收原件、路径和外来文本带入诊断。 */
function check(ok){
  if(!ok)throw Error('双客户端在途归属、交接或冷启核对不符')
}

/** 计时批在原有完整交付上另验三段客户端时长和首次带号正文。返回原字段供旧归属校验，禁止混入原生标识。 */
export function timedOwner(data,measured){
  const {复核计时:rows,首次正文观察毫秒:first,复核观察总毫秒:total,...original}=data
  // 队列仅在签收时置为已启动，首尾差不能代表复核耗时。新批必须有原始三项计时，旧批仍按原字段验证。
  ownerProof('w20-ownership',original,measured)
  const safe=value=>Number.isSafeInteger(value)&&value>=0
  check([first,total].every(safe)&&first<=total&&Array.isArray(rows)&&rows.length===3)
  const stages=['空会话核验1','空会话核验2','二版独立复核']
  // 时间只取原生客户端单调计时。阶段顺序和用量逐项绑定，费用未知不得改写成零。
  stages.forEach((环节,i)=>{
    const 毫秒=rows[i]?.毫秒
    check(safe(毫秒)&&equal(rows[i],{环节,毫秒,实报Token:original.交接.复核用量[i],费用:null}))
  })
  // 客户端四舍五入，外层向下取整。允许一毫秒舍入差，不把两次配置挑战计入业务复核。
  check(rows[2].毫秒<=total+1)
}

/** 复用主归档 handoff('w20-desk-accept',data.交接) 严格检查原审批和交付后，再按 mode 交叉核对开发收发、首帧与冷启。 */
export function ownerProof(mode,data,measured){
  check(mode==='w20-ownership'&&data?.交接&&data.开发计量&&typeof measured==='function')
  const {交接,开发计量:meter}=data
  const {开发用量,进度次数,响应字节,复核用量}=交接
  check(Array.isArray(复核用量)&&复核用量.length===3&&[开发用量,进度次数,响应字节,...复核用量]
    .every(value=>Number.isSafeInteger(value)&&value>0))
  // 32 帧是原控制端上限，首块后每段至少间隔 150 毫秒。实报字节须等于原提议的完整响应。
  const {请求字节,耗时毫秒}=meter
  check(进度次数<=32&&进度次数<=响应字节&&响应字节<=4194304&&Number.isSafeInteger(请求字节)&&请求字节>0&&请求字节<=65536)
  check(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0&&耗时毫秒+1>=(进度次数-1)*150)
  const 开发计量={状态:200,传输次数:1,请求字节,响应字节,耗时毫秒,实报Token:开发用量,费用:null}
  // 归属验证只说明班底原回执一致。即便看到受控业务正文，也不能据此承诺原生客户端支持重接或停止。
  const 归属={开发在途绑定:true,开发候选同源:true,复核正文在途绑定:true,复核候选同源:true,
    本机尝试:3,同库冷启:1,原任务一致:true,原尝试一致:true,原复核回执一致:true,原交付已验收:true,
    冷启新增尝试:0,冷启新增投递:0,新增窗口:0,原生续接:null,原生停止:null}
  const 截图=[ownerShots[mode]+'.png']
  check(equal(data,{来源:'本机 Codex 与已选第三方及 Antigravity',场景:'T13',交接,开发计量,归属,截图}))
  measured(开发计量)
}
