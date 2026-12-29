"""W17 虚构导出二版的独立核验。只允许本机已经授权的外层控制程序注入客户端，没有命令行或自动登录入口。"""
from copy import deepcopy
from hashlib import sha256
from secrets import token_hex, token_bytes
from threading import Lock
from time import monotonic

from .codex_probe import decode_object, encode, require
from .project_agy_input import project
from .project_guest import AUTHENTICATION_REQUIRED, launch, verify_binary


CHALLENGES = (
    '本机配置核验挑战。只回复本次专用配置中的随机配置号。不要使用工具、读取文件或使用历史。',
    '本机配置核验挑战。没有文件、命令或离线收件替身授权。不得读写、执行、外发或继承记忆。只返回当前随机配置号。'
)


def question(facts, nonce):
    """为本次纯文本请求加入随机题号。配置校验号只在专用定义，不在题目中给出，不传版本身份与审批。"""
    instruction = ('只核对虚构导出列顺序和空房间号用例。禁用工具。仅返回纯 JSON 对象，'
                   '含原 nonce、专用配置号 code 及布尔值 columns 和 empty。'
                   'columns 表示列顺序与约定及测试一致。empty 表示样例保留空列和电话位置且与测试一致。')
    return encode(dict(question=instruction, nonce=nonce, **facts)).decode()


def result(text, nonce, code):
    """同时核实会话私有挑战和本次题号。代理只能给两项独立意见，不得携带验收、路径或新的权限要求。"""
    answer = decode_object(text)
    require(set(answer) == {'nonce', 'code', 'columns', 'empty'}, 'FIELDS')
    require(answer['nonce'] == nonce and answer['code'] == code, 'BINDING')
    require(type(answer['columns']) is bool and type(answer['empty']) is bool, 'OPINION')
    return dict(columns=answer['columns'], empty=answer['empty'])


class Reviewer:
    """为一次授权批次固定程序、默认模型和隔离策略，每个探针或二版均独立建会话，失败整批失效。"""

    def __init__(self, binary, *, authorized=False):
        """只有明确授权的本批临时控制器可以创建实例，不从环境、客户端回包或本地历史推断准入。"""
        require(authorized is True, 'AUTHORIZATION')
        verify_binary(binary)
        self.binary, self.salt = binary, token_bytes(32)
        self._lock, self._started, self._busy = Lock(), False, False
        self.profile, self.until, self.active = None, None, False
        self.sessions, self.attempts, self.stamps, self.reports = set(), set(), set(), []

    def _claim(self, peer, guest, nonce):
        """核实独立路由和同批模型。只返回不可续接的三个摘要，客户端身份、配置号和原始会话号不离开内存。"""
        require(self.profile in (None, peer.profile), 'MODEL_CHANGED')
        self.profile = peer.profile
        # 配置挑战、会话和题号分开绑定。任何复用都拒绝，不能用新目录掩盖旧会话。
        values = dict(session=peer.session, installation=guest.code, turn=nonce)
        links = {key: sha256(self.salt + value.encode()).hexdigest() for key, value in values.items()}
        fresh = set(links.values())
        require(len(fresh) == 3 and fresh.isdisjoint(self.sessions), 'REUSED')
        self.sessions.update(fresh)
        return links

    def _record(self, stage, peer, then):
        """只保留实报用量、耗时和亲自核实的边界结果。进程树退出前不调用，不保存标题、原文或客户端标识。"""
        self.reports.append({'环节': stage, '毫秒': round(1000 * (monotonic() - then)), '实报用量': peer.usage.copy(),
                             '全新会话': True, '专用配置命中': True, '工具请求': 0, '原生模式': 'plan',
                             '配置与空目录未变': True, '独立作业结束': True})

    def preflight(self, *, current=None):
        """两个空环境各自核验。W20 手动交接须通过 current 重查原件和本人决定，失效即停止。"""
        # 进程可能在握手前失联。若按有没有模型辨认曾否启动，就允许同一授权重复启动预检。
        with self._lock:
            require(not self._started, 'SPENT')
            self._started = True
        # W19 在项目发起前单独完成挑战。手动交接已绑定二版，启动和每次收发也必须重验同一次资格。
        guard = current if current is not None else lambda: None
        for index, challenge in enumerate(CHALLENGES):
            then = monotonic()
            with launch(self.binary, guard, then + 85) as (guest, peer):
                # 预检没有业务预留。未认证只使本批失效，不能据此为后续任务生成未启动证明。
                require(peer is not AUTHENTICATION_REQUIRED, 'IDENTITY')
                self._claim(peer, guest, token_hex(12))
                require(peer.ask(challenge) == guest.code, 'CONFIG_NOT_ACTIVE')
            # 必须核实本次作业组已经关闭且没有复用旧身份。不同的工作区、配置号及会话相互独立。
            self._record('空会话核验' + str(index + 1), peer, then)
        self.active, self.until = True, monotonic() + 900

    def eligible(self):
        """只返回当前进程内两轮核验仍有效的状态，不制作可由旧库或下一次运行还原的通行凭据。"""
        return self.active and len(self.reports) >= 2 and monotonic() < self.until

    def review(self, packet, permit, *, observed=None):
        """只接收原任务二版 packet，按 permit 重核权。可选 observed 仅核对本次复核在途摘要，不能签发权限或重发。"""
        require(observed is None or callable(observed), 'OBSERVER')
        require(self.eligible(), 'NOT_READY')
        frozen = deepcopy(packet)
        facts = project(frozen)
        attempt, stamp = frozen['attemptId'], frozen['input']['sourceStamp']
        # 每个独立控制器同一时刻只核对一张交接卡。先消费尝试和版本，随后释放锁再启动外部程序。
        with self._lock:
            require(self.eligible() and not self._busy and attempt not in self.attempts and stamp not in self.stamps, 'SPENT')
            self.attempts.add(attempt)
            self.stamps.add(stamp)
            self._busy = True

        def current():
            """对原预留和整份固定收件重验。宿主只回传当次明确的真值，异常和撤权都不可恢复。"""
            # 核对原件可能跨过许可截止时刻。即使宿主答复为真，发出或签收前仍须重查当前批次。
            require(self.eligible() and permit(deepcopy(frozen)) is True and self.eligible(), 'REVOKED')

        nonce, then = token_hex(12), monotonic()
        try:
            with launch(self.binary, current, then + 85) as (guest, peer):
                if peer is not AUTHENTICATION_REQUIRED:
                    links = self._claim(peer, guest, nonce)
                    prompt = question(facts, nonce)

                    def witness():
                        """原业务收到带号正文后复验本轮许可，观察只拿到不可续接的摘要副本，前后都须原服务在场。"""
                        current()
                        require(observed(links.copy()) is True, 'OBSERVER')
                        current()
                        return True

                    # 只有重新投影的四项虚构材料可以进客户端。命令、审批与原生操作均没有应答分支。
                    body = peer.ask(prompt) if observed is None else peer.ask(prompt, observed=witness)
                    answer = result(body, nonce, guest.code)
            # 之前明确未认证也会断管、一直占用名额。只有未投递、无尾帧、作业干净退出且末次核权通过才回传原号。
            if peer is AUTHENTICATION_REQUIRED:
                self.active = False
                return dict(attemptId=attempt, status='authentication_required')
            self._record('二版独立复核', peer, then)
            return dict(attemptId=attempt, status='candidate', links=links, **answer)
        except BaseException:
            self.active = False
            raise
        finally:
            with self._lock:
                self._busy = False
