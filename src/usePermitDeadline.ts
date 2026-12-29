import {useEffect,useEffectEvent,useMemo} from 'react'

/** 只比较宿主给本次核对签发的时间。缺值、非整数及到达截止点都不能确认，页面不签发或延长任何许可。 */
export function permitOpen(expiresAt:number|undefined,now=Date.now()) {
  return typeof expiresAt==='number'&&Number.isSafeInteger(expiresAt)&&expiresAt>now
}

type Signals={window:EventTarget;document:EventTarget}

/** 仅在取得原票时换算一次剩余时间。以前按墙钟重算会在系统回拨后延长等待，轮询、切回或点击均不得刷新上限。 */
function permitLimit(expiresAt:number) {
  return performance.now()+(expiresAt-Date.now())
}

/** 同一批次的计时、休眠唤醒和窗口切回共用首次上限 limit，任一时钟到点只通知一次。返回注销函数，换票后不回调。 */
export function watchPermitDeadline(expiresAt:number,expire:(deadline:number)=>void,signals:Signals,limit=permitLimit(expiresAt)) {
  let active=true,timer:ReturnType<typeof setTimeout>|undefined
  /** 取消原观察，避免旧窗口的迟到事件撤下正在核实的另一项操作。 */
  function stop() {
    active=false
    clearTimeout(timer)
    signals.window.removeEventListener('focus',inspect)
    signals.window.removeEventListener('pageshow',inspect)
    signals.document.removeEventListener('visibilitychange',inspect)
  }
  /** 切回窗口和计时到点共用同一时钟。原页静置时也须撤权，不能等到用户先点击旧发送。 */
  function inspect() {
    if(!active)return
    clearTimeout(timer)
    const now=Date.now()
    const remaining=limit-performance.now()
    if(!permitOpen(expiresAt,now)||!(remaining>0)){
      stop()
      expire(expiresAt)
      return
    }
    // 每次最多等两分钟避免定时器溢出，五分钟导出预览按原截止点继续观察，不续期。
    timer=setTimeout(inspect,Math.min(expiresAt-now,Math.ceil(remaining),120000))
  }
  signals.window.addEventListener('focus',inspect)
  signals.window.addEventListener('pageshow',inspect)
  signals.document.addEventListener('visibilitychange',inspect)
  inspect()
  return stop
}

/** 观察待核对的 expiresAt，返回点击时的即时复查。undefined 表示未展示，真实凭据缺时间由调用方传 0 即刻撤下。 */
export function usePermitDeadline(expiresAt:number|undefined,expire:(deadline:number)=>void) {
  const notify=useEffectEvent(expire)
  const limit=useMemo(()=>expiresAt===undefined?0:permitLimit(expiresAt),[expiresAt])
  useEffect(()=>{
    if(expiresAt===undefined)return
    return watchPermitDeadline(expiresAt,notify,{window,document},limit)
  },[expiresAt,limit])
  // 点击先于计时器触发时也看两个时钟。此值不能作为宿主核权的替代。
  return ()=>permitOpen(expiresAt)&&performance.now()<limit
}
