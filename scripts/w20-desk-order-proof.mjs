import {isDeepStrictEqual as same} from 'node:util'

const names=['普通题-前序等待-1440','普通题-撤回暂停-1280','普通题-恢复重开-1024']
export const orderShots=Object.freeze({'desk-order':names.join(' ')})

/** 仅接受同一普通队列冷启复查过的两道本地题。恢复不能继承核验、创建任务或触发任何预留。 */
export function orderProof(mode,data){
  const expected={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{
    原生角色:'desk',有Git:true,双仓绑定:0,并发名额:1,普通问题:2,同会话:true,前题撤回:1,原稿逐字一致:true,
    后题状态:['等待前序','已暂停','等待调度','等待调度'],撤回预览影响:1,原回执:5,确认恢复:1,原配置与正文不变:true,
    原库重开:true,重开保留撤回:true,重开未勾选验证:true,任务:0,验证:0,尝试:0,预留:0,已用:0,外发:0,
    截图:names.map(name=>name+'.png')}}
  if(mode!=='desk-order'||!same(data,expected))throw Error('DESK_ORDER_PROOF')
  return true
}
