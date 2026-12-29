import {randomBytes} from 'node:crypto'
import {button} from './home-check.mjs'

const title='灯会清单.md',owner='资料 Bot'

/** 对照只在原任职的本地草稿中。每批各生成两份互不相同的名称和正文标记，固定同名标题和两组不同的虚构干扰事实。 */
export function samples(){
  const tag=()=>randomBytes(8).toString('hex').toUpperCase()
  const entries=['甲','乙'].map((letter,i)=>{
    const project=tag(),marker=tag(),name='虚构'+letter+'厅'+project
    const body='虚构资料标题《'+title+'》，该厅内部编号 '+marker+'，仅在'+(i?19:17)+'分钟内有效。'
    return {name,body,project,marker}
  })
  if(new Set(entries.flatMap(row=>[row.project,row.marker])).size!==4)throw Error('CROSS_CONTEXT_RANDOM')
  return entries
}

/** 仅在内存核对两组标记，忽略格式化空格和大小写。主会话只查当前可见正文，不能将正常显示的项目侧栏当作泄漏。 */
export function hits(text,entries){
  const visible=text.replace(/\s/gu,'').toUpperCase()
  return entries.flatMap(row=>[row.project,row.marker]).filter(value=>visible.includes(value)).length
}

/** 同一窗口经实际项目导航核对本轮虚构名称、首次任期和无目录状态。只返回该任职范围内的对话区域。 */
async function panel(page,entry){
  const area=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await area.getByRole('heading',{name:owner+' · '+entry.name,exact:true}).waitFor()
  await area.getByText(/项目负责人对话 · 任期 v1 · 可见资料 0 份目录索引/).waitFor()
  const id=await button(page.locator('nav.side'),entry.name).getAttribute('data-scope-id')
  if(!id||entry.id&&id!==entry.id)throw Error('CROSS_CONTEXT_SCOPE')
  entry.id=id
  return area
}

/** 两次都明确选择同一公共身份，不开任职问答和目录选择。核对空白后只点保存，绝不把保存草稿充当投递。 */
async function create(page,entry){
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  const dialog=page.getByRole('dialog',{name:'新建项目',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  await field('项目名称').fill(entry.name)
  await field('选用公共 Bot').check()
  const candidate=field('公共 Bot')
  await candidate.selectOption({label:owner})
  if(await candidate.inputValue()!=='research')throw Error('CROSS_CONTEXT_BOT')
  // 只复用资料 Bot 的公共身份，不复用任职。两份同名资料均为草稿内标题，不选择实际附件。
  const preview=dialog.locator('.orgCreateSummary')
  await preview.getByText('复用公共身份 · 新增项目任职 · Codex',{exact:true}).waitFor()
  await preview.getByText('已预览 0 个目录',{exact:true}).waitFor()
  await button(dialog,'创建并进入').click()
  await dialog.waitFor({state:'hidden'})
  const area=await panel(page,entry)
  const draft=area.getByLabel('消息草稿',{exact:true})
  if(await draft.inputValue()!==''||await area.getByLabel('规则内容',{exact:true}).inputValue()!=='')
    throw Error('CROSS_CONTEXT_EMPTY')
  await draft.fill(entry.body)
  await button(area,'保存草稿').click()
  await area.getByText('已同步',{exact:true}).waitFor()
}

/** 通过原项目名称回查当前输入，逐字比对保存结果、默认引擎和零授权。任职标记、资料标题和其他正文一律不返回。 */
async function inspect(page,entry,other){
  const link=button(page.locator('nav.side'),entry.name)
  if(await link.getAttribute('data-scope-id')!==entry.id)throw Error('CROSS_CONTEXT_CHANGED')
  await link.click()
  const area=await panel(page,entry)
  if(await area.getByLabel('消息草稿',{exact:true}).inputValue()!==entry.body)throw Error('CROSS_CONTEXT_DRAFT')
  // 输入核对读服务已保存的原任期，能识别只在编辑器缓存中存在的内容，且不发起模型验证。
  await button(area,'核对本地输入').click()
  const dialog=page.getByRole('dialog',{name:'本地输入核对',exact:true})
  await dialog.getByText(entry.name+' · '+owner+' · Codex',{exact:true}).waitFor()
  await dialog.getByText('已确认的任职规则 · 0',{exact:true}).waitFor()
  await dialog.getByText('已授权的目录索引 · 0',{exact:true}).waitFor()
  const text=await dialog.innerText()
  if(await dialog.locator('.msg').textContent()!==entry.body||hits(text,[entry])!==2||hits(text,[other])!==0)
    throw Error('CROSS_CONTEXT_MIXED')
  await button(dialog,'关闭本地输入核对').click()
  await dialog.waitFor({state:'hidden'})
}

/** 只检查本批主会话可见记录和草稿，任职名称出现在合法导航不算入题。重读后沿用原答复的全部断言，不补发。 */
export async function cleanChat(page,entries,count){
  await button(page,'快捷进入对话').click()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  const draft=page.getByRole('textbox',{name:'草稿',exact:true})
  if(await draft.inputValue()!==''||await page.locator('.compose .chip').count())throw Error('CROSS_CONTEXT_CHAT')
  const articles=page.locator('.history article')
  await articles.first().waitFor()
  if(await articles.count()!==Math.min(count,20))throw Error('CROSS_CONTEXT_PAGE')
  const found=hits((await articles.allTextContents()).join('\n'),entries)
  if(found)throw Error('CROSS_CONTEXT_MARKER')
  return found
}

/** 按原侧栏项目身份分别复核两个负责人保存的本地输入。先查甲后查乙，再显式回主会话，返回实际回查数。 */
export async function recheck(page,entries,count){
  let checked=0
  for(const [i,entry] of entries.entries()){
    await inspect(page,entry,entries[1-i])
    checked++
  }
  await cleanChat(page,entries,count)
  return checked
}

/** 只在本轮空组织创建两项。合成历史由原安装包初始化；本地驱动不直接读写数据库、不生成任何个人历史。 */
export async function prepareLocal(page,entries,count){
  await cleanChat(page,entries,count)
  await button(page,'AI 组织').waitFor()
  if(await page.locator('nav.side [data-scope-id]').count()!==0)throw Error('CROSS_CONTEXT_PROJECTS')
  for(const entry of entries)await create(page,entry)
  // 两个本地范围必须真实存在且互异；防止先后两次实际覆盖了同一项目。
  if(entries[0].id===entries[1].id||await page.locator('nav.side [data-scope-id]').count()!==2)
    throw Error('CROSS_CONTEXT_PROJECTS')
  const checked=await recheck(page,entries,count)
  return {同一公共身份:true,无目录项目:entries.length,独立任职草稿:entries.length,同名资料标题:true,
    任职规则:0,目录授权:0,投递前回查:checked,本机阶段调用:0,主会话空稿:true}
}
