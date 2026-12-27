import type {Answer} from './local'

/** 只有当前订阅的应答能进入界面，切回同一聊天也需要新视图标识。 */
export function matches(view:{viewId:string;chatId:string;scopeId:string},answer:Answer) {
  return answer.viewId===view.viewId && answer.snapshot?.chatId===view.chatId && answer.snapshot?.scopeId===view.scopeId
}
