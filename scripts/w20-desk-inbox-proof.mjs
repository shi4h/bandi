import {isDeepStrictEqual as same} from 'node:util'

const names=['待办-原三项-1440','待办-跳过失效-1280','待办-重开复查-1024']
export const inboxShots=Object.freeze({'desk-inbox':names.join(' ')})

/** 仅收普通工作区原草案被重新核权后的两次主动定位。撤任保留旧草案，与取消任务或代替用户派发分开。 */
export function inboxProof(mode,data){
  const expected={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{
    原生角色:'desk',有Git:true,双仓绑定:0,独立项目:3,原草案:3,第二项撤任:1,待派发数:[3,2,2],
    主动下一项:[1,3],原失效项无目标:true,原两项印记不变:true,原窗已读复查:3,原窗重复提醒:0,原库重开:true,草案未改写:true,
    派发:0,验证:0,尝试:0,预留:0,已用:0,外发:0,截图:names.map(name=>name+'.png')}}
  if(mode!=='desk-inbox'||!same(data,expected))throw Error('DESK_INBOX_PROOF')
  return true
}
