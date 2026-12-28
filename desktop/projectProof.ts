import {z} from 'zod'

const digest=z.string().regex(/^[0-9a-f]{64}$/)
const linkage=z.object({thread:digest,turn:digest,installation:digest}).strict()
const proof=z.object({attemptId:z.string().uuid(),case:z.string().regex(/^W17-(?:L-)?[a-f0-9]{16}$/),links:linkage}).strict()
export type ProjectProof=z.infer<typeof proof>

/** 仅核对独立控制器传来的本批摘要。题号和宿主尝试必须一致，追加还要排除原生线程、回合或安装标识复用。 */
export function verifyLinks(raw:unknown,attemptId:string,caseId:string,previous?:ProjectProof) {
  const current=proof.parse(raw)
  const prior=previous?Object.values(previous.links):[]
  if (current.attemptId!==attemptId||current.case!==caseId||new Set([...prior,...Object.values(current.links)]).size!==prior.length+3)
    throw Error('REVISION_CONFLICT')
  return current
}
