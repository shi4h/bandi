import {cpus,freemem,loadavg} from 'node:os'

export type Resources={availableMiB?:number;cores?:number;load?:number}
export type Sampler=()=>Resources

/** macOS 的空闲页不含系统可回收内存。由当前 Node 运行时读取进程可用量，旧运行时保守取空闲页。 */
function macMemory() {
  return typeof process.availableMemory==='function'?process.availableMemory():freemem()
}

/** macOS 的一分钟负载按逻辑核折算。 */
function macLoad(cores:number) {
  return loadavg()[0]/cores
}

/** Windows 的 loadavg 恒为零。比较两帧全机累计时间，首帧、换核及计数器回退均留空。 */
function windowsLoad() {
  let last:{cores:number;idle:number;total:number}|undefined
  return (rows:ReturnType<typeof cpus>)=>{
    const before=last
    let idle=0,total=0
    for(const {times} of rows) {
      idle+=times.idle
      total+=times.idle+times.user+times.nice+times.sys+times.irq
    }
    last={cores:rows.length,idle,total}
    if(!before||before.cores!==rows.length||total<=before.total||idle<before.idle)return
    const busy=1-(idle-before.idle)/(total-before.total)
    if(busy>=0&&busy<=1)return busy
  }
}

export function resourceSampler(platform=process.platform,processors=cpus,memory=platform==='darwin'?macMemory:freemem,mac=macLoad):Sampler {
  const windows=windowsLoad()
  return ()=>{
    const result:Resources={}
    try {result.availableMiB=memory()/1048576}catch { /* 保留独立的 CPU 读数。 */ }
    try {
      const rows=processors()
      result.cores=rows.length
      if(platform==='darwin')result.load=mac(rows.length)
      if(platform==='win32')result.load=windows(rows)
    }catch { /* 无 CPU 数据时按缺测处理。 */ }
    return result
  }
}
