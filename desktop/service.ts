import {Channel} from './channel'
import {Records} from './records'

// 独立服务只接收父进程传入的数据目录，不读取其他客户端的历史。
/** 只把可解释的数据库版本冲突传给窗口，不暴露路径或误触发无限重连。 */
function start() {
  try {
    const records=new Records(process.argv[2])
    return {records,channel:new Channel(records)}
  } catch (error) {
    if (error instanceof Error && error.message==='DATABASE_CONFLICT') return
    throw error
  }
}
const service=start()
process.parentPort.on('message',async({data:{seq,cmd}})=>{
  // 关闭请求由主进程产生，窗口解绑不走这里。
  if (cmd.op==='shutdown') {
    // 先使在途回调失效，迟到结果不得写进已关闭或下一次启动的连接。
    service?.channel.close()
    service?.records.db.close()
    process.parentPort.postMessage({seq})
    return
  }
  // 主进程单独附带原生选择结果，业务命令仍须严格校验。
  const {paths,...intent}=cmd
  // 只有按回执编号返回的响应才能完成原请求，后台副作用不依赖页面是否继续等待。
  const value=await service?.channel.receive(intent,paths)??{requestId:intent.requestId,error:'DATABASE_CONFLICT'}
  process.parentPort.postMessage({seq,value})
})
