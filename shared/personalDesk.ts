import {z} from 'zod'

export const deskActions={cleanup:'清理临时文件',organize:'分类整理文件',video:'照片制作视频'}
export type DeskAction=keyof typeof deskActions
export type DeskFile={name:string;size:number;category:string}
export type DeskPreview={id:string;action:DeskAction;folder:string;files:DeskFile[];limited:boolean;editor?:string}
export type DeskReply={preview?:DeskPreview;result?:string;error?:string;cancelled?:boolean;output?:string;video?:boolean}
export const deskCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('pick'),action:z.enum(['cleanup','organize','video'])}),
  z.strictObject({kind:z.literal('execute'),id:z.uuid(),indices:z.array(z.int().min(0).max(499)).min(1).max(500),
    layout:z.enum(['portrait','landscape']),seconds:z.union([z.literal(2),z.literal(3),z.literal(5)])}),
  z.strictObject({kind:z.literal('discard'),id:z.uuid()}),
  z.strictObject({kind:z.literal('reveal'),id:z.uuid()}),
  z.strictObject({kind:z.literal('edit'),id:z.uuid()})
])
export type DeskCommand=z.infer<typeof deskCommand>

/** 从 text（主会话原话 string）识别明确的个人事务，返回本地预览类型，实际范围仍由系统选框确认。 */
export function deskIntent(text:string):DeskAction|undefined {
  if(/(?:怎么|如何|介绍|实现|开发|添加|新增|功能|模块|接口|代码|插件|脚本|不要|别|停止|取消|禁止|不允许|不准|暂不)/.test(text))return
  if(/(?:相册|照片|图片|相片|剪映)/.test(text)&&/(?:视频|短片|影集|幻灯片)/.test(text))return 'video'
  if(/(?:清理|清除|清空|清扫|删掉|删除).{0,24}(?:垃圾|临时文件|电脑缓存|系统缓存)/.test(text))return 'cleanup'
  if(/(?:整理|分类|归类).{0,24}(?:下载|桌面|文件夹|目录|文档|照片|文件)/.test(text))return 'organize'
}
