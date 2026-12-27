import {Channel} from './channel'
import {Records} from './records'
import {initializeOrg} from './orgRecords'
import {OrganizationService} from './organization'
import {recoverQueue} from './queueSchedule'
import {InboxService} from './inboxService'

// 试验目录在独立打包时固定，不接受环境变量、页面或已有用户目录指定的库。
declare const __ORG_PROFILE__:string
declare const __QUEUE_TRIAL__:boolean
const trial=typeof __ORG_PROFILE__==='string'
if (trial && process.argv[2]!==__ORG_PROFILE__) throw Error('测试目录不匹配')

// 独立服务只接收父进程传入的数据目录，不读取其他客户端的历史。
/** 只把可解释的数据库版本冲突传给窗口，不暴露路径或误触发无限重连。 */
function start() {
  try {
    const records=new Records(process.argv[2],trial?{initialize:initializeOrg}:undefined)
    // 两个窗口共享事务与权威记录，各自持有范围、目录候选和换任核对号，不能跨窗确认。
    const queue=trial&&typeof __QUEUE_TRIAL__==='boolean'&&__QUEUE_TRIAL__
    // 只有本次新建的隔离队列服务负责失联核对，普通应用与其他预览均不读取队列执行记录。
    if (queue) recoverQueue(records.db)
    // 只读总览与队列共用既有本机事实。普通应用及副窗都没有跨范围汇总服务。
    const inbox=queue?new InboxService(records):undefined
    const organization=trial?[new OrganizationService(records.db,false,queue,inbox),new OrganizationService(records.db,true,queue)]:undefined
    return {records,channel:new Channel(records),organization}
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
  if (intent.op==='organization'&&service?.organization) {
    // 组织操作与个人聊天分开核权，不能借试验通道调用个人发送或任务执行。
    const organization=service.organization[intent.secondary?1:0].handle(intent.organization,paths)
    process.parentPort.postMessage({seq,value:{requestId:intent.requestId,organization}})
    return
  }
  // 只有按回执编号返回的响应才能完成原请求，后台副作用不依赖页面是否继续等待。
  const value=await service?.channel.receive(intent,paths)??{requestId:intent.requestId,error:'DATABASE_CONFLICT'}
  process.parentPort.postMessage({seq,value})
})
