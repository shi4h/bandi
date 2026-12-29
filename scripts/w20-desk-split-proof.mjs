import {isDeepStrictEqual as same} from 'node:util'

const labels=['拆单-三项预览-1440','拆单-仅取消中项-1280','拆单-重复原文提示-1280','拆单-原批重开-1024']
export const deskSplitShots=Object.freeze({'desk-split':labels.join(' ')})

/** 只接纳普通工作区同一原批。界面同文另建提示与原号协议重放分列，拒绝拿新增草案、模拟交付或执行替代。 */
export function deskSplitProof(mode,data){
  const expected={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{
    原生角色:'desk',有Git:true,双仓绑定:0,独立项目:3,目录:0,主会话原文:1,预览新增:0,独立草案:3,
    逐项核对:3,分句互斥:true,取消项:2,同号协议重放:1,同号原三份:true,同号重放新增:0,
    同号异意拒绝:'REQUEST_CONFLICT',重复原文提示:true,另建点击:0,原窗及重开待确认:[2,2],
    原批取消保留:true,原件未改写:true,任务:0,派发:0,原库重开:true,验证:0,尝试:0,预留:0,已用:0,外发:0,
    截图:labels.map(label=>label+'.png')}}
  if(mode!=='desk-split'||!same(data,expected))throw Error('DESK_SPLIT_PROOF')
  return true
}
