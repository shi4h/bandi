import type {Engine} from '../admission'

// W17 只核准虚构题的正向分工。角色本身不绑定驱动，真实项目和反向分工必须另行取得证据。
export const trialEngines=Object.freeze({
  proposal:'Codex',supplement:'Codex',review:'Antigravity'
} as const satisfies Record<string,Engine>)
