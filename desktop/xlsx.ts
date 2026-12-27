import {inflateRawSync,crc32} from 'node:zlib'

export type Part={location:string;text:string;uncertain?:boolean}

/** 仅解压工作簿需要的 XML，禁止写盘、加密、重复成员和超过预算的归档。 */
function entries(bytes:Buffer) {
  const end=bytes.lastIndexOf(Buffer.from('504b0506','hex'))
  if (end<0 || bytes.readUInt16LE(end+10)>256) throw Error()
  let offset=bytes.readUInt32LE(end+16), budget=4*1024*1024
  const result=new Map<string,string>()
  for (let i=0;i<bytes.readUInt16LE(end+10);i++) {
    // 使用中央目录的长度，兼容采用数据描述符的压缩包。
    if (bytes.readUInt32LE(offset)!==0x02014b50) throw Error()
    const header=offset
    const length=bytes.readUInt16LE(header+28)
    const name=bytes.toString('utf8',header+46,header+46+length)
    offset+=46+length+bytes.readUInt16LE(header+30)+bytes.readUInt16LE(header+32)
    // 从不跟随归档外链接，也不载入宏或嵌入对象。
    if (!/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(name)) continue
    if (result.has(name) || bytes.readUInt16LE(header+8)&1 || budget<=0) throw Error()
    const data=unpack(bytes,header,budget)
    budget-=data.length
    result.set(name,new TextDecoder('utf-8',{fatal:true}).decode(data))
  }
  return result
}

/** 按中央目录定位本地块，仅接受存储和 deflate，长度与校验值均匹配才可用于定位。 */
function unpack(bytes:Buffer,header:number,budget:number) {
  const local=bytes.readUInt32LE(header+42), method=bytes.readUInt16LE(header+10)
  if (bytes.readUInt32LE(local)!==0x04034b50 || ![0,8].includes(method)) throw Error()
  const start=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28)
  const raw=bytes.subarray(start,start+bytes.readUInt32LE(header+20))
  // 实际解压也限制输出，不能信任工作簿声明的大小。
  const data=method===0?raw:inflateRawSync(raw,{maxOutputLength:budget})
  if (data.length>budget || data.length!==bytes.readUInt32LE(header+24) ||
      crc32(data)!==bytes.readUInt32LE(header+16)) throw Error()
  return data
}

type Element={tag:string;attrs:Record<string,string>;text:string;children:Element[]}

/** 仅解码内置字符和数字实体，不解析任何外部定义。 */
function decode(value:string) {
  const known:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}
  return value.replace(/&(?:(amp|lt|gt|quot|apos)|#(x[\da-fA-F]+|\d+));|&/g,(_,key,num)=>{
    if (key) return known[key]
    if (!num) throw Error()
    return String.fromCodePoint(num.startsWith('x')?parseInt(num.slice(1),16):Number(num))
  })
}

/** 读取静态 SpreadsheetML 子集，严格配对标签，遇到声明、未支持的语法或异常深度整份拒绝。 */
function xml(source:string|undefined) {
  if (!source) throw Error()
  const stack:Element[]=[{tag:'',attrs:{},text:'',children:[]}]
  const token=/<\/?[\w:.-]+(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>|[^<]+/y
  const body=source.replace(/^\s*<\?xml\s[^?]*\?>/,'')
  let count=0
  while (token.lastIndex<body.length) {
    const item=token.exec(body)?.[0]
    if (!item || stack.length>48 || ++count>100000) throw Error()
    const top=stack.at(-1)!
    // 单元格文本不渲染为 HTML，控制标记不解释为指令。
    if (item[0]!=='<') {top.text+=decode(item);continue}
    const tag=item.match(/^<\/?([\w:.-]+)/)![1]
    if (item.startsWith('</')) {
      if (top.tag!==tag) throw Error()
      stack.pop()
      continue
    }
    // 保留命名空间前缀以核对 r:id，重复属性无法确定来源。
    const attrs:Record<string,string>=Object.create(null)
    for (const attr of item.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      if (attr[1] in attrs) throw Error()
      attrs[attr[1]]=decode(attr[2]??attr[3])
    }
    const node={tag,attrs,text:'',children:[]}
    top.children.push(node)
    if (!item.endsWith('/>')) stack.push(node)
  }
  if (stack.length!==1 || stack[0].children.length!==1 || stack[0].text.trim()) throw Error()
  return stack[0].children[0]
}

/** 只取直接子节点，避免从扩展元数据误认出另一个工作表行。 */
function children(node:Element,tag:string) {
  return node.children.filter(n=>n.tag===tag)
}

/** 合并普通和富文本的可见文字，不取注音或超链接目标。 */
function literal(node:Element) {
  return [...children(node,'t'),...children(node,'r').flatMap(n=>children(n,'t'))].map(n=>n.text).join('')
}

/** 单元格只返回确定的静态内容。公式和错误值连缓存结果也不采用。 */
function value(cell:Element,strings:string[]) {
  const type=cell.attrs.t
  if (children(cell,'f').length || type==='e') return undefined
  if (type==='inlineStr') return literal(children(cell,'is')[0])
  const raw=children(cell,'v')[0]?.text
  if (raw===undefined) return ''
  // 共享字符串必须按索引解析，带格式的数字不猜测日期或货币。
  if (type==='s') return /^\d+$/.test(raw)?strings[Number(raw)]:undefined
  if (type==='b') return raw==='1'?'TRUE':raw==='0'?'FALSE':undefined
  if (type==='str'||type==='d') return raw
  return (!type||type==='n')&&!cell.attrs.s?raw:undefined
}

/** 从真实行号定位，保留空行造成的间隔，避免第六行错配到第六个非空记录。 */
function rowPart(row:Element,sheet:string,strings:string[],remaining:number):Part {
  const id=row.attrs.r
  if (!/^[1-9]\d{0,6}$/.test(id)) throw Error()
  const texts:string[]=[]
  let uncertain=false
  for (const cell of children(row,'c')) {
    const ref=cell.attrs.r
    if (!/^[A-Z]{1,3}\d+$/.test(ref) || ref.replace(/^[A-Z]+/,'')!==id) throw Error()
    const text=value(cell,strings)
    // 未确认值可预览提示，不可作为已知内容提交。
    if (text===undefined) uncertain=true
    const label=ref+'  '+(text??'待核实')
    remaining-=label.length+3
    if (remaining<0) throw Error()
    if (text!=='') texts.push(label)
  }
  return {location:sheet+' · 第 '+id+' 行',text:texts.join(' ｜ '),uncertain}
}

/** 通过工作簿内部关系核对表名与文件，禁止根据工作表排列猜测位置。 */
export function workbook(bytes:Buffer) {
  const files=entries(bytes)
  const sheets=children(xml(files.get('xl/workbook.xml')),'sheets')[0]
  const links=children(xml(files.get('xl/_rels/workbook.xml.rels')),'Relationship')
  const shared=files.get('xl/sharedStrings.xml')
  const strings=shared?children(xml(shared),'si').map(literal):[]
  const parts:Part[]=[], seen=new Set<string>()
  let remaining=120000
  for (const sheet of children(sheets,'sheet')) {
    const linksTo=links.filter(n=>n.attrs.Id===sheet.attrs['r:id'])
    const link=linksTo[0]?.attrs
    if (linksTo.length!==1 || link.TargetMode==='External' || !sheet.attrs.name || sheet.attrs.name.length>31 || (sheet.attrs.state && sheet.attrs.state!=='visible')) throw Error()
    // 只读内嵌工作表。外部路径、重复指向或同一位置重复出现都拒绝。
    const path=link.Target.startsWith('/')?link.Target.slice(1):'xl/'+link.Target
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path) || seen.has(path)) throw Error()
    seen.add(path)
    const data=children(xml(files.get(path)),'sheetData')[0]
    for (const row of children(data,'row')) {
      // 隐藏行不应在整表引用中被悄悄带入，当前子集拒绝无法完整确认的工作表。
      if (row.attrs.hidden==='1' || row.attrs.hidden==='true') throw Error()
      const part=rowPart(row,sheet.attrs.name,strings,remaining)
      if (!part.text) continue
      if (seen.has(part.location) || parts.length>=1000) throw Error()
      seen.add(part.location)
      remaining-=part.text.length
      parts.push(part)
    }
  }
  return parts
}
