import {z} from 'zod'

export const deskActions={cleanup:'清理临时文件',organize:'分类整理文件',video:'照片制作视频'}
export const deskLimits={files:500,photos:36}
export type DeskAction=keyof typeof deskActions
export type DeskFile={name:string;size:number;category:string}
export type DeskSpace={output:number;scratch?:number}
export type DeskPreview={id:string;action:DeskAction;folder:string;files:DeskFile[];limited:boolean;editor?:string;
  output?:string;space?:DeskSpace;blocked?:string}
export type DeskReply={preview?:DeskPreview;result?:string;error?:string;cancelled?:boolean;output?:string;video?:boolean}
export const deskCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('pick'),action:z.enum(['cleanup','organize','video'])}),
  z.strictObject({kind:z.literal('execute'),id:z.uuid(),indices:z.array(z.int().min(0).max(deskLimits.files-1)).min(1).max(deskLimits.files),
    layout:z.enum(['portrait','landscape']),seconds:z.union([z.literal(2),z.literal(3),z.literal(5)])}),
  z.strictObject({kind:z.literal('discard'),id:z.uuid()}),
  z.strictObject({kind:z.literal('reveal'),id:z.uuid()}),
  z.strictObject({kind:z.literal('edit'),id:z.uuid()})
])
export type DeskCommand=z.infer<typeof deskCommand>

/** 按 action（DeskAction）、files（已选 DeskFile[]）、seconds（number，每张秒数）和 space（可选 DeskSpace，磁盘可用字节）
 * 返回材料大小、预计峰值和超限原因。视频按每秒 1 MiB 估算剪辑及成片，临时盘与输出盘相同时合计。 */
export function deskBudget(action:DeskAction,files:DeskFile[],seconds:number,space?:DeskSpace) {
  const source=files.reduce((sum,file)=>sum+file.size,0)
  const film=action==='video'?files.length*seconds*1024*1024:0
  const staging=action==='video'?source+film:0
  const output=action==='organize'?source:film
  let error=''
  if(action==='video'&&files.length>deskLimits.photos)error='一次最多选择 '+deskLimits.photos+' 张照片。'
  else if(!Number.isSafeInteger(source))error='所选材料过大，请分批处理。'
  else if(space?.scratch!==undefined&&staging>space.scratch)error='临时目录可用空间不足，请减少照片或缩短时长。'
  else if(space&&output+(space.scratch===undefined?staging:0)>space.output)error='产物目录可用空间不足，请减少选择或释放空间后重新预览。'
  return {source,estimated:output+staging,error}
}

/** 从 text（主会话原话 string）识别明确的个人事务，返回本地预览类型，实际范围仍由系统选框确认。 */
export function deskIntent(text:string):DeskAction|undefined {
  if(/(?:怎么|如何|介绍|为什么|是否|实现|开发|添加|新增|功能|模块|接口|代码|插件|脚本|不要|别|停止|取消|禁止|不允许|不准|暂不)/.test(text))return
  if(/(?:清理|清除|清空|清扫|删掉|删除).{0,24}(?:垃圾|临时文件|电脑缓存|系统缓存)/.test(text))return 'cleanup'
  if(/(?:清理|清扫)(?:下|一下)?(?:我的|这台)?(?:电脑|桌面|下载文件夹|下载目录)[。！!\s]*$/.test(text))return 'cleanup'
  if(/(?:整理|分类|归类).{0,24}(?:下载|桌面|文件夹|目录|文档|照片|文件)/.test(text))return 'organize'
  if(/(?:相册|照片|图片|相片|剪映)/.test(text)&&/(?:视频|短片|影集|幻灯片|影片)/.test(text))return 'video'
}
