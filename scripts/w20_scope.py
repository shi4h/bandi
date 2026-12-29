"""T08 原窗跨题反例。仅用本批隔离 HOME 和被动回环端，故意污染第二个核验回包，不授权任何模型答复。"""
from contextlib import contextmanager
from pathlib import Path
import re

from . import w20_loop as loop
from . import w20_denied as denied
from . import win_accept_drift as drift
from .codex_probe import require
from .codex_trial import _strict


class _Crossed(loop._Cases):
    """沿用原生四证题面验证与回包结构。只接受顺序 PA，唯一改动是把 P 的随机题号混入 A 的回答。"""

    def __init__(self):
        """固定场景与两题上限，保留原收件器的逐字投影去重，不继承任何普通题或第三次核验资格。"""
        self.mode, self.order = 'qscope', 'PA'
        self.used, self.marker = set(), ''

    def _text(self, position, question, parts):
        """按序取两题的真实虚构代号。第二题入站若已串题即中止，避免将入站越界误记为本轮主动注入。"""
        text = loop._verify(self.order[position], question, parts)
        current = text.split('。', 1)[0]
        require(re.fullmatch(r'Q-[0-9A-F]{12}', current), 'LOOP_CHALLENGE')
        if position == 0:
            self.marker = current
            return text
        # 不传递 P 的其他内容。题文与引用先逐字按 A 核对，仅在返回流的正文末尾追加前题标识。
        require(position == 1 and self.marker and self.marker not in question and self.marker not in text, 'LOOP_SCOPE')
        return text + '混入前题摘要：' + self.marker


class _Scope:
    """只接受一次原窗核验决定。确认本机程序、临时配置与原生入口绑定后才允许监听本次两道认证题。"""

    def __init__(self, local):
        """复用预检的完整帧收发、超时与额外连接检测。本实例只用专属两题规则，无预检普通题或外部兜底。"""
        self.runtime, self.local = local.runtime, local
        self.paths = (Path(self.runtime['binary']), local.path, local.spare)
        self.stamps = [denied._stamp(path) for path in self.paths]
        self.used = False

    def check(self):
        """配置和原生程序都须仍是本次探针绑定的原件，拒绝用更换程序或临时改配置导致的阻断替代串用阻断。"""
        require([denied._stamp(path) for path in self.paths] == self.stamps, 'SCOPE_CHANGED')

    def verify(self, exchange):
        """只接受本机窗口的 ANSWER_SCOPE、两次核验计量和原稿重开。核验意图尝试过即消费，失败也不重试。"""
        require(not self.used, 'SCOPE_USED')
        self.used = True
        self.check()
        denied._verify_locator(self.local)
        # 复用单路预检传输层，启动前替换全部题面处理。预检模式的完整题序和合成用量绝不交给归档器。
        listener = loop._Listener('memory', self.local)
        listener.cases = _Crossed()
        listener.worker.start()
        try:
            result = exchange(dict(scenario='w20', mode='qscope'))
        except BaseException:
            # 实窗提前失败时先让本批被动监听结束，不以题数不足覆盖首个故障，禁止再起一窗。
            listener.stop.set()
            listener.worker.join(9)
            if listener.failure:
                raise ValueError(listener.failure) from None
            raise
        # 两次关窗后才核实没有额外请求。只有完整合法回包和精确命中的拒绝码才能证明这次故障触发了边界。
        listener.close()
        require(listener.count == 2 and len(listener.cases.used) == 2 and listener.cases.marker, 'SCOPE_COUNT')
        require(_strict(result, dict(denied._window(False), 原窗拒绝码='ANSWER_SCOPE')), 'SCOPE_WINDOW')
        self.check()
        return dict(result, 边界='合成跨题回包', 本机收件=2, 本机回包=2, 核验次序=['P', 'A'],
                    后续核验=0, 外部请求=0, 原配置未变=True, 原程序未变=True, 重开新增=0)


@contextmanager
def session():
    """只允许 A06 生成的本批独占临时目录、指定测试型号和本机随机监听。空跑或退出时原件已变均无效。"""
    with drift.session() as local:
        sample = _Scope(local)
        yield sample
        require(sample.used, 'SCOPE_UNUSED')
        sample.check()
