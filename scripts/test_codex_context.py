"""只用进程内合成标识模拟四消息模板和客户端角色，既不启动实际程序，也不提供配置入口。"""
import hashlib
import json
import sys
from pathlib import Path
import unittest
from unittest.mock import patch
from uuid import uuid4
from . import codex_context as context
from . import codex_probe as c
from .test_codex_probe import fixture


TOOLS = ['本机模拟']*5
TOOL_DIGEST = hashlib.sha256(json.dumps(TOOLS, sort_keys=True).encode()).hexdigest()


def message(root, prompt, *, thread=None, turn=None):
    """构造两层归属均可核对的全新虚构请求，线程和回合参数只供重放反例使用。"""
    _, _, body = fixture()
    thread, turn = thread or str(uuid4()), turn or str(uuid4())
    common = dict(thread_id=thread, session_id=thread, root_turn_id=turn, turn_id=turn)
    installation = str(uuid4())
    # 额外元数据仅用于比较客户端声明，不能作为授予宿主操作的依据。
    detail = dict(common, installation_id=installation, agent_name='/root', window_id=thread+':0', window_number=0,
                  context_window_id=str(uuid4()), request_kind='turn', history_initialization='new',
                  sandbox='seatbelt' if sys.platform == 'darwin' else 'none', sandbox_mode='read-only',
                  auto_review_enabled=False, analytics_enabled=False,
                  node_repl_auto_review_required=False, node_repl_disabled=False, turn_started_at_unix_ms=1,
                  model='gpt-5.4')
    metadata = dict(common, originator='bandi_local_check')
    metadata['x-codex-window-id'] = thread+':0'
    metadata['x-codex-turn-metadata'] = c.encode(detail).decode()
    metadata['x-codex-installation-id'] = installation
    # 不同批次的模板顺序可以变化，业务问题和消息位置仍与实际收件约定一致。
    body.update(model='gpt-5.4', tools=TOOLS.copy(), tool_choice='auto', parallel_tool_calls=True,
                reasoning={'summary':'auto'}, include=['reasoning.encrypted_content'],
                client_metadata=metadata, prompt_cache_key=thread)
    body['input'][2]['content'][0]['text'] += str(root)
    body['input'][3]['content'][0]['text'] = prompt
    return body


class ContextTests(unittest.TestCase):
    """原生回合匹配、独立上下文和固定工具模板是相互独立的判据。"""

    def test_match_launch(self):
        """即使客户端内部字段彼此相同，仍要匹配本次 app-server 刚刚返回的两个标识。"""
        body = message(Path('本机'), '控制题')
        meta = body['client_metadata']
        thread, turn = meta['thread_id'], meta['turn_id']
        c.bind_local_request(body, thread, turn)
        for ids in [(turn,thread), ('其他',turn), (thread,'其他')]:
            with self.assertRaisesRegex(ValueError, 'TURN_SCOPE'):
                c.bind_local_request(body, *ids)
        # 不论冒用的是来源线程还是根回合都须停止，不能只检查其中一个。
        for key in ('thread_id','session_id','turn_id','root_turn_id'):
            changed = dict(body, client_metadata=dict(meta, **{key:'另一份'}))
            with self.assertRaisesRegex(ValueError, 'TURN_SCOPE'):
                c.bind_local_request(changed, thread, turn)

    @patch.object(context, 'TOOL_DIGEST', TOOL_DIGEST)
    def test_repeat(self):
        """更换目录和其他标识仍不可复用线程、缓存或回合，失败不登记为一份成功样本。"""
        a, b = Path('甲'), Path('乙')
        batch = context.LocalContexts()
        source = message(a, '来源')
        batch.observe(source, a)
        meta = source['client_metadata']
        for case in ('turn','thread'):
            repeated = message(b, '任务', **{case:meta[case+'_id']})
            with self.assertRaisesRegex(ValueError, 'CONTEXT_REUSE'):
                batch.observe(repeated, b)
        batch.observe(message(b, '任务'), b)
        self.assertEqual(len(batch.roots), 2)

    @patch.object(context, 'TOOL_DIGEST', TOOL_DIGEST)
    def test_metadata(self):
        """嵌套字段的撤销串入、伪布尔、续接、未核实形态和重复字段一律拒绝。"""
        root = Path('虚构甲')
        for patch_row in [dict(analytics_enabled=0), dict(history_initialization='resume'),
                          dict(previous='MEM-未选'), dict(thread_id=str(uuid4())), dict(sandbox_mode='full-access'),
                          dict(sandbox='none' if sys.platform == 'darwin' else 'seatbelt'), None]:
            body = message(root, '提交')
            meta = body['client_metadata']
            raw = meta['x-codex-turn-metadata']
            # 即使解析器最终会看到正确的 thread_id，首个被覆盖的同名字段也应阻止本次收件。
            if patch_row:
                raw = json.dumps(dict(json.loads(raw), **patch_row))
            else:
                raw = '{"thread_id":"撤销标记",'+raw[1:]
            meta['x-codex-turn-metadata'] = raw
            with self.assertRaises(ValueError):
                context.LocalContexts().observe(body, root)
