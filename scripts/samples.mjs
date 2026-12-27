import {deflateRawSync,crc32} from 'node:zlib'
import {join} from 'node:path'
import {writeFileSync} from 'node:fs'

/** 在临时目录内生成 09 周报样本，第四项故意使用非法 UTF-8。 */
export function samples(root) {
  const paths=['周一例会.md','周三评审.md','本周任务清单.xlsx','不可读.md'].map(name=>join(root,name))
  writeFileSync(paths[0],'例会记录\n\n讨论上线时间。\n\n计划 6 月 18 日上线，周三再核对准备情况。')
  writeFileSync(paths[1],'周三评审\n\n议题\n\n上线安排\n\n进度核对\n\n建议改到 6 月 20 日，等产品负责人确认。')
  writeFileSync(paths[3],Buffer.from([255]))
  // 工作表是稀疏行，公式附带错误缓存，不能误取。
  const ns='http://schemas.openxmlformats.org/'
  const main=ns+'spreadsheetml/2006/main'
  const rel=ns+'officeDocument/2006/relationships'
  const pkg=ns+'package/2006/relationships'
  const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.'
  writeFileSync(paths[2],zip({
    '[Content_Types].xml':`<Types xmlns="${ns}package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}worksheet+xml"/></Types>`,
    '_rels/.rels':`<Relationships xmlns="${pkg}"><Relationship Id="r1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="工作表 1" sheetId="1" r:id="r1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':`<Relationships xmlns="${pkg}"><Relationship Id="r1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml':`<worksheet xmlns="${main}"><sheetData>
      <row r="6"><c r="A6" t="inlineStr"><is><t>上线准备清单已完成首轮核对，最终日期待确认。</t></is></c></row>
      <row r="9"><c r="A9"><f>1+1</f><v>99999</v></c></row></sheetData></worksheet>`
  }))
  return paths
}

/** 生成最小测试包，写入中央目录和真实校验值，避免依赖外部办公软件。 */
function zip(files) {
  const body=[],directory=[]
  let offset=0
  for(const [file,xml] of Object.entries(files)) {
    const name=Buffer.from(file), data=Buffer.from(xml), bytes=deflateRawSync(data)
    const local=Buffer.alloc(30),entry=Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20,4)
    // 仅使用 deflate，局部信息同步到中央目录。
    local.writeUInt16LE(8,8)
    local.writeUInt32LE(crc32(data),14)
    local.writeUInt32LE(bytes.length,18)
    local.writeUInt32LE(data.length,22)
    local.writeUInt16LE(name.length,26)
    // 记录每个 XML 的原始偏移，工作簿无需临时解压。
    entry.writeUInt32LE(0x02014b50)
    local.copy(entry,6,4)
    entry.writeUInt32LE(offset,42)
    body.push(local,name,bytes)
    directory.push(entry,name)
    offset+=local.length+name.length+bytes.length
  }
  const end=Buffer.alloc(22),central=Buffer.concat(directory)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(directory.length/2,8)
  end.writeUInt16LE(directory.length/2,10)
  end.writeUInt32LE(central.length,12)
  end.writeUInt32LE(offset,16)
  return Buffer.concat([...body,central,end])
}
