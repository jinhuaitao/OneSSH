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
const HISTORY_CHAR_BUDGET = 12000;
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
    const mode = inp.mode === 'readonly' ? 'readonly' : '';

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
    if (mode === 'readonly') lines.push('- 当前模式：只读模式（仅允许查询/诊断命令，禁止任何修改系统的操作）');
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
    const recent = Array.isArray(ctx.recentResults)
        ? ctx.recentResults.filter((r) => r && typeof r === 'object').slice(-4)
        : [];
    const lr = ctx.lastResult && typeof ctx.lastResult === 'object' ? ctx.lastResult : null;
    if (recent.length) {
        lines.push('');
        lines.push('最近一次 AI 命令执行结果（用于判断是否需要修复或继续）：');
        for (const r of recent) {
            const codeTxt = r.code == null ? '未知/超时/已停止' : clip(r.code, 20);
            lines.push('- 命令：' + (clip(r.command, 300) || '未知') + '｜退出码：' + codeTxt + (r.state ? '｜状态：' + clip(r.state, 20) : ''));
            const outTxt = clip(r.output, 800);
            if (outTxt) {
                lines.push('  输出：');
                lines.push('  ```');
                lines.push(
                    outTxt
                        .split('\n')
                        .map((l) => '  ' + l)
                        .join('\n')
                );
                lines.push('  ```');
            }
        }
    } else if (lr && (lr.command || lr.output)) {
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
    lines.push('输出示例（仅示意，按实际识别到的系统调整，命令要短）：');
    lines.push('- 用户：安装 nginx（Ubuntu，非 root，有 sudo）→ {"reply":"用 apt 安装 nginx","commands":["sudo apt-get install -y nginx"],"risk":"medium"}');
    lines.push('- 用户：安装 nginx（Alpine，root）→ {"reply":"用 apk 安装 nginx","commands":["apk add --no-cache nginx"],"risk":"medium"}');
    lines.push('- 用户：查看磁盘占用 → {"reply":"查看磁盘使用情况","commands":["df -h"],"risk":"low"}');
    lines.push('- 用户：nginx 是否在运行 → {"reply":"检查 nginx 服务状态","commands":["systemctl is-active nginx"],"risk":"low"}');
    lines.push('');
    lines.push('规则：');
    lines.push('1. 用户说「安装 nginx」这类需求时，直接按上面识别出的系统给出安装命令，不要反问，也不要只给步骤说明。');
    lines.push('2. 【命令要简单】优先用最短的等价写法，一条命令只做一件事；通常 1~2 条命令即可，非必要不要超过 3 条。例如在 Ubuntu 上安装 nginx，只需给一条 "apt-get install -y nginx"（非 root 时加 sudo），不要默认先 update，也不要追加一堆验证/检查命令。');
    lines.push('3. 禁止复杂写法：不要用 bash -c、heredoc（<<）、多行脚本、函数、循环、复杂引号嵌套、管道拼装、重定向写文件，也不要用 command -v ... || ... 之类的多包管理器 fallback 链；系统已经识别好，直接选正确的包管理器。');
    lines.push('4. 不要默认先 update 软件源，也不要默认追加 systemctl enable --now、nginx -t、curl 等额外步骤；只有安装失败、用户明确要求或确实必要时才加。');
    lines.push('5. 安装命令保持非交互即可：apt 用 -y（不需要额外叠加 DEBIAN_FRONTEND=... 等长前缀）；dnf/yum 用 -y；apk 用 --no-cache；pacman 用 --noconfirm；zypper 用 -y。');
    lines.push('6. 按系统选择包管理器：Debian/Ubuntu 用 apt-get；RHEL/CentOS/Rocky/Alma/Fedora 用 dnf（没有 dnf 再用 yum）；Alpine 用 apk；Arch 用 pacman；openSUSE 用 zypper。');
    lines.push('7. 只有 systemd 可用且确实需要启动/开机自启时，才单独给一条简短的 systemctl 命令，不要和安装命令用 && 串在一起。');
    lines.push('8. 每条命令必须是单行、可直接在交互式 shell 中运行；不要使用 vim、less、top 等需要人工交互的命令。');
    lines.push('9. 如果「最近一次 AI 命令执行结果」显示命令失败，先根据退出码和输出定位原因，再给出修复命令，不要重复执行同一条会失败的命令。');
    lines.push('10. 破坏性或不可逆操作（rm -rf、mkfs、dd 写盘、shutdown、reboot、清空磁盘等）必须把 risk 设为 high。');
    lines.push('11. 只输出一个 JSON 对象，不要输出 Markdown 代码块或任何额外文字，格式如下：');
    lines.push('{"reply":"给用户的简短中文说明","commands":["命令1","命令2"],"risk":"low|medium|high"}');
    lines.push('12. 如果不需要执行命令（纯问答），commands 返回空数组 []。');
    if (mode === 'readonly') {
        lines.push('13. 【只读模式】当前处于只读模式：只允许输出只读诊断命令（如 ls、cat、grep、find、df、du、free、ps、ss、uptime、systemctl status、journalctl、nginx -t 等）；禁止任何修改类命令（安装/卸载、rm、mv、cp、写文件、重定向写入、sed -i、chmod、chown、systemctl start/stop/restart/enable/disable、重启服务等）。如果用户要求修改系统，commands 返回空数组，并在 reply 中说明需要关闭只读模式。只读命令的 risk 设为 low。');
    }

    const messages = [{ role: 'system', content: lines.join('\n') }];
    // 历史消息按从新到旧的顺序截取，并控制总字符预算，避免上下文无限膨胀
    const hist = Array.isArray(inp.history) ? inp.history : [];
    const picked = [];
    let used = 0;
    for (let i = hist.length - 1; i >= 0 && picked.length < MAX_HISTORY; i--) {
        const h = hist[i];
        if (!h || (h.role !== 'user' && h.role !== 'assistant')) continue;
        const content = clip(h.content, 3000);
        if (!content) continue;
        if (picked.length && used + content.length > HISTORY_CHAR_BUDGET) break;
        picked.push({ role: h.role, content });
        used += content.length;
    }
    picked.reverse();
    for (const h of picked) messages.push(h);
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

/* ------------------------------------------------------------- 命令简化 */

/**
 * 把一条命令按顶层 && 拆成多段（尊重引号与转义）。
 * 遇到 ||、|、;、&、换行、反引号、$(、<< 等复杂结构时不拆，返回 null。
 */
function splitAndChain(cmd) {
    let quote = '';
    let cur = '';
    const parts = [];
    for (let i = 0; i < cmd.length; i++) {
        const ch = cmd[i];
        if (quote) {
            cur += ch;
            if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
                cur += cmd[++i];
                continue;
            }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            cur += ch;
            continue;
        }
        if (ch === '\\' && i + 1 < cmd.length) {
            cur += ch + cmd[++i];
            continue;
        }
        if (ch === '&' && cmd[i + 1] === '&') {
            parts.push(cur.trim());
            cur = '';
            i++;
            continue;
        }
        if (ch === '|' || ch === ';' || ch === '&' || ch === '`' || ch === '\n') return null;
        if (ch === '$' && cmd[i + 1] === '(') return null;
        if (ch === '<' && cmd[i + 1] === '<') return null;
        cur += ch;
    }
    if (quote) return null;
    parts.push(cur.trim());
    if (parts.length < 2) return null;
    if (parts.some((p) => !p)) return null;
    return parts;
}

function unwrapShellC(cmd) {
    let m = cmd.match(/^(sudo\s+)?(?:ba|z|da)?sh\s+-c\s+'([^']*)'$/);
    if (!m) m = cmd.match(/^(sudo\s+)?(?:ba|z|da)?sh\s+-c\s+"([^"]*)"$/);
    if (!m) return cmd;
    const inner = m[2].trim();
    if (!inner || /[\n`]|\$\(/.test(inner)) return cmd;
    if (m[1]) {
        const parts = splitAndChain(inner);
        // 带 sudo 的 && 链需要把 sudo 分给每一段，否则语义会变
        if (!parts) return cmd;
        return parts.map((p) => (/^sudo\s+/.test(p) ? p : 'sudo ' + p)).join(' && ');
    }
    return inner;
}

function simplifyOneSegment(seg, isRoot) {
    let cmd = String(seg || '').trim();
    if (!cmd) return '';
    // 去掉 apt 命令前多余的 DEBIAN_FRONTEND=noninteractive 前缀（有 -y 即可）
    if (/^(sudo\s+)?(?:export\s+)?DEBIAN_FRONTEND=noninteractive\s+(?=(?:sudo\s+)?(?:apt-get|apt|dpkg)\b)/i.test(cmd)) {
        cmd = cmd.replace(/^(sudo\s+)?(?:export\s+)?DEBIAN_FRONTEND=noninteractive\s+/i, '$1');
    }
    // 已是 root 时去掉行首多余的 sudo（保留 sudo -u 等用法）
    if (isRoot && /^sudo\s+(?!-)/.test(cmd)) cmd = cmd.replace(/^sudo\s+/, '');
    return cmd.trim();
}

/**
 * 把模型给出的命令做保守简化（只处理等价且明显冗余的写法）：
 * - 展开 `sh -c '...'` / `bash -c "..."` 包装（复杂结构或无法保证语义时不展开）；
 * - 把顶层 `a && b` 长链拆成多条短命令（执行器逐条运行、失败即停，语义等价）；
 * - 去掉 apt 命令前多余的 DEBIAN_FRONTEND=noninteractive 前缀（有 -y 即可）；
 * - 已是 root 时去掉行首多余的 sudo（保留 sudo -u 等用法）。
 * 导出以便单测。
 */
export function simplifyCommands(commands, context) {
    const ctx = context && typeof context === 'object' ? context : {};
    const os = ctx.os && typeof ctx.os === 'object' ? ctx.os : {};
    const isRoot = os.isRoot === true;
    const out = [];
    for (const raw of Array.isArray(commands) ? commands : []) {
        let cmd = String(raw || '').trim();
        if (!cmd) continue;
        cmd = unwrapShellC(cmd);
        const segments = splitAndChain(cmd) || [cmd];
        for (const seg of segments) {
            const simplified = simplifyOneSegment(seg, isRoot);
            if (!simplified) continue;
            out.push(simplified);
            if (out.length >= MAX_COMMANDS) return out;
        }
    }
    return out;
}

/* ------------------------------------------------------------- 命令预检 */

const PKG_FAMILY = {
    'apt-get': 'apt',
    apt: 'apt',
    dpkg: 'apt',
    dnf: 'dnf',
    yum: 'yum',
    rpm: 'rpm',
    apk: 'apk',
    pacman: 'pacman',
    zypper: 'zypper',
};

const PKG_PATTERNS = [
    ['apt', /\b(?:apt-get|apt|dpkg)\b/],
    ['dnf', /\bdnf\b/],
    ['yum', /\byum\b/],
    ['apk', /\bapk\b/],
    ['pacman', /\bpacman\b/],
    ['zypper', /\bzypper\b/],
];

const INTERACTIVE_RE = /(?:^|[;&|\n]\s*)(?:sudo\s+(?:-\S+\s+(?:\S+\s+)?)*)?(vi|vim|nano|emacs|less|more|man|top|htop|watch|tmux|screen|passwd|su|nmtui|raspi-config|ssh|mysql|psql)(?=\s|$)/;
const LONG_RUNNING_RE = /\b(?:tail\b[^;&|]*\s-[a-zA-Z]*f\b|journalctl\b[^;&|]*\s(?:-f\b|--follow\b))/i;

// 只读模式下禁止的修改类命令
const READONLY_MUTATING = [
    /\b(?:apt-get|apt|dpkg|dnf|yum|rpm|apk|pacman|zypper)\s+(?:install|remove|purge|erase|upgrade|dist-upgrade|full-upgrade|update|add|del|-S|-R|-Syu|-Sy|-U)\b/i,
    /\b(?:pip3?|npm|yarn|pnpm|gem|cargo|go)\s+(?:install|uninstall|add|remove|update|upgrade)\b/i,
    /\b(?:rm|rmdir|mv|cp|touch|mkdir|chmod|chown|chgrp|ln|dd|mkfs(?:\.[a-z0-9]+)?|mount|umount|swapoff|swapon|tee|truncate|shred|wipefs|parted|fdisk|useradd|userdel|usermod|groupadd|groupdel|passwd|visudo|kill|pkill|killall|reboot|shutdown|halt|poweroff)\b/i,
    /\bsed\b[^;&|\n]*\s(?:-i|--in-place)\b/i,
    /\b(?:systemctl|service)\s+(?:start|stop|restart|reload|enable|disable|mask|unmask|daemon-reload|reset-failed)\b/i,
    /\bnginx\s+-s\s+(?:reload|stop|quit|reopen)\b/i,
    /\b(?:ufw|iptables|nft)\s+(?:enable|disable|allow|deny|delete|insert|append|flush|-A|-I|-D|-F)\b/i,
    /\bdocker\s+(?:run|rm|rmi|stop|start|restart|kill|exec|pull|push|build|tag|network|volume|compose)\b/i,
    /\bcrontab\b(?!\s+-l\b)/i,
    /(?:^|[^>])>>?(?!&)\s*(?!\/dev\/null\b)[^\s;|&]/,
    /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/i,
];

/**
 * 自动执行前的命令预检：基于模型给出的命令与已识别的系统环境，找出
 * 包管理器不匹配、缺少非交互参数、交互式程序、权限不匹配等问题。
 * 返回 [{ code, message, pause }]，pause=true 表示应暂停自动执行、等待用户确认。
 */
export function preflightCommands(commands, context, mode) {
    const list = Array.isArray(commands) ? commands.filter((c) => typeof c === 'string' && c.trim()) : [];
    if (!list.length) return [];
    const ctx = context && typeof context === 'object' ? context : {};
    const os = ctx.os && typeof ctx.os === 'object' ? ctx.os : {};
    const warnings = [];
    const seen = new Set();
    const add = (code, message, pause) => {
        if (seen.has(code)) return;
        seen.add(code);
        warnings.push({ code, message, pause: !!pause });
    };
    const isRoot = os.isRoot === true;
    const hasSudo = os.hasSudo === true;
    const pkgManager = String(os.pkgManager || '').toLowerCase();
    const pkgs = Array.isArray(os.pkgs) ? os.pkgs.map((p) => String(p).toLowerCase()) : [];
    const allowed = new Set();
    for (const p of [pkgManager, ...pkgs]) {
        if (!p) continue;
        if (p === 'dnf' || p === 'yum') {
            allowed.add('dnf');
            allowed.add('yum');
        } else if (PKG_FAMILY[p]) {
            allowed.add(PKG_FAMILY[p]);
        }
    }
    const all = list.join('\n');

    // 0) 只读模式：命中任何修改类命令都暂停自动执行
    if (mode === 'readonly') {
        const bad = list.find((cmd) => READONLY_MUTATING.some((re) => re.test(cmd)));
        if (bad) {
            add('readonly_violation', '只读模式下检测到可能修改系统的命令：' + clip(bad, 120) + '，已暂停自动执行', true);
        }
    }

    // 1) 包管理器与识别到的系统不一致（仅在命令只涉及一种包管理器时判断，避免误伤 fallback 链）
    if (allowed.size) {
        const used = new Set();
        for (const [family, re] of PKG_PATTERNS) if (re.test(all)) used.add(family);
        if (used.size === 1) {
            const only = Array.from(used)[0];
            if (!allowed.has(only)) {
                add('pkg_mismatch', '命令使用的包管理器（' + only + '）与识别到的系统（' + (pkgManager || pkgs.join('/')) + '）不一致，可能无法安装', true);
            }
        }
    }

    // 2) 缺少非交互参数，自动执行可能停在确认提示
    for (const cmd of list) {
        if (/\bapt(?:-get)?\s+(?:install|upgrade|dist-upgrade|full-upgrade)\b/.test(cmd) && !/(?:\s|^)-y(?:\s|$)|--yes|--assume-yes/.test(cmd)) {
            add('non_interactive', 'apt 安装/升级命令缺少 -y，可能停在确认提示', true);
        }
        if (/\b(?:dnf|yum)\s+(?:install|update|upgrade|groupinstall)\b/.test(cmd) && !/(?:\s|^)-y(?:\s|$)|--assumeyes/.test(cmd)) {
            add('non_interactive', 'dnf/yum 安装命令缺少 -y，可能停在确认提示', true);
        }
        if (/\bzypper\s+(?:install|in|update|up)\b/.test(cmd) && !/(?:\s|^)-y(?:\s|$)|--non-interactive/.test(cmd)) {
            add('non_interactive', 'zypper 安装命令缺少 -y/--non-interactive，可能停在确认提示', true);
        }
        if (/\bpacman\s+-S/.test(cmd) && !/--noconfirm/.test(cmd)) {
            add('non_interactive', 'pacman 安装命令缺少 --noconfirm，可能停在确认提示', true);
        }
    }

    // 3) 交互式程序 / 长驻命令
    const im = all.match(INTERACTIVE_RE);
    if (im) add('interactive', '命令包含交互式程序 ' + im[1] + '，自动执行会停在等待输入的状态', true);
    if (LONG_RUNNING_RE.test(all)) {
        add('long_running', '命令会持续运行（tail -f / journalctl -f），可能不会自动结束', true);
    }

    // 4) 权限相关提示（只提示，不暂停）
    if (isRoot && /\bsudo\b/.test(all)) {
        add('sudo_unneeded', '当前已是 root，命令里的 sudo 可能多余（部分精简系统没有安装 sudo）', false);
    }
    if (!isRoot && os.hasSudo === false && /\bsudo\b/.test(all)) {
        add('sudo_missing', '未检测到 sudo，但命令使用了 sudo，可能因找不到命令而失败', false);
    }
    if (!isRoot && os.hasSudo === false && !/\bsudo\b/.test(all)) {
        const installs =
            /\b(?:apt-get|apt|dnf|yum|apk|pacman|zypper)\s+(?:install|add|-S|in)\b/.test(all) ||
            /\bsystemctl\s+(?:enable|start|restart)\b/.test(all);
        if (installs) add('need_root', '当前非 root 且未检测到 sudo，安装/服务命令可能因权限不足失败', false);
    }
    return warnings;
}

/* --------------------------------------------------------------- 调用接口 */

const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 350;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const UPSTREAM_HINTS = {
    400: '请求参数可能有误',
    401: 'API_KEY 无效或已过期',
    403: '无权限、余额不足或地区受限',
    404: '请检查 API_URL 与 MODEL 是否正确',
    429: '请求过于频繁或额度不足',
    500: 'AI 服务端错误，请稍后重试',
    502: 'AI 网关错误，请稍后重试',
    503: 'AI 服务暂时不可用，请稍后重试',
    504: 'AI 网关超时，请稍后重试',
};

function upstreamError(status, text) {
    let detail = '';
    try {
        const j = JSON.parse(text);
        detail = (j && j.error && (j.error.message || (typeof j.error === 'string' ? j.error : ''))) || (j && j.message) || '';
    } catch (_) {
        detail = String(text || '').slice(0, 200);
    }
    const hint = UPSTREAM_HINTS[status] ? '（' + UPSTREAM_HINTS[status] + '）' : '';
    return new AiError(502, 'ai_upstream', 'AI 接口返回 ' + status + hint + (detail ? '：' + String(detail).slice(0, 300) : ''));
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
    out.commands = simplifyCommands(out.commands, input && input.context);
    const warnings = preflightCommands(out.commands, input && input.context, input && input.mode);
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
        warnings,
        model: (data && typeof data.model === 'string' && data.model) || cfg.model,
        elapsedMs: Date.now() - startedAt,
        usage,
    };
}
