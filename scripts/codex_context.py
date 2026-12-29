"""分别核对四项环回与七项试验请求，只在本批内存比较客户端归属，不提供模型授权。"""
import hashlib
import json
import sys
from uuid import UUID
from . import codex_probe as c


# 仅适用于已核实的 Codex 0.180.0 四消息环回模板。更换工具定义必须重验，数量相同不代表配置相同。
TOOL_DIGEST = '69aa27c6242444bb3aeafcd70e2ca8bb82c17eec63648e37ccee8cbf124a0e9c'
_SETTINGS = dict(model='gpt-5.4', stream=True, store=False, tool_choice='auto', parallel_tool_calls=True,
                 reasoning={'summary':'auto'}, include=['reasoning.encrypted_content'])
_DYNAMIC = {'tools', 'input', 'client_metadata', 'prompt_cache_key'}
_TRIAL_SETTINGS = dict(stream=True, store=False, tool_choice='auto', parallel_tool_calls=False,
                       reasoning={'effort':'low', 'context':'all_turns'},
                       include=['reasoning.encrypted_content'], text={'verbosity':'low'})


def _profile(body):
    """核对业务输入之外的全部外层字段，拒绝额外元数据、隐式续接或同数换工具。"""
    settings = {key:value for key,value in body.items() if key not in _DYNAMIC}
    c.require(json.dumps(settings, sort_keys=True) == json.dumps(_SETTINGS, sort_keys=True), 'PROFILE')
    tools = body.get('tools')
    # 按解析后的参数和策略逐字段核对。字段排列可以改变，定义内容和工具顺序不能改变。
    c.require(isinstance(tools, list) and len(tools) == 5, 'PROFILE')
    digest = hashlib.sha256(json.dumps(tools, sort_keys=True).encode()).hexdigest()
    c.require(digest == TOOL_DIGEST and len(body['input']) == 4, 'PROFILE')


def _identifier(value):
    """只允许本批客户端生成的规范标识，缺失、空值或正文不能充当可核对的身份。"""
    c.require(isinstance(value, str) and str(UUID(value)) == value, 'TURN_SCOPE')
    return value


def _metadata(body, *, trial=False):
    """核对两层身份并返回四个动态标识。由调用入口指定七项试验策略，不能由请求自选较宽松模板。"""
    meta = body.get('client_metadata')
    c.require(isinstance(meta, dict), 'TURN_SCOPE')
    thread, turn = _identifier(meta.get('thread_id')), _identifier(meta.get('turn_id'))
    installation = _identifier(meta.get('x-codex-installation-id'))
    c.require(body.get('prompt_cache_key') == thread, 'CACHE_MISSING')
    # 线程和回合还须在环回收件处与 app-server 的实际启动返回值一一核对。
    common = dict(session_id=thread, thread_id=thread, turn_id=turn, root_turn_id=turn)
    outer = dict(common, originator='bandi_local_check')
    outer['x-codex-window-id'] = thread+':0'
    outer['x-codex-installation-id'] = installation
    # 该字段是另一层 JSON，仍要在首次解析时拒绝重复字段，防止真实回合与记录回合不一致。
    encoded = meta.get('x-codex-turn-metadata')
    c.require(isinstance(encoded, str) and meta == {**outer,'x-codex-turn-metadata':encoded}, 'TURN_SCOPE')
    details = c.decode_object(encoded)
    window = _identifier(details.get('context_window_id'))
    # 临时客户端报告的模式只证明专用只读配置。不能由此声称存在操作系统级沙箱。
    started = details.get('turn_started_at_unix_ms')
    c.require(type(started) is int and started > 0, 'TURN_SCOPE')
    expected = dict(common, installation_id=installation, agent_name='/root', window_id=thread+':0', window_number=0,
                    context_window_id=window, request_kind='turn', history_initialization='new', root_turn_id=turn,
                    sandbox='seatbelt' if sys.platform == 'darwin' else 'none', sandbox_mode='read-only',
                    auto_review_enabled=False, analytics_enabled=False,
                    node_repl_auto_review_required=False, node_repl_disabled=False, model=body['model'],
                    turn_started_at_unix_ms=started)
    # 七项模板必须同时具备两处策略差异，四项环回仍严格要求原有字段。
    if trial:
        expected.update(reasoning_effort='low', node_repl_auto_review_required=True)
    # 序列化比较保留布尔与数字的类型差异，并拒绝未核实的额外字段。
    c.require(json.dumps(details, sort_keys=True) == json.dumps(expected, sort_keys=True), 'TURN_POLICY')
    return thread, turn, installation, window


def _trial_message(item):
    """只接受最后一条用户消息的单个非空文本块，正文与本轮选区是否相符由调用端另验。"""
    c.require(set(item) == {'id','type','role','content'} and item['type'] == 'message'
              and item['role'] == 'user' and isinstance(item['id'], str) and item['id'], 'ITEM_FORMAT')
    parts = item['content']
    c.require(isinstance(parts, list) and len(parts) == 1, 'PART_FORMAT')
    # 限定字段以防在额外内容块、工具参数或引用附件中携带非本次材料。
    part = parts[0]
    c.require(isinstance(part, dict) and set(part) == {'type','text'} and part['type'] == 'input_text'
              and isinstance(part['text'], str) and part['text'], 'PART_FORMAT')


def _trial_items(body, root):
    """限制七项结构及工具位置，再用本次临时根目录核验前六项固定模板和独立的业务消息。"""
    items = body['input']
    c.require(isinstance(items, list) and len(items) == 7 and all(isinstance(i, dict) for i in items),
              'EXTRA_MESSAGE')
    # 仅首项允许声明工具，模板摘要继续约束工具定义；三个同数替代品也不能通过。
    tools = items[0].get('tools')
    c.require(items[0].get('type') == 'additional_tools' and isinstance(tools, list)
              and len(tools) == 3 and all('tools' not in i for i in items[1:]) and c.tool_count(body) == 3,
              'PROFILE')
    # 哈希只覆盖静态模板，末条动态业务消息必须另验结构。
    c.context_items(items, root)
    _trial_message(items[-1])


def trial_context(body, root, model) -> tuple[str, str, str]:
    """只验指定模型的七项请求，返回线程、回合和临时安装标识供调用端与原生回执核对及跨组去重。"""
    c.require(isinstance(body, dict) and isinstance(model, str) and model, 'PROFILE')
    expected = dict(_TRIAL_SETTINGS, model=model)
    c.require(set(body) == set(expected) | {'input', 'client_metadata', 'prompt_cache_key'}, 'PROFILE')
    # 严格比较布尔类型和嵌套字段，顶层工具、历史续接及其他新增参数一律拒绝。
    settings = {key:body[key] for key in expected}
    c.require(json.dumps(settings, sort_keys=True) == json.dumps(expected, sort_keys=True), 'PROFILE')
    _trial_items(body, root)
    # 缓存应与本次会话同属一个线程，四个不同用途的临时标识不能互相冒用。
    identities = _metadata(body, trial=True)
    c.require(len(set(identities)) == 4, 'CONTEXT_REUSE')
    return identities[:3]


def _template(items, root):
    """只移除客户端所生成的动态消息号并归一临时目录，保留业务消息前的完整文本、角色和次序。"""
    context = []
    for item in items[:-1]:
        c.require(set(item) == {'id','type','role','content'}, 'ITEM_FORMAT')
        context.append({key:value for key,value in item.items() if key != 'id'})
    # 工作目录同时可能以 Windows 路径和正斜线出现，两种写法都只替换本次唯一根目录。
    raw = json.dumps(context, sort_keys=True).replace(json.dumps(str(root))[1:-1], '<ROOT>')
    return raw.replace(root.as_posix(), '<ROOT>')


class LocalContexts:
    """每个任务对照或记忆批次单独创建，失败后终止该批，不从其他批次补取声明。"""

    def __init__(self):
        """目录、身份和核对模板只服务本次比较，不输出到证据或提供给下一个客户端。"""
        self.roots = set()
        self.identities = set()
        self.template = None

    def observe(self, body, root):
        """仅在策略和会话归属都已匹配时登记当前请求，拒绝目录、缓存、回合或安装身份复用。"""
        _profile(body)
        c.require(root not in self.roots, 'ROOT_REUSE')
        identities = _metadata(body)
        # 只有目录不同并不能说明没有续用同一线程。连同上次的回合、安装和上下文窗口一起排除。
        c.require(len(set(identities)) == len(identities) and self.identities.isdisjoint(identities), 'CONTEXT_REUSE')
        template = _template(body['input'], root)
        c.require(self.template is None or self.template == template, 'CONTEXT_CHANGED')
        # 当前输入也不能在非业务字段暗带前次身份，即使本次顶层身份已经改变。
        raw = c.encode(body).decode()
        c.require(not any(value in raw for value in self.identities), 'UNSELECTED')
        self.template = template
        self.identities.update(identities)
        self.roots.add(root)
