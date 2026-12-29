import type {LiveCodex} from './liveCodex'
export type {LiveCodex} from './liveCodex'

declare const __NATIVE_WINDOWS_CLI__:boolean

/** 仅历史验证构建可以创建四题问答宿主。用编译期常量隔开依赖，防止组织或早期队列把中转管道装入正式本机服务。 */
export function legacyQuestionHost(...args:ConstructorParameters<typeof LiveCodex>):LiveCodex {
  const Host:typeof LiveCodex|undefined=typeof __NATIVE_WINDOWS_CLI__==='boolean'&&__NATIVE_WINDOWS_CLI__?
    undefined:require('./liveCodex').LiveCodex
  if(!Host)throw Error('CAPABILITY_UNVERIFIED')
  return new Host(...args)
}
