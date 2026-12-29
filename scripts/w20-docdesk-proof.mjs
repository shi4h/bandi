import {isDeepStrictEqual} from 'node:util'

/** 只允许普通工作区两条受控图序。无 Git 使用同一快捷清单，外层按独立批号隔开原图，完整草案另有一张保稿。 */
function shots(full){
  const names=['本次选区-1440',...full?['无接收方保稿-1024']:[],'本次核对-1280','首版-1440','手工比较-1024',
    '退回核对-1280','第三版待核对-1440','逐项依据-1280','仍缺拍板人-1280','覆盖预览-1280','阻断覆盖-1024',
    '验收重载-1440','同库回查-1440']
  return names.map(name=>'T10-工作区'+(full?'完整':'快捷')+'-'+name).join(' ')
}

export const docsShots=Object.freeze({docdesk:shots(false),'docdesk-full':shots(true),'docdesk-nogit':shots(false)})
const checks=Array(4).fill('verify')
// 个人问答先四证一答，独立文档再四证。本人编辑、意见选择、导出、回查均无模型预算。
export const docsStages=Object.freeze([...checks,'ask',...checks,'ask','ask'])

/** 仅报固定失败类别，缺件时绝不把选中的题面、来源或系统选框路径写出。 */
function requireProof(ok){
  if(!ok)throw Error('普通工作区的文档版本、实传或导出凭证不符')
}

/** 要求为普通脱敏记录，不接受数组或替身对象，避免读取下级字段时透出原始异常。 */
function record(value){
  requireProof(value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype)
  return value
}

/** 归档只登记真实正数。阶段回执可保留未知 Token，但不能据此补造完整实测计量。 */
function positive(value,max=Number.MAX_SAFE_INTEGER){
  requireProof(Number.isSafeInteger(value)&&value>0&&value<=max)
  return value
}

/** 按实际顺序复原每笔用途与同版中转的计量边界。全部核实后再交上层，不把第一个成功请求当作整组可计。 */
function rows(list){
  requireProof(Array.isArray(list)&&list.length===docsStages.length)
  return docsStages.map((用途,index)=>{
    const {请求字节,响应字节,耗时毫秒,实报Token}=record(list[index])
    requireProof(Number.isSafeInteger(耗时毫秒)&&耗时毫秒>=0)
    return {用途,请求字节:positive(请求字节,65536),响应字节:positive(响应字节,4194304),耗时毫秒,实报Token:positive(实报Token),费用:null}
  })
}

/** 只接受真实第三方的普通工作区报告。外层独立核包与一库两启，本层核版本、逐项决定、保护及两次无 Git 身份。 */
export function docsProof(mode,data,measured){
  requireProof(typeof mode==='string'&&Object.hasOwn(docsShots,mode)&&typeof measured==='function')
  const source=record(record(data).结果),实传=rows(source.实传)
  const 截图=docsShots[mode].split(' ').map(name=>name+'.png')
  const 结果={路径:mode==='docdesk-full'?'完整草案':'快捷核对',普通答复:1,自动建单:0,任务:1,生成:2,手工修改:1,
    交付历史:[[1,null,'引擎'],[2,1,'手工'],[3,2,'引擎']],独立线程:true,退回意见:2,日期意见已解决:1,拍板人未知已保留:1,
    原件覆盖变化已阻断:true,导出版本:3,导出字节:positive(source.导出字节,4194304),截图,选材:'本机系统选框',
    自建原件:2,三件选取:3,原生保存选址:3,取消未写:1,覆盖成功:1,验收:1,同库重开:1,回查原件:3,
    验收及导出新增计量:0,重开计量新增:0,额外窗口:0,实传}
  // 两组快捷文档共用图名，必须由专用角色的首启和冷启共同证明未取得双仓通道。旧报告不得补这些字段。
  if(mode==='docdesk-nogit')Object.assign(结果,{首启及重开无Git:true,原生角色:'desktext',双仓机会:0})
  requireProof(isDeepStrictEqual(data,{操作:'脚本代点',来源:'真实第三方 Codex',结果}))
  for(const row of 实传)measured(row)
}
