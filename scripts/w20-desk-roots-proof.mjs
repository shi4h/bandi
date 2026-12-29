import {isDeepStrictEqual as same} from 'node:util'

// 选框、两个同名文件、跨项目切回和冷启各留一帧。固定顺序防止以原窗截图代替同库重开后的绑定。
const names=['普通目录-手选双仓-1440','普通目录-前端同名-1280','普通目录-服务同名-1280',
  '普通目录-切回终端-1024','普通目录-重开绑定-1024']
export const deskRootsShots=Object.freeze({'desk-roots':names.join(' ')})

/** 核实普通工作区的独立 T01 报告。双仓绑定指专用交付通道，手选只关联项目，不给任职、执行和审批授予任何新能力。 */
export function deskRootsProof(mode,data){
  const expected={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{
    原生角色:'desk',有Git:true,双仓绑定:0,系统选父目录:1,手选目录:['前端','服务'],未选目录:['复核','小程序'],
    真实仓库:2,同名来源:2,零目录项目:1,原终端位置不变:true,跨范围拒绝回放:2,手动终端退出码:0,
    原库重开:true,原绑定一致:true,重开回查同名来源:2,原件一致:true,目录授权:0,任务:0,操作申请:0,
    验证:0,尝试:0,预留:0,已用:0,外发:0,截图:names.map(name=>name+'.png')}}
  // 只认当前实装模式，不用原 roots 的自动选框、另加复核检出或其他终端会话补证。
  if(mode!=='desk-roots'||!same(data,expected))throw Error('DESK_ROOTS_PROOF')
  return true
}
