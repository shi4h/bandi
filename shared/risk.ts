import type {Authorization} from './authorization'

export type Risk='low'|'medium'|'high'
const sensitive=/auth|permission|权限|登录|login|支付|pay|token|secret|密钥|密码|password|migration|迁移|\.env|package\.json|pnpm-lock|rm -rf|DELETE FROM/i
export const documentPath=/\.(?:md|txt|rst)$/i
const utf8=new TextDecoder('utf-8',{fatal:true})

/** 解码 value（string Git 路径）并去掉 prefix（a/ 或 b/），返回相对路径。无法可靠解码时返回 undefined。 */
function gitPath(value:string,prefix:'a/'|'b/'):string|undefined {
  let path=value
  if(value.startsWith('"')) {
    try {
      // Git 用连续八进制字节表示非 ASCII 字符。先保留转义反斜杠，再按 UTF-8 解码字节组。
      const quoted=value.replace(/\\\\|(?:\\[0-3][0-7]{2})+/g,group=>{
        if(group==='\\\\')return group
        const bytes=group.slice(1).split('\\').map(byte=>parseInt(byte,8))
        return utf8.decode(Uint8Array.from(bytes))
      })
      path=JSON.parse(quoted)
    } catch {return}
  } else if(value.includes('"')||value.includes(' b/'))return
  if(!path.startsWith(prefix)||path.length<=2||/[\0\r\n\uFFFD]/.test(path))return
  return path.slice(2)
}

/** 提取 diff（string Git 补丁）的去重路径 string[]。任何文件头无法解析时返回空数组，避免部分结果获得文档豁免。 */
export function filesFromDiff(diff:string):string[] {
  const files=new Set<string>()
  for(const line of diff.split(/\r?\n/)) {
    if(line.startsWith('diff ')) {
      const pair=/^diff --git ("(?:[^"\\]|\\.)*"|a\/[^"\t]+?) ("(?:[^"\\]|\\.)*"|b\/[^"\t]+)$/.exec(line)
      if(!pair)return []
      const before=gitPath(pair[1],'a/'),after=gitPath(pair[2],'b/')
      if(!before||!after)return []
      files.add(before)
      files.add(after)
    } else if(line.startsWith('+++ ')||line.startsWith('--- ')) {
      const name=line.slice(4).split('\t',1)[0]
      if(name==='/dev/null')continue
      const path=gitPath(name,line.startsWith('+++ ')?'b/':'a/')
      if(!path)return []
      files.add(path)
    }
  }
  return [...files]
}

/** 按 input.files（string[]）、diff（string 补丁）、auth（可选授权开关）返回 Risk 与至多三条原因。 */
export function classifyRisk(input:{files:string[];diff:string;auth?:Omit<Authorization,'quote'>}):{risk:Risk;reasons:string[]} {
  const {files,diff,auth}=input
  const reasons:string[]=[]
  const keyword=sensitive.exec(files.join('\n'))??sensitive.exec(diff)
  if(keyword)reasons.push('高风险关键词：'+keyword[0])
  if(auth?.release||auth?.delete)reasons.push('涉及发布或删除')
  if(files.length>15)reasons.push('改动超过 15 个文件')
  if(diff.length>60000)reasons.push('差异超过 60000 字符')
  if(reasons.length)return {risk:'high',reasons:reasons.slice(0,3)}
  // docs/ 也可能包含构建脚本和可执行示例，仅明确的文本格式享受豁免。
  if(files.length&&diff&&files.every(file=>documentPath.test(file)))
    return {risk:'low',reasons:['仅文档改动']}
  return {risk:'medium',reasons:[files.length?'常规改动或差异不完整':'未识别到改动文件']}
}

type Checks={test:boolean;review:boolean;fixes:number}
/** 根据 policy（Checks 已选验证项）与 risk（Risk）生成验证计划和可选说明，尊重用户关闭的检查。 */
export function verificationPlan(policy:Checks,risk:Risk):Checks&{note?:string} {
  if(risk==='low'&&(policy.test||policy.review))return {test:false,review:false,fixes:policy.fixes,note:'低风险改动（仅文档/文本），跳过独立测试与复核'}
  if(risk==='high'&&policy.review)return {...policy,fixes:Math.max(policy.fixes,1),note:'高风险改动，至少允许 1 次返修'}
  return {...policy}
}
