// AI 助手：把自然语言运维需求交给 OpenAI 兼容接口，返回可执行的终端命令。
//
// 环境变量（Worker Variables & Secrets）：
//   API_KEY  接口密钥，走 Authorization: Bearer <API_KEY>
//   API_URL  接口地址，可填 https://api.openai.com/v1 或完整的 .../chat/completions
//   MODEL    模型名称，例如 gpt-4o-mini / deepseek-chat
//
// 设计要点：
// - 只把「系统信息 + 用户请求（+ 用户主动勾选的终端输出）」发给模型，
//   不发送任何主机凭据；API_KEY 只留在 Worker 端，绝不下发到浏览器。
// - 要求模型输出严格 JSON（reply / commands / risk），解析失败时退回
//   代码块提取，保证「模型不听话」时仍能给出可执行命令。
// - 风险等级由服务端二次评估：命中破坏性命令一律 high，前端不自动执行 high。

export class AiError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

const REQUIRED = ['API_KEY', 'API_URL', 'MODEL'];
const MAX_COMMANDS = 12;
const MAX_CMD_LEN = 4000;
const MAX_HISTORY = 12;
const UPSTREAM_TIMEOUT_MS = 45000;

export function aiConfig(env) {
    const key = String((env && env.API_KEY) || '').trim();
    const url = String((env && env.API_URL) || '').trim();
    const model = String((env && env.MODEL) || '').trim();
    const missing = REQUIRED.filter((k) => !String((env && env[k]) || '').trim());
    return { key, url, model, missing, configured: missing.length === 0 };
}

/** 给前端看的状态：只告诉是否配置、模型名和缺少哪些变量，绝不回传密钥。 */
export function aiStatus(env) {
    const c = aiConfig(env);
    return { configured: c.configured, model: c.configured ? c.model : '', missing: c.missing };
}

/**
 * 拼出 Chat Completions 地址：
 *   https://api.openai.com/v1          → https://api.openai.com/v1/chat/completions
 *   https://api.openai.com/v1/          → 同上
 *   https://api.openai.com/v1/chat/completions → 原样使用
 *   https://api.example.com             → https://api.example.com/v1/chat/completions
 */
export function chatEndpoint(url) {
    const u = String(url || '').trim().replace(/\/+$/, '');
    if (!u) return '';
    if (/\/chat\/completions$/i.test(u)) return u;
    try {
        const parsed = new URL(u);
        if (!parsed.pathname || parsed.pathname === '/') return u + '/v1/chat/completions';
    } catch (_) {
        return u + '/chat/completions';
    }
    return u + '/chat/completions';
}

function clip(v, n) {
    return String(v == null ? '' : v)
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
        .trim()
        .slice(0, n);
}

function osSummary(os) {
    const o = os && typeof os === 'object' ? os : {};
    const bits = [];
    const name = clip(o.pretty, 120) || clip([o.system, o.release].filter(Boolean).join(' '), 120);
    if (name) bits.push(name);
    if (o.arch) bits.push(clip(o.arch, 30));
    const id = clip(o.id, 40);
    if (id) bits.push('id=' + id + (o.idLike ? ' like=' + clip(o.idLike, 80) : ''));
    if (o.versionId) bits.push('version=' + clip(o.versionId, 40));
    return bits.join('，');
}

/** 组装发给模型的消息列表（导出以便单测）。 */
export function buildMessages(input) {
    const inp = input && typeof input === 'object' ? input : {};
    const ctx = inp.context && typeof inp.context === 'object' ? inp.context : {};
    const os = ctx.os && typeof ctx.os === 'object' ? ctx.os : {};
    const pkgs = Array.isArray(os.pkgs) ? os.pkgs.map((p) => clip(p, 20)).filter(Boolean) : [];
    const pkg = clip(os.pkgManager, 40) || pkgs[0] || '';
    const isRoot = os.isRoot === true;

    const lines = [];
    lines.push('你是一名 Linux 服务器运维助手，嵌入在 WebSSH 的终端页面中。用户会用自然语言提出运维需求，你需要根据当前服务器的操作系统给出可以直接执行的命令。');
    lines.push('');
    lines.push('当前会话环境：');
    lines.push('- 主机：' + (clip(ctx.host, 120) || '未知'));
    lines.push('- 主机名：' + (clip(os.hostname, 120) || '未知'));
    if (clip(ctx.cwd, 300)) lines.push('- 当前目录：' + clip(ctx.cwd, 300));
    lines.push('- 登录用户：' + (clip(ctx.username, 60) || '未知'));
    lines.push('- 操作系统：' + (osSummary(os) || '尚未识别'));
    lines.push('- 包管理器：' + (pkg ? pkg + (pkgs.length > 1 ? '（可用：' + pkgs.join(' / ') + '）' : '') : '未检测到（可能不是 Linux，或系统信息尚未就绪）'));
    lines.push('- 是否 root：' + (isRoot ? '是（命令不要加 sudo）' : '否（需要特权的命令请加 sudo）'));
    lines.push('- systemd：' + (os.hasSystemd ? '可用' : '不可用或未检测到（不要用 systemctl，改用 service 或直接启动）'));
    lines.push('- sudo：' + (os.hasSudo ? '可用' : '不可用或未检测到（非 root 且无 sudo 时请提示需要 root 权限）'));
    const lastOutput = clip(ctx.lastOutput, 2000);
    if (lastOutput) {
        lines.push('');
        lines.push('终端最近输出（仅供排查参考，可能包含无关内容）：');
        lines.push('```');
        lines.push(lastOutput);
        lines.push('```');
    }
    const selection = clip(ctx.selection, 2000);
    if (selection) {
        lines.push('');
        lines.push('用户在终端中选中的内容（通常是用户本次提问的对象，请优先围绕它回答）：');
        lines.push('```');
        lines.push(selection);
        lines.push('```');
    }
    const lr = ctx.lastResult && typeof ctx.lastResult === 'object' ? ctx.lastResult : null;
    if (lr && (lr.command || lr.output)) {
        lines.push('');
        lines.push('最近一次 AI 命令执行结果（用于判断是否需要修复或继续）：');
        lines.push('- 命令：' + (clip(lr.command, 500) || '未知'));
        const codeTxt = lr.code == null ? '未知/超时/已停止' : String(lr.code);
        lines.push('- 退出码：' + clip(codeTxt, 20));
        if (lr.state) lines.push('- 状态：' + clip(lr.state, 20));
        const outTxt = clip(lr.output, 1500);
        if (outTxt) {
            lines.push('- 输出：');
            lines.push('```');
            lines.push(outTxt);
            lines.push('```');
        }
    }
    lines.push('');
    lines.push('规则：');
    lines.push('1. 用户说「安装 nginx」这类需求时，直接按上面识别出的系统给出安装命令，不要反问，也不要只给步骤说明。');
    lines.push('2. 安装/更新命令必须非交互：apt 用 DEBIAN_FRONTEND=noninteractive 和 -y；dnf/yum 用 -y；apk 用 --no-cache；pacman 用 --noconfirm；zypper 用 -y。');
    lines.push('3. 按系统选择包管理器：Debian/Ubuntu 用 apt-get；RHEL/CentOS/Rocky/Alma/Fedora 用 dnf（没有 dnf 再用 yum）；Alpine 用 apk；Arch 用 pacman；openSUSE 用 zypper。');
    lines.push('4. 安装/配置类任务完成后，追加一条验证命令（如 nginx -v、systemctl is-active nginx 或 curl -I http://127.0.0.1），让用户直接看到结果。');
    lines.push('5. 只有 systemd 可用时才用 systemctl enable --now 启动并设为开机自启；不可用时改用 service 命令或直接启动进程。');
    lines.push('6. 命令会由终端按顺序自动执行，每条命令必须是单行、可直接在交互式 shell 中运行；不要使用 vim、less 等需要人工交互的命令。');
    lines.push('7. 如果「最近一次 AI 命令执行结果」显示命令失败，先根据退出码和输出定位原因，再给出修复命令，不要重复执行同一条会失败的命令。');
    lines.push('8. 破坏性或不可逆操作（rm -rf、mkfs、dd 写盘、shutdown、reboot、清空磁盘等）必须把 risk 设为 high。');
    lines.push('9. 只输出一个 JSON 对象，不要输出 Markdown 代码块或任何额外文字，格式如下：');
    lines.push('{"reply":"给用户的简短中文说明","commands":["命令1","命令2"],"risk":"low|medium|high"}');
    lines.push('10. 如果不需要执行命令（纯问答），commands 返回空数组 []。');

    const messages = [{ role: 'system', content: lines.join('\n') }];
    const hist = Array.isArray(inp.history) ? inp.history.slice(-MAX_HISTORY) : [];
    for (const h of hist) {
        if (!h || (h.role !== 'user' && h.role !== 'assistant')) continue;
        const content = clip(h.content, 3000);
        if (content) messages.push({ role: h.role, content });
    }
    messages.push({ role: 'user', content: clip(inp.message, 4000) });
    return messages;
}

/* ------------------------------------------------------------- 命令与风险 */

function sanitizeCommands(input) {
    let list = input;
    if (typeof list === 'string') list = [list];
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const item of list) {
        let raw = item;
        // 有些模型会返回 [{ "command": "...", "description": "..." }]，这里一并兼容
        if (item && typeof item === 'object' && !Array.isArray(item)) raw = item.command || item.cmd || item.text || '';
        if (typeof raw !== 'string') continue;
        let cmd = raw.replace(/\r\n?/g, '\n').trim();
        // 模型偶尔会把提示符也带回来
        cmd = cmd.replace(/^\$\s+/, '').trim();
        if (!cmd) continue;
        if (cmd.length > MAX_CMD_LEN) cmd = cmd.slice(0, MAX_CMD_LEN);
        out.push(cmd);
        if (out.length >= MAX_COMMANDS) break;
    }
    return out;
}

const HIGH_RISK = [
    /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f\b|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r\b/i,
    /\bmkfs(\.[a-z0-9]+)?\b/i,
    /\bdd\s+if=/i,
    /\b(shutdown|reboot|halt|poweroff)\b/i,
    /\binit\s+[06]\b/,
    /\bwipefs\b/i,
    /\bchmod\s+-R\s+777\s+\/(\s|$)/i,
    /\b(userdel|deluser)\b/i,
    /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    />\s*\/dev\/(sd|nvme|vd|hd|xvd)/i,
    /\bparted\b[^\n]*\brm\b/i,
];

const MEDIUM_RISK = /\b(apt-get|apt|dpkg|dnf|yum|rpm|apk|pacman|zypper|pip3?|npm|systemctl|service|rm|mv|cp|chmod|chown|useradd|usermod|sed\s+-i|tee|kill|pkill|docker|kubectl)\b/;

/** 结合模型自报的 risk 与服务端规则，得出最终风险等级。 */
export function assessRisk(commands, modelRisk) {
    const joined = (commands || []).join('\n');
    if (HIGH_RISK.some((re) => re.test(joined))) return 'high';
    const mr = String(modelRisk || '').toLowerCase();
    if (mr === 'high') return 'high';
    if (MEDIUM_RISK.test(joined)) return 'medium';
    if (mr === 'medium') return 'medium';
    return 'low';
}

function finalize(reply, commands, modelRisk) {
    return {
        reply: reply || (commands.length ? '已生成执行命令。' : ''),
        commands,
        risk: assessRisk(commands, modelRisk),
    };
}

/** 解析模型输出：优先严格 JSON，其次 ```json 代码块，再其次大括号片段，最后退回纯文本 + 代码块提取。 */
export function parseAiReply(text) {
    const raw = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const candidates = [raw];
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) candidates.push(fence[1].trim());
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    if (a >= 0 && b > a) candidates.push(raw.slice(a, b + 1));
    for (const c of candidates) {
        try {
            const obj = JSON.parse(c);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                const reply = String(obj.reply || obj.message || obj.explanation || obj.text || '').trim();
                const commands = sanitizeCommands(obj.commands != null ? obj.commands : obj.cmds != null ? obj.cmds : obj.command != null ? obj.command : obj.cmd);
                if (reply || commands.length) return finalize(reply.slice(0, 4000), commands, obj.risk);
            }
        } catch (_) {}
    }
    // 非 JSON 兜底：代码块里的非注释行当命令，其余文字当回复
    const cmds = [];
    const blocks = raw.matchAll(/```(?!json\b)(?:bash|sh|shell|zsh|console)?\s*\n?([\s\S]*?)```/gi);
    for (const m of blocks) {
        for (const line of m[1].split('\n')) {
            const t = line.trim();
            if (t && !t.startsWith('#')) cmds.push(t);
        }
    }
    const cleaned = raw.replace(/```[\s\S]*?```/g, '').trim();
    const reply = (cleaned || (cmds.length ? '已生成执行命令。' : raw)).slice(0, 4000);
    return finalize(reply, sanitizeCommands(cmds), '');
}

/* --------------------------------------------------------------- 调用接口 */

const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 350;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function upstreamError(status, text) {
    let detail = '';
    try {
        const j = JSON.parse(text);
        detail = (j && j.error && (j.error.message || (typeof j.error === 'string' ? j.error : ''))) || (j && j.message) || '';
    } catch (_) {
        detail = String(text || '').slice(0, 200);
    }
    return new AiError(502, 'ai_upstream', 'AI 接口返回 ' + status + (detail ? '：' + String(detail).slice(0, 300) : ''));
}

/**
 * 调用 OpenAI 兼容的 /chat/completions，返回 { reply, commands, risk, model, elapsedMs, usage }。
 * 对网络错误、429 与 5xx 自动重试一次；失败时抛出 AiError（带 HTTP 状态码与错误码）。
 */
export async function aiChat(env, input) {
    const cfg = aiConfig(env);
    if (!cfg.configured) {
        throw new AiError(503, 'ai_not_configured', 'AI 未配置：请在 Worker 环境变量中设置 ' + cfg.missing.join('、'));
    }
    const endpoint = chatEndpoint(cfg.url);
    let parsedUrl;
    try {
        parsedUrl = new URL(endpoint);
    } catch (_) {
        throw new AiError(500, 'ai_bad_config', 'API_URL 不是合法的地址');
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        throw new AiError(500, 'ai_bad_config', 'API_URL 必须使用 http 或 https 协议');
    }

    const startedAt = Date.now();
    const messages = buildMessages(input);
    const payload = JSON.stringify({ model: cfg.model, messages, temperature: 0.2, stream: false });
    const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.key };

    let res = null;
    let text = '';
    let lastErr = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        if (attempt > 0) await sleep(RETRY_DELAY_MS);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
        try {
            res = await fetch(endpoint, { method: 'POST', headers, body: payload, signal: controller.signal });
            try {
                text = await res.text();
            } catch (_) {
                text = '';
            }
            clearTimeout(timer);
            if (!res.ok && (res.status === 429 || res.status >= 500) && attempt < MAX_ATTEMPTS - 1) {
                lastErr = upstreamError(res.status, text);
                continue;
            }
            break;
        } catch (e) {
            clearTimeout(timer);
            if (e && e.name === 'AbortError') {
                throw new AiError(504, 'ai_timeout', 'AI 接口响应超时（' + UPSTREAM_TIMEOUT_MS / 1000 + ' 秒），请稍后重试');
            }
            lastErr = new AiError(502, 'ai_unreachable', '无法连接 AI 接口：' + String((e && e.message) || e));
            if (attempt < MAX_ATTEMPTS - 1) continue;
            throw lastErr;
        }
    }
    if (!res) throw lastErr || new AiError(502, 'ai_unreachable', '无法连接 AI 接口');
    if (!res.ok) throw lastErr || upstreamError(res.status, text);

    let data;
    try {
        data = JSON.parse(text);
    } catch (_) {
        throw new AiError(502, 'ai_bad_response', 'AI 接口返回了无法解析的内容');
    }
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    let content = choice && choice.message ? choice.message.content : '';
    if (!content && choice && typeof choice.text === 'string') content = choice.text;
    if (!content && data && typeof data.output_text === 'string') content = data.output_text;
    if (Array.isArray(content)) {
        content = content.map((p) => (typeof p === 'string' ? p : (p && (p.text || p.content)) || '')).join('');
    }
    if (typeof content !== 'string' || !content.trim()) {
        if (data && data.error) {
            const err = data.error;
            throw new AiError(502, 'ai_upstream', 'AI 接口报错：' + String((err && err.message) || err));
        }
        throw new AiError(502, 'ai_empty', 'AI 没有返回内容');
    }
    const out = parseAiReply(content);
    const rawUsage = data && data.usage && typeof data.usage === 'object' ? data.usage : null;
    const usage = rawUsage
        ? {
              promptTokens: Number(rawUsage.prompt_tokens) || 0,
              completionTokens: Number(rawUsage.completion_tokens) || 0,
              totalTokens: Number(rawUsage.total_tokens) || 0,
          }
        : null;
    return {
        reply: out.reply,
        commands: out.commands,
        risk: out.risk,
        model: (data && typeof data.model === 'string' && data.model) || cfg.model,
        elapsedMs: Date.now() - startedAt,
        usage,
    };
}
