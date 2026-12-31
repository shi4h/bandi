// 与主窗同进程核对临时资料、唯一窗口和服务。只向本实例的 Utility 发信号。
export async function interruptService(instance,profile) {
  await instance.evaluate(({app,BrowserWindow},expected)=>{
    if(app.getPath('userData')!==expected||BrowserWindow.getAllWindows().length!==1)
      throw Error('测试窗口归属异常')
    const name=process.platform==='darwin'?'OnCue 本地服务':'班底本地服务'
    const services=app.getAppMetrics().filter(p=>p.name===name)
    const [service]=services
    if(services.length!==1||service.type!=='Utility'||!Number.isSafeInteger(service.pid)||
      service.pid<=1||service.pid===process.pid)throw Error('未找到本次窗口唯一的本地服务')
    process.kill(service.pid)
  },profile)
}
