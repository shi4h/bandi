// 仅由本轮独立审批服务构建注入，主进程、普通服务和既有演练包不具备此造样入口。
export {seedAuth as __AUTH_SEED__} from './authFixture'
