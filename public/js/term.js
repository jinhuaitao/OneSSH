/* Terminal view: tabs, panes, websocket sessions, live host metrics, key bar. */

import { $, el, esc, icon, toast, modal, confirmModal, fmtBytes, fmtRate, fmtUptime, copyText, api } from './ui.js';
import { shouldBlockPullToRefresh, wordRange, joinLines, selectionRows, selectionRange } from './touch-select.js';
import { AiMarkerFilter } from './ai-stream.js';

// 与 src/session.js 的 OS_DETECT_CMD 保持一致：一次 exec 拿到系统、发行版、是否 root 与包管理器
const OS_DETECT_CMD =
    'uname -s 2>/dev/null; uname -r 2>/dev/null; uname -m 2>/dev/null; ' +
    'grep -E "^(PRETTY_NAME|VERSION_ID|ID|ID_LIKE)=" /etc/os-release 2>/dev/null | head -4; ' +
    'echo "@@UID $(id -u 2>/dev/null)"; ' +
    'echo "@@HOST $(hostname 2>/dev/null || uname -n 2>/dev/null)"; ' +
    'echo "@@SYSTEMD $([ -d /run/systemd/system ] && echo 1 || echo 0)"; ' +
    'echo "@@SUDO $(command -v sudo >/dev/null 2>&1 && echo 1 || echo 0)"; ' +
    'echo "@@PKG $(for p in apt-get dnf yum apk pacman zypper; do command -v $p >/dev/null 2>&1 && printf \'%s \' "$p"; done)"';

const AI_SUGGESTIONS = ['安装 nginx', '系统巡检', '查看磁盘占用', '查看系统信息', '更新系统软件包', '查看端口占用', '查看内存占用'];
const AI_PREF_KEY = 'webssh.ai.prefs';
// AI 单条命令等待上限：安装类命令在慢机器/慢网络下可能超过 5 分钟
const AI_CMD_TIMEOUT = 600000;
// 每条命令最多捕获的输出字节与展示字符数
const AI_CAPTURE_BYTES = 128 * 1024;
const AI_OUTPUT_CHARS = 6000;

const THEME = {
    background: '#070910',
    foreground: '#d6dbe4',
    cursor: '#ff7a4d',
    cursorAccent: '#070910',
    selectionBackground: 'rgba(255, 122, 77, 0.26)',
    // 长按拖选时终端并没有 focus，xterm 会退回「非活动选区」配色 —— 不设这个
    // 高亮会淡到几乎看不见，用户就以为根本没选中。
    selectionInactiveBackground: 'rgba(255, 122, 77, 0.26)',
    black: '#171b22',
    red: '#ff7a70',
    green: '#5ddb8b',
    yellow: '#e8c07d',
    blue: '#7fb2ff',
    magenta: '#c9a0f0',
    cyan: '#5fd8e0',
    white: '#c8cfdb',
    brightBlack: '#5c6679',
    brightRed: '#ffa39a',
    brightGreen: '#8df0b3',
    brightYellow: '#f6d79c',
    brightBlue: '#a9caff',
    brightMagenta: '#dfc2f8',
    brightCyan: '#96eaf0',
    brightWhite: '#f4f7fb',
};

const FONT_STACK = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

// 单条输入上限：服务端 handleMessage 只收 1MB 以内的 data，超过就整条丢弃
const INPUT_CHUNK = 64 * 1024;

const KEYS = [
    { label: 'Ctrl', mod: 'ctrl' },
    { label: 'Alt', mod: 'alt' },
    { label: 'Tab', send: '\t' },
    { label: 'Esc', send: '\x1b' },
    { label: '↑', arrow: 'A' },
    { label: '↓', arrow: 'B' },
    { label: '←', arrow: 'D' },
    { label: '→', arrow: 'C' },
    { label: 'Ctrl+C', send: '\x03' },
    { label: 'Ctrl+D', send: '\x04' },
    { label: 'PgUp', send: '\x1b[5~' },
    { label: 'PgDn', send: '\x1b[6~' },
    { label: 'Home', send: '\x1b[H' },
    { label: 'End', send: '\x1b[F' },
    { label: 'Del', send: '\x1b[3~' },
];

// 键盘事件里的功能键 → 终端字节序列，供按键条上暂存的 Ctrl/Alt 组合使用
const SPECIAL_KEYS = {
    Tab: '\t',
    Escape: '\x1b',
    Enter: '\r',
    Backspace: '\x7f',
    Delete: '\x1b[3~',
    ArrowUp: '\x1b[A',
    ArrowDown: '\x1b[B',
    ArrowLeft: '\x1b[D',
    ArrowRight: '\x1b[C',
    PageUp: '\x1b[5~',
    PageDown: '\x1b[6~',
    Home: '\x1b[H',
    End: '\x1b[F',
};

/**
 * 给一个键的字节序列套上按键条暂存的 Ctrl/Alt。
 * 只处理本项目会产生的三种格式：单字符、ESC 单字符、CSI 序列（方向键/PgUp/…）。
 * 组合键用后即松，避免后面的普通按键莫名带上修饰。
 */
export function applyModifiers(seq, ctrl, alt) {
    const s = String(seq || '');
    if (!ctrl && !alt) return s;
    const m = 1 + (alt ? 2 : 0) + (ctrl ? 4 : 0);
    const csi = /^\x1b\[(\d*)([A-Za-z~])$/.exec(s);
    if (csi) return '\x1b[' + (csi[1] ? csi[1] + ';' + m : '1;' + m) + csi[2];
    if (s.length !== 1) return s;
    const code = s.charCodeAt(0);
    // Ctrl + 可打印字符 = 对应控制码（a→0x01，c→0x03）；已是控制码的不重复处理
    const out = ctrl && code >= 0x20 && code <= 0x7e ? String.fromCharCode(code & 0x1f) : s;
    return alt ? '\x1b' + out : out;
}

const SHORTCUTS = [
    ['按键条 Ctrl / Alt', '点一下再点其他键（或敲键盘）发送组合键，用后自动松开'],
    ['Ctrl + Shift + V', '粘贴剪贴板'],
    ['Ctrl + Shift + F', '全屏切换'],
    ['Ctrl + Shift + R', '重新连接当前会话'],
    ['Alt + 数字', '切换到第 N 个标签'],
    ['Ctrl + Shift + W', '关闭当前会话'],
    ['触屏长按', '浮动菜单：复制 / 全选 / 粘贴'],
];

export function createTerminalView(cfg) {
    const c = cfg || {};
    const state = {
        sessions: [],
        activeId: null,
        seq: 0,
        ctrl: false,
        alt: false,
        aiOpen: false,
        aiStatus: null,
        aiSeq: 0,
    };
    let bound = false;
    // 当前挂在 #hb-stats 里的是哪个会话的监控 DOM
    let statsMountedFor = null;

    const panesEl = $('#panes');
    const tabsEl = $('#tabs');

    /* ------------------------------------------------------------ helpers */

    function active() {
        return state.sessions.find((s) => s.id === state.activeId) || null;
    }

    function send(s, obj) {
        if (!s || !s.ws || s.ws.readyState !== 1) return false;
        try {
            s.ws.send(JSON.stringify(obj));
            return true;
        } catch (_) {
            return false;
        }
    }

    function sendInput(s, data) {
        if (!data) return;
        if (data.length <= INPUT_CHUNK) {
            send(s, { t: 'input', data });
            return;
        }
        // 一次粘贴好几 MB 时，服务端按单条 1MB 上限整条丢弃（表现是「什么都没发生」）。
        // 这里分片发送：顺序不变，也不丢内容；边界避开代理对，免得 emoji 变成 U+FFFD。
        let i = 0;
        while (i < data.length) {
            let end = Math.min(data.length, i + INPUT_CHUNK);
            if (end < data.length) {
                const code = data.charCodeAt(end - 1);
                if (code >= 0xd800 && code <= 0xdbff) end--;
            }
            send(s, { t: 'input', data: data.slice(i, end) });
            i = end;
        }
    }

    /* ------------------------------------------------------------- paste */

    // 粘两行以上要先确认。
    //
    // 从文档/聊天窗口复制命令时，剪贴板里常常顺带带上换行，粘进去就等于
    // 直接回车执行 —— 粘错窗口（比如粘到 root 的会话里）就是一条 rm -rf。
    // 单行粘贴（复制一个路径、一个 token）不打扰。
    async function pasteInto(s, text) {
        const raw = String(text || '');
        if (!raw) return;
        const lines = raw.replace(/\r\n?/g, '\n').split('\n');
        // 末尾的空串只表示「最后一行以换行结尾」，不算多出来的一行
        const count = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
        if (count >= 2) {
            // 这里只放数字，不把剪贴板内容塞进弹窗（confirmModal 的 text 是 innerHTML）
            const ok = await confirmModal(
                '粘贴多行内容',
                `剪贴板里有 <b>${count}</b> 行文本，粘进去会逐行执行。确认当前窗口和主机没错再继续。`,
                '粘贴执行',
                true
            );
            if (!ok) return;
        }
        sendInput(s, raw.replace(/\r?\n/g, '\r'));
    }

    /* ------------------------------------------------------------- sftp */

    function sftpRequest(s, payload, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (!s || !s.ws || s.ws.readyState !== 1) {
                reject(new Error('会话尚未就绪'));
                return;
            }
            const id = 'q' + ++s.sftpSeq;
            const timer = setTimeout(() => {
                s.sftpPending.delete(id);
                reject(new Error('文件操作超时'));
            }, timeoutMs || 30000);
            s.sftpPending.set(id, {
                resolve: (v) => {
                    clearTimeout(timer);
                    s.sftpPending.delete(id);
                    resolve(v);
                },
                reject: (e) => {
                    clearTimeout(timer);
                    s.sftpPending.delete(id);
                    reject(e);
                },
            });
            try {
                s.ws.send(JSON.stringify(Object.assign({ t: 'sftp', id }, payload)));
            } catch (e) {
                clearTimeout(timer);
                s.sftpPending.delete(id);
                reject(e);
            }
        });
    }

    function failSftp(s, reason) {
        if (!s || !s.sftpPending) return;
        for (const p of s.sftpPending.values()) p.reject(new Error(reason));
        s.sftpPending.clear();
    }

    function sysLine(s, text, color) {
        const col = color || '38;5;245';
        // 服务端的多行错误用 \n 分隔，而 xterm 只认 \r\n：不转换的话后几行会阶梯状错位
        const body = String(text == null ? '' : text).replace(/\r?\n/g, '\r\n');
        s.term.write('\r\n\x1b[' + col + 'm· ' + body + '\x1b[0m\r\n');
    }

    function fontSize() {
        return (c.getSettings && c.getSettings().fontSize) || 13;
    }

    /* -------------------------------------------------------------- tabs */

    function renderTabs() {
        tabsEl.textContent = '';
        for (const s of state.sessions) {
            const dot = el('span', { class: 'd ' + (s.status === 'ready' ? '' : s.status === 'err' ? 'err' : 'wait') });
            const lbl = el('span', { class: 'lbl', text: s.name || s.host || '会话' });
            const x = el('button', { class: 'x', type: 'button', html: '&times;', title: '关闭' });
            const tab = el('div', { class: 'ttab' + (s.id === state.activeId ? ' on' : ''), title: s.name }, [dot, lbl, x]);
            tab.addEventListener('click', () => setActive(s.id));
            x.addEventListener('click', (ev) => {
                ev.stopPropagation();
                closeSession(s.id);
            });
            s.tabEl = tab;
            tabsEl.appendChild(tab);
        }
        const count = $('#pane-count');
        if (count) count.textContent = state.sessions.length ? state.sessions.length + ' 个会话' : '';
    }

    function updateTab(s) {
        if (!s.tabEl) return;
        const dot = s.tabEl.querySelector('.d');
        if (dot) dot.className = 'd ' + (s.status === 'ready' ? '' : s.status === 'err' ? 'err' : 'wait');
    }

    /* --------------------------------------------------------- host bar */

    function renderHostbar() {
        const s = active();
        const dot = $('#hb-dot');
        const title = $('#hb-title');
        const osEl = $('#hb-os');
        const statsEl = $('#hb-stats');
        if (!s) {
            if (dot) dot.className = 'hb-dot';
            if (title) title.textContent = '—';
            if (osEl) osEl.textContent = '';
            if (statsEl) statsEl.textContent = '';
            statsMountedFor = null;
            return;
        }
        if (dot) dot.className = 'hb-dot' + (s.status === 'ready' ? '' : s.status === 'err' ? ' err' : ' wait');
        if (title) {
            title.textContent = s.name || s.host || '会话';
            title.title = (s.username ? s.username + '@' : '') + (s.host || '') + (s.port ? ':' + s.port : '');
        }
        if (osEl) {
            const bits = [];
            if (s.os) {
                bits.push(s.os.pretty || [s.os.system, s.os.release].filter(Boolean).join(' ') || '');
                if (s.os.arch) bits.push(s.os.arch);
            } else if (s.status === 'wait') {
                bits.push('正在建立连接 …');
            }
            if (s.stats && s.stats.uptime) bits.push('已运行 ' + fmtUptime(s.stats.uptime));
            osEl.textContent = bits.filter(Boolean).join(' · ');
        }
        if (statsEl) buildStats(s);
    }

    function buildStats(s) {
        const box = $('#hb-stats');
        if (!box) return;
        // 判断「这块 DOM 现在挂的是哪个会话」，而不是「这个会话以前建过 DOM」。
        // 后者在切换标签时会踩坑：A 的 _statsFor 仍是 A，但盒子里已经是 B 的节点，
        // 于是 updateStats(A) 往一堆已经脱离文档的节点里写，界面上永远是 B 的旧数字。
        if (statsMountedFor === s.id && box.firstChild) {
            updateStats(s);
            return;
        }
        statsMountedFor = s.id;
        box.textContent = '';
        const mk = (label, optional) => {
            const wrap = el('div', { class: 'stat' + (optional ? ' optional' : '') }, [el('span', { class: 'k', text: label })]);
            const v = el('span', { class: 'v' });
            wrap.appendChild(v);
            box.appendChild(wrap);
            return v;
        };
        s._ui = {
            cpu: mk('CPU'),
            mem: mk('MEM', true),
            net: mk('NET', true),
            rtt: mk('RTT', true),
        };
        updateStats(s);
    }

    function bar(pct) {
        const p = Math.max(0, Math.min(100, Number(pct) || 0));
        const cls = p >= 90 ? 'crit' : p >= 70 ? 'warn' : '';
        return '<span class="bar"><i class="' + cls + '" style="width:' + p.toFixed(0) + '%"></i></span>';
    }

    function spark(hist) {
        const w = 54;
        const h = 16;
        if (!hist || hist.length < 2) return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '"></svg>';
        const step = w / Math.max(1, hist.length - 1);
        const pts = hist
            .map((v, i) => (i * step).toFixed(1) + ',' + (h - 1 - (Math.max(0, Math.min(100, v)) / 100) * (h - 2)).toFixed(1))
            .join(' ');
        const last = hist[hist.length - 1];
        const color = last >= 90 ? '#f85149' : last >= 70 ? '#d29922' : '#3fb950';
        return (
            '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
            '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="1.2" ' +
            'stroke-linejoin="round" stroke-linecap="round" opacity="0.9"/></svg>'
        );
    }

    function updateStats(s) {
        const ui = s._ui;
        if (!ui) return;
        const st = s.stats;
        if (s.statsOff) {
            ui.cpu.innerHTML = '<span class="dim">不可用</span>';
            ui.mem.textContent = '';
            ui.net.textContent = '';
            ui.rtt.textContent = '';
            return;
        }
        if (!st) {
            ui.cpu.innerHTML = '<span class="dim">等待采样…</span>';
            ui.mem.textContent = '';
            ui.net.textContent = '';
            ui.rtt.textContent = '';
        } else {
            if (typeof st.cpu === 'number') {
                ui.cpu.innerHTML = bar(st.cpu) + ' ' + st.cpu + '%' + spark(s.hist);
            } else {
                ui.cpu.innerHTML = bar(0) + ' <span class="dim">—</span>';
            }
            if (st.mem) {
                ui.mem.innerHTML = bar(st.mem.pct) + ' ' + st.mem.pct + '% <span class="dim">' + fmtBytes(st.mem.used) + '/' + fmtBytes(st.mem.total) + '</span>';
            }
            if (st.net) {
                ui.net.innerHTML = '↓' + fmtRate(st.net.rx) + ' <span class="dim">↑' + fmtRate(st.net.tx) + '</span>';
            } else {
                ui.net.innerHTML = '<span class="dim">—</span>';
            }
            if (st.load && st.load.length) {
                ui.net.title = 'load ' + st.load.map((n) => n.toFixed(2)).join(' / ');
            }
        }
        ui.rtt.innerHTML = s.rtt == null ? '<span class="dim">—</span>' : s.rtt + ' ms';
    }

    /* ------------------------------------------------- overscroll guard */

    // 终端里上下滑看历史时，旧版 iOS Safari 会把「滚到顶后继续下拉」解释成
    // 浏览器下拉刷新 —— 页面一刷新，WebSocket 断开，SSH 会话彻底没了。
    // 现代浏览器靠 CSS overscroll-behavior 解决，这里是给不认它的浏览器兜底。
    function bindOverscrollGuard() {
        const view = $('#view-term');
        if (!view) return;
        let y0 = null;
        view.addEventListener(
            'touchstart',
            (ev) => {
                y0 = ev.touches.length === 1 ? ev.touches[0].clientY : null;
            },
            { passive: true, capture: true }
        );
        view.addEventListener(
            'touchmove',
            (ev) => {
                if (y0 == null || !ev.touches.length) return;
                if (pressDragging) return; // 正在拖动选区，别把它当下拉刷新
                const t = ev.touches[0];
                const s = active();
                if (!s || !s.pane) return;
                // 只管终端内容区，按键条 / 标签栏的横向滑动照旧
                const r = s.pane.getBoundingClientRect();
                if (t.clientX < r.left || t.clientX > r.right || t.clientY < r.top || t.clientY > r.bottom) return;
                const vp = s.term.element && s.term.element.querySelector('.xterm-viewport');
                const top = vp ? vp.scrollTop : 0;
                if (shouldBlockPullToRefresh(t.clientY - y0, top)) ev.preventDefault();
                // 只挡浏览器默认行为，不 stopPropagation：xterm 用 JS 改 scrollTop 照常滚
            },
            { passive: false, capture: true }
        );
        const end = () => {
            y0 = null;
        };
        view.addEventListener('touchend', end, { passive: true, capture: true });
        view.addEventListener('touchcancel', end, { passive: true, capture: true });
    }

    /* --------------------------------------------- native long-press menu */

    // xterm 的 DOM 行会随时重绘，浏览器原生长选出来的文本经常被冲掉，
    // 系统菜单在很多移动浏览器里干脆不弹。这里在长按时给一个和浏览器
    // 右键菜单同款的浮动菜单：复制 / 全选 / 粘贴 / 取消。
    let pressMenu = null;
    let pressSession = null;
    let pressOutside = null;
    let pressKey = null;
    let pressSel = null;      // { s, anchor:{row,col}, focus:{row,col} }，row 是绝对缓冲区行
    let pressDragging = false;

    function hidePressMenu(clearSelection) {
        stopPressAutoScroll();
        if (pressOutside) {
            document.removeEventListener('pointerdown', pressOutside, true);
            document.removeEventListener('touchstart', pressOutside, true);
            document.removeEventListener('mousedown', pressOutside, true);
        }
        if (pressKey) document.removeEventListener('keydown', pressKey, true);
        pressOutside = null;
        pressKey = null;
        pressSel = null;
        pressDragging = false;
        if (pressMenu) pressMenu.remove();
        pressMenu = null;
        if (clearSelection && pressSession) {
            try {
                pressSession.term.clearSelection();
            } catch (_) {}
        }
        pressSession = null;
    }

    function pickAt(s, x, y) {
        const screen = s.term.element && s.term.element.querySelector('.xterm-screen');
        if (!screen) return null;
        const r = screen.getBoundingClientRect();
        const cols = s.term.cols || 1;
        const rows = s.term.rows || 1;
        const col = Math.max(0, Math.min(cols - 1, Math.floor((x - r.left) / (r.width / cols))));
        const vrow = Math.max(0, Math.min(rows - 1, Math.floor((y - r.top) / (r.height / rows))));
        const buf = s.term.buffer.active;
        const line = buf.getLine(buf.viewportY + vrow);
        const text = line ? line.translateToString(true) : '';
        const wr = wordRange(text, col);
        const row = buf.viewportY + vrow;
        if (wr && wr.to > wr.from) {
            return { text: text.slice(wr.from, wr.to + 1), from: wr.from, to: wr.to, vrow, row };
        }
        const trimmed = text.trimEnd();
        return trimmed ? { text: trimmed, from: 0, to: trimmed.length - 1, vrow, row } : null;
    }

    function cellAtPoint(s, x, y) {
        const screen = s.term.element && s.term.element.querySelector('.xterm-screen');
        if (!screen) return null;
        const r = screen.getBoundingClientRect();
        const cols = s.term.cols || 1;
        const rows = s.term.rows || 1;
        const col = Math.max(0, Math.min(cols - 1, Math.floor((x - r.left) / (r.width / cols))));
        const vrow = Math.max(0, Math.min(rows - 1, Math.floor((y - r.top) / (r.height / rows))));
        return { row: s.term.buffer.active.viewportY + vrow, vrow, col };
    }

    // 绝对行选区 → 可复制文本（支持跨行、跨软换行）
    function pressSelText() {
        const sel = pressSel;
        if (!sel) return '';
        const a = sel.anchor;
        const z = sel.focus;
        const start = a.row < z.row || (a.row === z.row && a.col <= z.col) ? a : z;
        const end = start === a ? z : a;
        const buf = sel.s.term.buffer.active;
        const parts = [];
        for (const sp of selectionRows(sel.s.term.cols, start, end)) {
            const line = buf.getLine(sp.row);
            parts.push({ text: line ? line.translateToString(true, sp.from, sp.to + 1) : '', wrapped: !!(line && line.isWrapped) });
        }
        return joinLines(parts);
    }

    // 把「绝对缓冲区行」选区画到 xterm 上。
    //
    // 两个坑（都是真机上「拖了没反应」的直接原因）：
    //  1) 签名是 select(column, row, length)，第三个参数是「自起点起的字符数」，
    //     不是结束列。写成 select(col, row, endCol, endRow) 时第 4 个参数被
    //     直接丢掉，高亮永远是「锚点行上 endCol 个字符」—— 纵向拖一点都不动。
    //  2) row 必须是绝对缓冲区行（DomRenderer 自己会减 ydisp）。传视口行的话，
    //     一旦往上翻过历史（ydisp>0），算出来是负行，xterm 直接什么都不画。
    function applyPressSelection(s) {
        if (!pressSel || pressSel.s !== s) return;
        const cols = s.term.cols || 1;
        const rows = s.term.rows || 1;
        const base = s.term.buffer.active.viewportY;
        const lo = base;
        const hi = base + rows - 1;
        const clamp = (r) => Math.max(lo, Math.min(hi, r));
        const a = { row: clamp(pressSel.anchor.row), col: pressSel.anchor.col };
        const z = { row: clamp(pressSel.focus.row), col: pressSel.focus.col };
        const r = selectionRange(cols, a, z, 0);
        try {
            s.term.select(r.col, r.row, r.length);
        } catch (_) {}
    }

    /* 拖到视口上下边缘时自动滚 scrollback：屏幕上只有 rows 行，
       不自动滚就永远选不到一屏以外的内容。 */
    let pressAuto = 0;
    let pressAutoDir = 0;

    function stopPressAutoScroll() {
        if (pressAuto) cancelAnimationFrame(pressAuto);
        pressAuto = 0;
        pressAutoDir = 0;
    }

    function tickPressAutoScroll(s) {
        pressAuto = 0;
        if (!pressSel || pressSel.s !== s || !pressAutoDir) return;
        const before = s.term.buffer.active.viewportY;
        s.term.scrollLines(pressAutoDir);
        const moved = s.term.buffer.active.viewportY - before;
        // 缓冲区跟着滚了，终点也要同步位移，否则选区会原地不动
        if (moved) pressSel.focus.row += moved;
        applyPressSelection(s);
        pressAuto = requestAnimationFrame(() => tickPressAutoScroll(s));
    }

    // 长按激活后拖动：只移动 focus，anchor 保持按下时的位置
    function updatePressSelection(s, x, y) {
        if (!pressSel || pressSel.s !== s) return;
        const c = cellAtPoint(s, x, y);
        if (!c) return;
        pressSel.focus = { row: c.row, col: c.col };
        applyPressSelection(s);
        const pane = s.pane && s.pane.getBoundingClientRect();
        let dir = 0;
        if (pane) {
            const EDGE = 26;
            if (y < pane.top + EDGE) dir = -1;
            else if (y > pane.bottom - EDGE) dir = 1;
        }
        pressAutoDir = dir;
        if (dir && !pressAuto) pressAuto = requestAnimationFrame(() => tickPressAutoScroll(s));
        if (!dir) stopPressAutoScroll();
    }

    function allBufferText(s) {
        const buf = s.term.buffer.active;
        const parts = [];
        for (let i = 0; i < buf.length; i++) {
            const line = buf.getLine(i);
            parts.push({ text: line ? line.translateToString(true) : '', wrapped: !!(line && line.isWrapped) });
        }
        return joinLines(parts).replace(/[\s\u00a0]+$/, '');
    }

    function showPressMenu(s, x, y) {
        hidePressMenu();
        const picked = pickAt(s, x, y);
        const at = cellAtPoint(s, x, y);
        pressSession = s;
        if (picked) {
            pressSel = { s, anchor: { row: picked.row, col: picked.from }, focus: { row: picked.row, col: picked.to } };
        } else if (at) {
            // 按在空行 / 行尾填充区：没有「词」可选，但也要立一个锚点，
            // 否则这一下就彻底拖不动了
            pressSel = { s, anchor: { row: at.row, col: at.col }, focus: { row: at.row, col: at.col } };
        }
        if (pressSel) applyPressSelection(s);
        const copy = async (text, msg) => {
            hidePressMenu(true);
            if (!text) {
                toast('没有选中内容', 'err');
                return;
            }
            try {
                await copyText(text);
                toast(msg);
            } catch (_) {
                toast('复制失败', 'err');
            }
        };
        const mk = (label, fn, primary) =>
            el('button', { type: 'button', class: primary ? 'primary' : '', text: label, onclick: (ev) => { ev.stopPropagation(); fn(); } });
        pressMenu = el('div', { class: 'sel-bar on press-menu', role: 'menu' }, [
            mk('复制', () => copy(pressSelText() || (window.getSelection() || {}).toString() || (picked && picked.text) || '', '已复制'), true),
            mk('问 AI', () => {
                const text = pressSelText() || (window.getSelection() || {}).toString() || (picked && picked.text) || '';
                hidePressMenu(true);
                if (!text) {
                    toast('没有选中内容', 'err');
                    return;
                }
                if (state.activeId !== s.id) setActive(s.id);
                toggleAiPanel(true);
                setAiQuote(s, text);
                const input = $('#ai-input');
                if (input) setTimeout(() => input.focus(), 60);
            }, false),
            mk('全选', () => copy(allBufferText(s), '已复制全部输出'), false),
            mk('粘贴', async () => {
                hidePressMenu(true);
                try {
                    const text = await navigator.clipboard.readText();
                    if (text) await pasteInto(s, text);
                } catch (_) {
                    toast('浏览器拒绝了剪贴板读取，请用 Ctrl+Shift+V', 'err');
                }
            }, false),
            mk('取消', () => hidePressMenu(true), false),
        ]);
        const body = $('.term-body');
        if (!body) return;
        body.appendChild(pressMenu);
        const box = body.getBoundingClientRect();
        const w = pressMenu.offsetWidth || 260;
        const h = pressMenu.offsetHeight || 40;
        pressMenu.style.left = Math.max(8, Math.min(box.width - w - 8, x - box.left - w / 2)) + 'px';
        pressMenu.style.top = Math.max(8, Math.min(box.height - h - 8, y - box.top - h - 12)) + 'px';
        setTimeout(() => {
            pressOutside = (ev) => {
                if (pressMenu && ev.target && pressMenu.contains(ev.target)) return;
                hidePressMenu(true);
            };
            pressKey = (ev) => {
                if (ev.key === 'Escape') hidePressMenu(true);
            };
            document.addEventListener('pointerdown', pressOutside, true);
            document.addEventListener('touchstart', pressOutside, true);
            document.addEventListener('mousedown', pressOutside, true);
            document.addEventListener('keydown', pressKey, true);
        }, 0);
    }

    // xterm 在 mousedown 上无条件 preventDefault()（为了保住 textarea 焦点），
    // 触屏长按结束后浏览器合成的那次 mousedown 也会走它 —— 系统「选择 / 拷贝」
    // 菜单因此弹不出来。这里只把长按后的那一次合成 mousedown 挡在 xterm 之外，
    // 普通轻点照旧交给 xterm 聚焦、弹软键盘。
    //
    // 手势走 Pointer Events 而不是 touch：真机上 touchmove 一旦被合成器判定成
    // 滚动手势就不再派发给 JS（我们自己的模拟测试里同样是「只有第一个 touchmove
    // 到达，之后全丢」），拖动扩选会突然失灵；pointermove 不受这个影响，配合
    // CSS 的 touch-action:none 能一路跟到底。touch 只留一条：选区激活后掐断
    // xterm 自己的 touchmove 滚动。
    function bindNativeLongPress() {
        const view = $('#view-term');
        if (!view) return;
        const hasPointer = typeof window.PointerEvent === 'function';
        let press = null;
        let suppressUntil = 0;
        const inPane = (x, y) => {
            const s = active();
            if (!s || !s.pane || view.hidden) return false;
            const r = s.pane.getBoundingClientRect();
            return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
        };
        const arm = (x, y) => {
            if (press) return;
            const p = { x, y, timer: 0, active: false };
            press = p;
            p.timer = setTimeout(() => {
                if (press !== p) return;
                const s = active();
                if (!s) return;
                p.active = true;
                p.s = s;
                pressDragging = true;
                suppressUntil = Date.now() + 700;
                showPressMenu(s, p.x, p.y);
            }, 420);
        };
        const drop = () => {
            if (press) clearTimeout(press.timer);
            pressDragging = false;
            press = null;
            stopPressAutoScroll();
        };
        // 返回 true 表示这次移动属于「扩选」，调用方该把默认行为挡掉
        const track = (x, y) => {
            if (!press) return false;
            if (!press.active) {
                if (Math.abs(x - press.x) + Math.abs(y - press.y) > 10) drop();
                return false;
            }
            updatePressSelection(press.s, x, y);
            return true;
        };

        if (hasPointer) {
            document.addEventListener(
                'pointerdown',
                (ev) => {
                    if (ev.pointerType === 'mouse') return; // 桌面右键留给浏览器
                    if (!ev.isPrimary) return;
                    if (!inPane(ev.clientX, ev.clientY)) return;
                    arm(ev.clientX, ev.clientY);
                },
                { capture: true, passive: true }
            );
            document.addEventListener(
                'pointermove',
                (ev) => {
                    if (ev.pointerType === 'mouse') return;
                    if (track(ev.clientX, ev.clientY) && ev.cancelable) ev.preventDefault();
                },
                { capture: true, passive: false }
            );
            document.addEventListener('pointerup', drop, { capture: true, passive: true });
            document.addEventListener('pointercancel', drop, { capture: true, passive: true });
        } else {
            document.addEventListener(
                'touchstart',
                (ev) => {
                    if (ev.touches.length !== 1) return;
                    const t = ev.touches[0];
                    if (!inPane(t.clientX, t.clientY)) return;
                    arm(t.clientX, t.clientY);
                },
                { capture: true, passive: true }
            );
            document.addEventListener(
                'touchmove',
                (ev) => {
                    const t = ev.touches && ev.touches[0];
                    if (!t) return;
                    if (track(t.clientX, t.clientY) && ev.cancelable) ev.preventDefault();
                },
                { capture: true, passive: false }
            );
            document.addEventListener('touchend', drop, { capture: true, passive: true });
            document.addEventListener('touchcancel', drop, { capture: true, passive: true });
        }

        // 选区激活后必须掐断 xterm 自己的 touchmove：它在 .xterm 上把
        // viewport.scrollTop 跟着手指改，拖动时缓冲区在脚下滑走、锚点漂移，
        // 看上去就是「选了没反应」。
        document.addEventListener(
            'touchmove',
            (ev) => {
                if (!press || !press.active) return;
                ev.stopPropagation();
                if (ev.cancelable) ev.preventDefault();
            },
            { capture: true, passive: false }
        );

        document.addEventListener(
            'mousedown',
            (ev) => {
                if (Date.now() >= suppressUntil) return;
                if (ev.sourceCapabilities && ev.sourceCapabilities.firesTouchEvents === false) return;
                if (!inPane(ev.clientX, ev.clientY)) return;
                ev.stopImmediatePropagation();
                suppressUntil = 0;
            },
            { capture: true, passive: true }
        );
        // 自定义菜单打开时别再叠一个系统菜单
        document.addEventListener(
            'contextmenu',
            (ev) => {
                if (pressMenu && inPane(ev.clientX, ev.clientY)) ev.preventDefault();
            },
            { capture: true, passive: false }
        );
    }

    /* ------------------------------------------------------------- AI 助手 */

    // 远程一次性命令：走独立 SSH exec 通道，不污染交互式 shell 的屏幕内容
    function execOnSession(s, cmd, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (!s || !s.ws || s.ws.readyState !== 1) {
                reject(new Error('会话尚未就绪'));
                return;
            }
            if (s.status !== 'ready') {
                reject(new Error('SSH 会话尚未就绪'));
                return;
            }
            const id = 'x' + ++s.execSeq;
            const ms = timeoutMs || 8000;
            const timer = setTimeout(() => {
                s.execPending.delete(id);
                reject(new Error('远程命令执行超时'));
            }, ms + 2000);
            s.execPending.set(id, {
                resolve: (v) => {
                    clearTimeout(timer);
                    s.execPending.delete(id);
                    resolve(v);
                },
                reject: (e) => {
                    clearTimeout(timer);
                    s.execPending.delete(id);
                    reject(e);
                },
            });
            if (!send(s, { t: 'exec', id, cmd, timeout: ms })) {
                clearTimeout(timer);
                s.execPending.delete(id);
                reject(new Error('会话已断开'));
            }
        });
    }

    // 解析 OS_DETECT_CMD 输出（与 src/session.js 的 parseOsInfo 同构）
    function parseOsOutput(stdout, base) {
        const text = String(stdout || '').replace(/\r/g, '');
        const lines = text.split('\n').map((l) => l.trim());
        const head = lines.filter((l) => l && !l.startsWith('@@') && !/^[A-Z_]+=/.test(l));
        const pick = (key) => {
            const raw = (text.match(new RegExp('^' + key + '=(.*)$', 'm')) || [])[1] || '';
            return raw.trim().replace(/^["']|["']$/g, '').trim();
        };
        const uid = (text.match(/^@@UID\s+(\d+)\s*$/m) || [])[1];
        const hostname = ((text.match(/^@@HOST\s*(.*)$/m) || [])[1] || '').trim();
        const systemdRaw = (text.match(/^@@SYSTEMD\s+([01])/m) || [])[1];
        const sudoRaw = (text.match(/^@@SUDO\s+([01])/m) || [])[1];
        const pkgRaw = (text.match(/^@@PKG\s*(.*)$/m) || [])[1] || '';
        const pkgs = pkgRaw.trim().split(/\s+/).filter(Boolean);
        const out = Object.assign({}, base || {});
        if (head[0]) out.system = head[0];
        if (head[1]) out.release = head[1];
        if (head[2]) out.arch = head[2];
        const pretty = pick('PRETTY_NAME');
        if (pretty) out.pretty = pretty;
        const id = pick('ID').toLowerCase();
        if (id) out.id = id;
        const idLike = pick('ID_LIKE');
        if (idLike) out.idLike = idLike;
        const versionId = pick('VERSION_ID');
        if (versionId) out.versionId = versionId;
        if (uid != null) out.isRoot = uid === '0';
        if (hostname) out.hostname = hostname;
        if (systemdRaw != null) out.hasSystemd = systemdRaw === '1';
        if (sudoRaw != null) out.hasSudo = sudoRaw === '1';
        if (pkgs.length) {
            out.pkgs = pkgs;
            out.pkgManager = pkgs[0];
        } else if (out.pkgManager == null) {
            out.pkgManager = '';
        }
        return out;
    }

    // 确保当前会话的系统信息已就绪：优先用服务端监控推送的 os，缺字段时补一次探测
    function ensureOs(s) {
        if (!s) return Promise.resolve({});
        if (s.os && Object.prototype.hasOwnProperty.call(s.os, 'pkgManager')) return Promise.resolve(s.os);
        if (s.ai.osPromise) return s.ai.osPromise;
        s.ai.osPromise = execOnSession(s, OS_DETECT_CMD, 6000)
            .then((res) => {
                const info = parseOsOutput(res.stdout, s.os || {});
                s.os = info;
                if (s.id === state.activeId) renderHostbar();
                updateAiEnv();
                return info;
            })
            .catch(() => s.os || {})
            .finally(() => {
                s.ai.osPromise = null;
            });
        return s.ai.osPromise;
    }

    function aiOsContext(os) {
        const o = os || {};
        return {
            system: o.system || '',
            release: o.release || '',
            arch: o.arch || '',
            pretty: o.pretty || '',
            id: o.id || '',
            idLike: o.idLike || '',
            versionId: o.versionId || '',
            hostname: o.hostname || '',
            hasSystemd: !!o.hasSystemd,
            hasSudo: !!o.hasSudo,
            pkgManager: o.pkgManager || '',
            pkgs: Array.isArray(o.pkgs) ? o.pkgs : [],
            isRoot: !!o.isRoot,
        };
    }

    // 会话断开/重连时清掉所有等待中的 exec、进行中的请求与命令完成标记
    function failAi(s, reason) {
        if (!s) return;
        if (s.ai && s.ai.controller) {
            try {
                s.ai.controller.abort();
            } catch (_) {}
            s.ai.controller = null;
        }
        if (s.ai && s.ai.watch) {
            const w = s.ai.watch;
            s.ai.watch = null;
            disposeWatch(w);
            w.reject(new Error(reason || '会话已断开'));
        }
        if (s.execPending && s.execPending.size) {
            for (const p of Array.from(s.execPending.values())) p.reject(new Error(reason || '会话已断开'));
            s.execPending.clear();
        }
    }

    /** 去掉 ANSI 控制序列与多余空行，保留最后一段便于排查错误 */
    function cleanOutput(raw) {
        let text = String(raw || '');
        text = text
            .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
            .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
            .replace(/\x1b[()][A-Z0-9]/g, '')
            .replace(/\x1b[=>]/g, '');
        text = text
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
        text = text
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        return text.length > AI_OUTPUT_CHARS ? text.slice(-AI_OUTPUT_CHARS) : text;
    }

    // AI 命令执行期间的终端输出交给 AiMarkerFilter：隐藏标记命令行（含窄终端下被
    // readline 插入控制序列的回显）会被清除，命令输出与 sudo 提示照常显示并收集。
    function feedOutput(s, u8) {
        const watch = s.ai.watch;
        if (!watch) {
            s.term.write(u8);
            return;
        }
        watch.filter.push(u8);
    }

    function disposeWatch(w) {
        if (!w) return;
        if (w.timer) clearTimeout(w.timer);
        w.timer = null;
        if (w.filter) w.filter.dispose();
    }

    /**
     * 在交互式终端里执行一条命令并等待结束：命令后追加一个不可见的 OSC 标记，
     * 输出里检测到标记即得到退出码，同时收集输出。这样 sudo 提示、进度条都能照常显示与交互。
     */
    function runInTerminal(s, cmd, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (!s || !s.ws || s.ws.readyState !== 1) {
                reject(new Error('会话已断开'));
                return;
            }
            if (s.status !== 'ready') {
                reject(new Error('SSH 会话尚未就绪'));
                return;
            }
            if (s.ai.watch) {
                reject(new Error('已有命令正在执行，请等待完成'));
                return;
            }
            const token = 'w' + ++state.aiSeq + '_' + Date.now().toString(36);
            const ms = timeoutMs || AI_CMD_TIMEOUT;
            const watch = {
                token,
                timer: null,
                filter: null,
                chunks: [],
                bytes: 0,
                capture(piece) {
                    if (this.bytes >= AI_CAPTURE_BYTES) return;
                    const take = Math.min(piece.length, AI_CAPTURE_BYTES - this.bytes);
                    this.chunks.push(piece.slice(0, take));
                    this.bytes += take;
                },
                output() {
                    const all = new Uint8Array(this.bytes);
                    let off = 0;
                    for (const c of this.chunks) {
                        all.set(c, off);
                        off += c.length;
                    }
                    return cleanOutput(new TextDecoder().decode(all));
                },
                resolve: (v) => resolve(v),
                reject: (e) => reject(e),
            };
            watch.filter = new AiMarkerFilter(token, {
                onWrite: (bytes) => {
                    watch.capture(bytes);
                    s.term.write(bytes);
                },
                onErase: () => s.term.write('\r\x1b[K'),
                onMarker: (code) => {
                    if (s.ai.watch === watch) s.ai.watch = null;
                    if (watch.timer) clearTimeout(watch.timer);
                    watch.timer = null;
                    watch.filter.dispose();
                    resolve({ code, output: watch.output() });
                },
                onAfter: (bytes) => s.term.write(bytes),
            });
            watch.timer = setTimeout(() => {
                if (s.ai.watch && s.ai.watch.token === token) {
                    if (watch.filter) watch.filter.flush();
                    disposeWatch(watch);
                    s.ai.watch = null;
                    resolve({ code: null, timeout: true, output: watch.output() });
                }
            }, ms);
            s.ai.watch = watch;
            const oneLine = cmd.replace(/\s*\n\s*/g, ' ; ');
            s.term.write('\r\n\x1b[38;5;215m✦ AI 执行：' + oneLine + '\x1b[0m\r\n');
            const body = cmd.replace(/\r?\n/g, '\r').replace(/\r+$/, '');
            const wrapped = body + '\rprintf "\\033]9999;AI' + token + ';%s\\007" "$?"\r';
            sendInput(s, wrapped);
        });
    }

    /** 停止当前 AI 请求/命令：中止网络请求，向终端发送 Ctrl+C，未执行的后续命令标记跳过 */
    function stopAi(s) {
        if (!s) return;
        s.ai.stopRequested = true;
        if (s.ai.controller) {
            try {
                s.ai.controller.abort();
            } catch (_) {}
            s.ai.controller = null;
        }
        if (s.ai.watch) {
            const w = s.ai.watch;
            s.ai.watch = null;
            disposeWatch(w);
            sendInput(s, '\x03');
            w.resolve({ code: null, cancelled: true, output: w.output() });
        }
        updateAiEnv();
    }

    /** 轻量、安全的 AI 文本渲染：只处理代码块、行内代码与加粗，全部用 DOM 节点构建 */
    function appendInline(parent, line) {
        const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
        let last = 0;
        let m;
        while ((m = re.exec(line))) {
            if (m.index > last) parent.appendChild(document.createTextNode(line.slice(last, m.index)));
            const tok = m[0];
            if (tok.startsWith('**')) parent.appendChild(el('strong', { text: tok.slice(2, -2) }));
            else parent.appendChild(el('code', { class: 'ai-inline-code', text: tok.slice(1, -1) }));
            last = re.lastIndex;
        }
        if (last < line.length) parent.appendChild(document.createTextNode(line.slice(last)));
    }

    function renderAiText(container, text) {
        const raw = String(text || '').replace(/\r/g, '');
        container.textContent = '';
        const appendPlain = (chunk) => {
            for (const line of chunk.split('\n')) {
                const div = el('div', { class: 'ai-line' + (line.trim() ? '' : ' blank') });
                if (line.trim()) appendInline(div, line);
                container.appendChild(div);
            }
        };
        const re = /```[^\n`]*\n?([\s\S]*?)```/g;
        let last = 0;
        let m;
        while ((m = re.exec(raw))) {
            if (m.index > last) appendPlain(raw.slice(last, m.index));
            container.appendChild(el('pre', { class: 'ai-pre' }, [el('code', { text: m[1].replace(/\n$/, '') })]));
            last = re.lastIndex;
        }
        if (last < raw.length) appendPlain(raw.slice(last));
    }

    /** 取最近一次已执行的 AI 命令结果列表，作为下一轮对话与自动诊断的上下文 */
    function recentAiResults(s, limit) {
        const max = limit || 4;
        const list = (s && s.ai && s.ai.messages) || [];
        for (let i = list.length - 1; i >= 0; i--) {
            const m = list[i];
            if (m.role !== 'assistant' || !m.commands || !m.execResults) continue;
            const out = [];
            for (let j = 0; j < m.commands.length && out.length < max; j++) {
                const r = m.execResults[j];
                if (!r || !r.state || r.state === 'running') continue;
                out.push({
                    command: m.commands[j],
                    code: r.code == null ? null : r.code,
                    state: r.state,
                    output: String(r.output || '').slice(-800),
                });
            }
            if (out.length) return out;
        }
        return [];
    }

    function buildDiagnosePrompt(msg) {
        if (!msg || !msg.commands || !msg.execResults) return '';
        let idx = -1;
        msg.execResults.forEach((r, i) => {
            if (r && (r.state === 'failed' || r.state === 'timeout')) idx = i;
        });
        if (idx < 0) return '';
        const r = msg.execResults[idx];
        const out = r.output ? r.output.slice(-2500) : '（无输出）';
        const codeTxt = r.code == null ? (r.state === 'timeout' ? '超时' : '未知') : String(r.code);
        return (
            '【AI 诊断】上一条命令执行失败，请分析原因并给出修复命令。\n命令：' +
            msg.commands[idx] +
            '\n退出码：' +
            codeTxt +
            '\n输出：\n' +
            out
        );
    }

    function loadAiPrefs() {
        try {
            return JSON.parse(localStorage.getItem(AI_PREF_KEY) || '{}') || {};
        } catch (_) {
            return {};
        }
    }

    function saveAiPrefs() {
        try {
            const out = {};
            for (const id of ['ai-auto', 'ai-include-output', 'ai-readonly', 'ai-autofix']) {
                const box = $('#' + id);
                if (box) out[id] = !!box.checked;
            }
            localStorage.setItem(AI_PREF_KEY, JSON.stringify(out));
        } catch (_) {}
    }

    /* ---------- 对话持久化（sessionStorage，仅当前标签页，刷新后可恢复） ---------- */

    function aiChatKey(s) {
        return 'webssh.ai.' + [s.host || '', s.port || 22, s.username || ''].join(':');
    }

    function sanitizeAiMessages(list) {
        const out = [];
        for (const m of Array.isArray(list) ? list : []) {
            if (!m || typeof m !== 'object' || m.pending) continue;
            const item = { role: m.role === 'user' ? 'user' : m.role === 'error' ? 'error' : 'assistant' };
            if (typeof m.text === 'string') item.text = m.text.slice(0, 8000);
            if (typeof m.quote === 'string' && m.quote) item.quote = m.quote.slice(0, 2000);
            if (Array.isArray(m.commands)) item.commands = m.commands.filter((c) => typeof c === 'string').slice(0, 12);
            if (m.risk) item.risk = String(m.risk);
            if (Array.isArray(m.warnings)) {
                item.warnings = m.warnings
                    .filter((w) => w && typeof w === 'object')
                    .slice(0, 6)
                    .map((w) => ({ code: String(w.code || ''), message: String(w.message || '').slice(0, 300), pause: !!w.pause }));
            }
            if (m.model) item.model = String(m.model);
            if (m.readonly) item.readonly = true;
            if (m.isDiagnose) item.isDiagnose = true;
            if (m.elapsedMs) item.elapsedMs = Number(m.elapsedMs) || 0;
            if (m.usage && typeof m.usage === 'object') item.usage = m.usage;
            if (typeof m.retryText === 'string' && m.retryText) item.retryText = m.retryText.slice(0, 4000);
            if (m.execState === 'done' || m.execState === 'stopped' || m.execState === 'failed') item.execState = m.execState;
            else if (m.execState === 'running') item.execState = 'stopped';
            if (m.execError) item.execError = String(m.execError).slice(0, 500);
            if (Array.isArray(m.execResults)) {
                item.execResults = m.execResults.slice(0, 12).map((r) => {
                    if (!r || typeof r !== 'object') return null;
                    const res = { state: r.state === 'running' ? 'stopped' : String(r.state || '') };
                    if (r.code != null) res.code = r.code;
                    if (r.ms != null) res.ms = Number(r.ms) || 0;
                    if (typeof r.output === 'string' && r.output) res.output = r.output.slice(-2000);
                    return res;
                });
            }
            out.push(item);
            if (out.length >= 40) out.shift();
        }
        return out;
    }

    function loadAiChat(s) {
        try {
            const raw = sessionStorage.getItem(aiChatKey(s));
            if (!raw) return;
            const data = JSON.parse(raw);
            if (!data || typeof data !== 'object') return;
            s.ai.messages = sanitizeAiMessages(data.messages);
            s.ai.history = Array.isArray(data.history)
                ? data.history
                      .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
                      .slice(-24)
                      .map((h) => ({ role: h.role, content: h.content.slice(0, 6000) }))
                : [];
        } catch (_) {}
    }

    function saveAiChat(s) {
        try {
            const payload = { v: 1, messages: sanitizeAiMessages(s.ai.messages), history: (s.ai.history || []).slice(-24) };
            sessionStorage.setItem(aiChatKey(s), JSON.stringify(payload));
        } catch (_) {}
    }

    function clearAiChat(s) {
        try {
            sessionStorage.removeItem(aiChatKey(s));
        } catch (_) {}
    }

    /* ---------- 引用终端选中内容 ---------- */

    function renderAiQuote() {
        const box = $('#ai-quote');
        const txt = $('#ai-quote-text');
        const s = active();
        const q = s && s.ai.quote ? s.ai.quote : '';
        if (!box) return;
        box.hidden = !q;
        if (txt) {
            const oneLine = q.replace(/\s+/g, ' ').trim();
            txt.textContent = oneLine.length > 90 ? oneLine.slice(0, 90) + '…' : oneLine;
            txt.title = q.slice(0, 500);
        }
    }

    function setAiQuote(s, text) {
        if (!s) return;
        s.ai.quote = String(text || '').slice(0, 4000);
        renderAiQuote();
    }

    async function loadAiStatus() {
        try {
            state.aiStatus = await api('/api/ai/status');
        } catch (_) {
            state.aiStatus = null;
        }
        updateAiEnv();
        return state.aiStatus;
    }

    function updateAiEnv() {
        const osEl = $('#ai-os');
        const hintEl = $('#ai-env-hint');
        const modelEl = $('#ai-model');
        const sendBtn = $('#ai-send');
        const stopBtn = $('#ai-stop');
        const s = active();
        if (osEl) {
            if (!s) {
                osEl.textContent = '没有活动会话';
                osEl.title = '';
            } else if (s.os && (s.os.pretty || s.os.system)) {
                const bits = [];
                bits.push(s.os.pretty || [s.os.system, s.os.release].filter(Boolean).join(' '));
                if (s.os.pkgManager) bits.push(s.os.pkgManager);
                else if (s.os.system) bits.push('未检测到包管理器');
                if (s.os.system) bits.push(s.os.isRoot ? 'root' : '非 root');
                osEl.textContent = bits.filter(Boolean).join(' · ');
                const extra = [];
                if (s.os.id) extra.push('id=' + s.os.id);
                if (s.os.arch) extra.push(s.os.arch);
                if (s.os.hostname) extra.push('主机名 ' + s.os.hostname);
                if (s.cwd) extra.push('目录 ' + s.cwd);
                if (s.os.system) extra.push(s.os.hasSystemd ? 'systemd 可用' : '无 systemd');
                if (s.os.system) extra.push(s.os.hasSudo ? 'sudo 可用' : '无 sudo');
                osEl.title = '自动识别的系统环境' + (extra.length ? '（' + extra.join('，') + '）' : '');
            } else if (s.status === 'ready') {
                osEl.textContent = '正在识别系统…';
                osEl.title = '';
            } else {
                osEl.textContent = '等待会话就绪…';
                osEl.title = '';
            }
        }
        const st = state.aiStatus;
        if (modelEl) modelEl.textContent = st && st.configured ? st.model : '';
        if (hintEl) {
            if (st && !st.configured) {
                hintEl.textContent = 'AI 未配置：请设置环境变量 ' + (st.missing && st.missing.length ? st.missing.join('、') : 'API_KEY、API_URL、MODEL');
                hintEl.classList.add('warn');
            } else {
                hintEl.textContent = '';
                hintEl.classList.remove('warn');
            }
        }
        if (sendBtn) sendBtn.disabled = !!(st && !st.configured) || !s || s.ai.busy || s.ai.executing;
        if (stopBtn) stopBtn.hidden = !s || !(s.ai.busy || s.ai.executing);
    }

    function fmtAiMs(ms) {
        if (!ms || ms < 0) return '';
        return ms < 1000 ? Math.round(ms) + 'ms' : (ms / 1000).toFixed(1) + 's';
    }

    function aiExecStatusText(r) {
        if (!r || !r.state) return '';
        if (r.state === 'running') return '执行中…';
        const dur = fmtAiMs(r.ms);
        const suffix = dur ? '，' + dur : '';
        if (r.state === 'done') return '完成（退出码 0' + suffix + '）';
        if (r.state === 'failed') return '失败' + (r.code != null ? '（退出码 ' + r.code + suffix + '）' : suffix ? '（' + dur + '）' : '');
        if (r.state === 'timeout') return '超时（命令可能仍在运行' + suffix + '）';
        if (r.state === 'stopped') return '已停止' + (dur ? '（' + dur + '）' : '');
        if (r.state === 'skipped') return '已跳过';
        return '';
    }

    function renderAiMessages() {
        const box = $('#ai-messages');
        if (!box) return;
        const s = active();
        box.textContent = '';
        if (!s) {
            box.appendChild(el('div', { class: 'ai-empty' }, [el('p', { text: '当前没有打开的终端会话，连接主机后即可使用 AI 助手。' })]));
            return;
        }
        const list = (s.ai && s.ai.messages) || [];
        if (!list.length) {
            const chips = el(
                'div',
                { class: 'ai-chips' },
                AI_SUGGESTIONS.map((t) =>
                    el('button', { type: 'button', class: 'ai-chip', text: t, 'data-ai-act': 'suggest', 'data-text': t })
                )
            );
            box.appendChild(
                el('div', { class: 'ai-empty' }, [
                    el('div', { class: 'ai-empty-ic', html: icon('ai', 22) }),
                    el('p', { class: 'ai-empty-title', text: '告诉我想在这台服务器上做什么' }),
                    el('p', { class: 'ai-empty-sub', text: '我会先自动识别系统与包管理器，再生成对应命令并发送到终端执行。' }),
                    chips,
                ])
            );
            return;
        }
        list.forEach((m, mi) => {
            if (m.role === 'user') {
                const bubble = el('div', { class: 'ai-bubble' });
                if (m.quote) {
                    const oneLine = String(m.quote).replace(/\s+/g, ' ').trim();
                    bubble.appendChild(el('div', { class: 'ai-msg-quote', text: '引用：' + (oneLine.length > 160 ? oneLine.slice(0, 160) + '…' : oneLine) }));
                }
                bubble.appendChild(document.createTextNode(m.text));
                box.appendChild(el('div', { class: 'ai-msg user' }, [bubble]));
                return;
            }
            const wrap = el('div', { class: 'ai-msg assistant' + (m.role === 'error' ? ' error' : '') });
            const bubble = el('div', { class: 'ai-bubble' });
            if (m.pending) {
                bubble.appendChild(el('div', { class: 'ai-typing' }, [el('i'), el('i'), el('i'), el('span', { text: m.text || 'AI 正在分析…' })]));
            } else {
                if (m.text) {
                    const textBox = el('div', { class: 'ai-text' });
                    renderAiText(textBox, m.text);
                    bubble.appendChild(textBox);
                }
                if (m.risk && m.commands && m.commands.length) {
                    const label = m.risk === 'high' ? '高风险' : m.risk === 'medium' ? '中风险' : '低风险';
                    bubble.appendChild(el('span', { class: 'ai-risk ' + m.risk, text: label }));
                }
            }
            wrap.appendChild(bubble);
            if (!m.pending && m.warnings && m.warnings.length) {
                const wbox = el('div', { class: 'ai-warnings' });
                for (const w of m.warnings) {
                    wbox.appendChild(el('div', { class: 'ai-warning' + (w && w.pause ? ' pause' : ''), text: '⚠ ' + ((w && w.message) || String(w)) }));
                }
                wrap.appendChild(wbox);
            }
            if (!m.pending && m.commands && m.commands.length) {
                const cmds = el('div', { class: 'ai-cmds' });
                let failedIdx = -1;
                m.commands.forEach((cmd, ci) => {
                    const r = (m.execResults && m.execResults[ci]) || null;
                    if (r && (r.state === 'failed' || r.state === 'timeout')) failedIdx = ci;
                    const box = el('div', { class: 'ai-cmd' + (r && r.state ? ' ' + r.state : '') }, [
                        el('div', { class: 'ai-cmd-head' }, [
                            el('span', { class: 'ai-cmd-no', text: '命令 ' + (ci + 1) }),
                            el('span', { class: 'ai-cmd-state', text: aiExecStatusText(r) }),
                            el('button', { type: 'button', class: 'ai-mini', text: '复制', 'data-ai-act': 'copy', 'data-msg': String(mi), 'data-cmd': String(ci) }),
                            el('button', {
                                type: 'button',
                                class: 'ai-mini primary',
                                text: r && r.state === 'running' ? '执行中' : '执行',
                                'data-ai-act': 'run',
                                'data-msg': String(mi),
                                'data-cmd': String(ci),
                            }),
                        ]),
                        el('code', { class: 'ai-cmd-code', text: cmd }),
                    ]);
                    if (r && r.output) {
                        box.appendChild(
                            el('details', { class: 'ai-out', open: r.state === 'failed' || r.state === 'timeout' }, [
                                el('summary', { text: '输出（' + r.output.length + ' 字）' }),
                                el('pre', { text: r.output.slice(-4000) }),
                            ])
                        );
                    }
                    cmds.appendChild(box);
                });
                wrap.appendChild(cmds);
                const actions = [];
                if (failedIdx >= 0 && !s.ai.busy && !s.ai.executing) {
                    actions.push(
                        el('button', {
                            type: 'button',
                            class: 'ai-mini primary',
                            text: '让 AI 分析失败原因',
                            'data-ai-act': 'diagnose',
                            'data-msg': String(mi),
                        })
                    );
                }
                const anyRunning = !!(m.execResults && m.execResults.some((r) => r && r.state === 'running'));
                const allDone = m.commands.every((_, i) => m.execResults && m.execResults[i] && m.execResults[i].state === 'done');
                if (!allDone && !anyRunning && !s.ai.busy && !s.ai.executing) {
                    actions.push(
                        el('button', {
                            type: 'button',
                            class: 'ai-mini',
                            text: '执行全部',
                            'data-ai-act': 'runall',
                            'data-msg': String(mi),
                        })
                    );
                }
                if (actions.length) wrap.appendChild(el('div', { class: 'ai-cmd-actions' }, actions));
            }
            if (!m.pending && m.retryText && !s.ai.busy && !s.ai.executing) {
                wrap.appendChild(
                    el('div', { class: 'ai-cmd-actions' }, [
                        el('button', { type: 'button', class: 'ai-mini', text: '重试', 'data-ai-act': 'retry', 'data-msg': String(mi) }),
                    ])
                );
            }
            if (!m.pending && m.role !== 'error') {
                const meta = [];
                if (m.model) meta.push(m.model);
                if (m.readonly) meta.push('只读模式');
                if (m.isDiagnose) meta.push('自动诊断');
                if (m.elapsedMs) meta.push((m.elapsedMs / 1000).toFixed(1) + 's');
                if (m.usage && m.usage.totalTokens) meta.push(m.usage.totalTokens + ' tokens');
                if (m.execState === 'running') meta.push('正在终端中执行…');
                if (m.execState === 'done') meta.push('命令执行结束');
                if (m.execState === 'stopped') meta.push('已停止执行');
                if (m.execError) meta.push(m.execError);
                if (meta.length) wrap.appendChild(el('div', { class: 'ai-meta', text: meta.join(' · ') }));
            }
            box.appendChild(wrap);
        });
        box.scrollTop = box.scrollHeight;
    }

    function resultFromRun(r) {
        const output = (r && r.output) || '';
        if (r && r.cancelled) return { state: 'stopped', code: null, output };
        if (r && r.timeout) return { state: 'timeout', code: null, output };
        return { state: r && r.code === 0 ? 'done' : 'failed', code: r ? r.code : null, output };
    }

    async function runSingleAiCommand(s, msg, ci) {
        if (s.status !== 'ready') {
            toast('会话尚未连接就绪，请稍后再试', 'err');
            return;
        }
        if (s.ai.executing) {
            toast('已有 AI 命令正在执行，请稍候');
            return;
        }
        s.ai.stopRequested = false;
        s.ai.executing = true;
        msg.execResults = msg.execResults || [];
        msg.execResults[ci] = { state: 'running' };
        renderAiMessages();
        updateAiEnv();
        try {
            const t0 = Date.now();
            const r = await runInTerminal(s, msg.commands[ci], AI_CMD_TIMEOUT);
            const res = resultFromRun(r);
            res.ms = Date.now() - t0;
            msg.execResults[ci] = res;
        } catch (e) {
            msg.execResults[ci] = { state: 'failed', code: null, output: '' };
            toast(String((e && e.message) || e), 'err');
        } finally {
            s.ai.executing = false;
            renderAiMessages();
            updateAiEnv();
            saveAiChat(s);
        }
    }

    async function executeAiCommands(s, msg) {
        if (!msg || !msg.commands || !msg.commands.length || s.ai.executing) return;
        if (s.status !== 'ready') {
            toast('会话尚未连接就绪，命令未执行', 'err');
            return;
        }
        s.ai.executing = true;
        s.ai.stopRequested = false;
        msg.execState = 'running';
        msg.execError = null;
        msg.execResults = [];
        renderAiMessages();
        updateAiEnv();
        try {
            for (let i = 0; i < msg.commands.length; i++) {
                if (s.ai.stopRequested) {
                    for (let j = i; j < msg.commands.length; j++) msg.execResults[j] = { state: 'skipped' };
                    msg.execState = 'stopped';
                    break;
                }
                msg.execResults[i] = { state: 'running' };
                renderAiMessages();
                const t0 = Date.now();
                const r = await runInTerminal(s, msg.commands[i], AI_CMD_TIMEOUT);
                const res = resultFromRun(r);
                res.ms = Date.now() - t0;
                msg.execResults[i] = res;
                if (res.state !== 'done') {
                    // 超时 / 被停止 / 失败都停下，避免后续命令在错误的状态上继续执行
                    for (let j = i + 1; j < msg.commands.length; j++) msg.execResults[j] = { state: 'skipped' };
                    if (res.state === 'stopped' || s.ai.stopRequested) msg.execState = 'stopped';
                    break;
                }
            }
            if (!msg.execState || msg.execState === 'running') msg.execState = 'done';
        } catch (e) {
            msg.execState = 'failed';
            msg.execError = String((e && e.message) || e);
        } finally {
            s.ai.executing = false;
            renderAiMessages();
            updateAiEnv();
            saveAiChat(s);
        }
    }

    async function sendAiMessage(rawText, opts) {
        const o = opts || {};
        if (o.session && !state.sessions.includes(o.session)) return;
        const s = o.session || active();
        if (!s) {
            toast('当前没有打开的会话', 'err');
            return;
        }
        if (s.status !== 'ready') {
            toast('会话尚未连接就绪，请稍后再试', 'err');
            return;
        }
        if (s.ai.busy) {
            toast('AI 正在思考，请稍候');
            return;
        }
        const text = String(rawText || '').trim();
        if (!text) return;
        if (state.aiStatus && state.aiStatus.configured === false) {
            toast('AI 未配置：请设置环境变量 ' + (state.aiStatus.missing || []).join('、'), 'err');
            return;
        }
        const input = $('#ai-input');
        if (input) {
            input.value = '';
            input.style.height = '';
        }
        const quote = s.ai.quote || '';
        s.ai.quote = '';
        renderAiQuote();
        s.ai.stopRequested = false;
        const readonly = !!($('#ai-readonly') && $('#ai-readonly').checked);
        const isDiagnose = !!o.isDiagnose;
        s.ai.messages.push({ role: 'user', text, quote });
        const pending = { role: 'assistant', pending: true, text: '正在识别系统并分析…', retryText: text, readonly, isDiagnose };
        s.ai.messages.push(pending);
        s.ai.busy = true;
        renderAiMessages();
        updateAiEnv();
        const sendBtn = $('#ai-send');
        if (sendBtn) {
            sendBtn.disabled = true;
            sendBtn.textContent = '分析中';
        }
        const controller = new AbortController();
        s.ai.controller = controller;
        try {
            const os = await ensureOs(s);
            const includeOut = $('#ai-include-output') && $('#ai-include-output').checked;
            const lastOutput = includeOut ? allBufferText(s).slice(-2000) : '';
            const recentResults = recentAiResults(s, 4);
            const lastResult = recentResults[0] || null;
            const body = {
                message: text,
                mode: readonly ? 'readonly' : '',
                history: s.ai.history.slice(-12),
                context: {
                    host: s.host || '',
                    username: s.username || '',
                    os: aiOsContext(os),
                    cwd: s.cwd || '',
                    lastOutput,
                    lastResult,
                    recentResults,
                    selection: quote,
                },
            };
            const res = await api('/api/ai/chat', { method: 'POST', body, signal: controller.signal });
            if (s.ai.controller === controller) s.ai.controller = null;
            pending.pending = false;
            pending.retryText = null;
            pending.text = res.reply || '（没有返回说明）';
            pending.commands = Array.isArray(res.commands) ? res.commands : [];
            pending.risk = res.risk || 'low';
            pending.warnings = Array.isArray(res.warnings) ? res.warnings : [];
            pending.model = res.model || '';
            pending.elapsedMs = Number(res.elapsedMs) || 0;
            pending.usage = res.usage && typeof res.usage === 'object' ? res.usage : null;
            s.ai.history.push({ role: 'user', content: text });
            s.ai.history.push({
                role: 'assistant',
                content: pending.text + (pending.commands.length ? '\n' + pending.commands.map((c) => '$ ' + c).join('\n') : ''),
            });
            if (s.ai.history.length > 24) s.ai.history = s.ai.history.slice(-24);
            renderAiMessages();
            if (pending.commands.length && !s.ai.stopRequested) {
                const auto = $('#ai-auto') && $('#ai-auto').checked;
                const hasPauseWarning = (pending.warnings || []).some((w) => w && w.pause);
                if (auto && pending.risk === 'high') {
                    toast('AI 判断该操作风险较高，已暂停自动执行，请确认后手动点击「执行」', 'err');
                } else if (auto && hasPauseWarning) {
                    toast('命令预检发现问题，已暂停自动执行，请查看提示后手动点击「执行」', 'err');
                } else if (auto) {
                    await executeAiCommands(s, pending);
                    const autoFix = $('#ai-autofix') && $('#ai-autofix').checked;
                    if (autoFix && !pending.isDiagnose && !s.ai.stopRequested) {
                        const prompt = buildDiagnosePrompt(pending);
                        if (prompt) pending._autoDiagnose = prompt;
                    }
                }
            }
        } catch (e) {
            if (s.ai.controller === controller) s.ai.controller = null;
            pending.pending = false;
            if (e && e.name === 'AbortError') {
                pending.text = s.ai.stopRequested ? '已停止本次请求。' : '请求已取消。';
            } else {
                pending.role = 'error';
                pending.text = (e && e.message) || 'AI 请求失败';
            }
            renderAiMessages();
        } finally {
            s.ai.busy = false;
            if (sendBtn) sendBtn.textContent = '发送';
            updateAiEnv();
            renderAiMessages();
            saveAiChat(s);
            const nextPrompt = pending._autoDiagnose;
            delete pending._autoDiagnose;
            if (nextPrompt) {
                toast('命令执行失败，正在让 AI 自动分析原因…');
                setTimeout(() => {
                    if (s.ai.busy || !state.sessions.includes(s)) return;
                    sendAiMessage(nextPrompt, { session: s, isDiagnose: true });
                }, 60);
            }
        }
    }

    async function onAiMessagesClick(ev) {
        const btn = ev.target && ev.target.closest ? ev.target.closest('[data-ai-act]') : null;
        if (!btn) return;
        const act = btn.getAttribute('data-ai-act');
        const s = active();
        if (act === 'suggest') {
            const text = btn.getAttribute('data-text') || '';
            sendAiMessage(text);
            return;
        }
        if (!s) return;
        const mi = Number(btn.getAttribute('data-msg'));
        const msg = s.ai.messages[mi];
        if (act === 'retry') {
            const text = msg && msg.retryText;
            if (!text || s.ai.busy) return;
            const idx = s.ai.messages.indexOf(msg);
            if (idx >= 0) {
                s.ai.messages.splice(idx, 1);
                // 连同它前面那条同文用户消息一起移除，避免重试后出现重复气泡
                const prev = s.ai.messages[idx - 1];
                if (prev && prev.role === 'user' && prev.text === text) s.ai.messages.splice(idx - 1, 1);
            }
            renderAiMessages();
            sendAiMessage(text, { session: s, isDiagnose: !!msg.isDiagnose });
            return;
        }
        if (act === 'diagnose') {
            const prompt = buildDiagnosePrompt(msg);
            if (prompt) sendAiMessage(prompt, { session: s, isDiagnose: true });
            return;
        }
        if (act === 'runall') {
            if (!msg || !msg.commands || !msg.commands.length) return;
            if (s.ai.busy || s.ai.executing) {
                toast('已有 AI 命令正在执行，请稍候');
                return;
            }
            if (msg.risk === 'high') {
                const cmdHtml = esc(msg.commands.join('\n')).replace(/\n/g, '<br>');
                const ok = await confirmModal(
                    '高风险操作确认',
                    'AI 判断这组命令风险较高，确定要在终端中依次执行吗？<br><code>' + cmdHtml + '</code>',
                    '仍然执行',
                    true
                );
                if (!ok) return;
            }
            await executeAiCommands(s, msg);
            return;
        }
        const ci = Number(btn.getAttribute('data-cmd'));
        if (!msg || !msg.commands || !msg.commands[ci]) return;
        if (act === 'copy') {
            try {
                await copyText(msg.commands[ci]);
                toast('已复制命令');
            } catch (_) {
                toast('复制失败', 'err');
            }
            return;
        }
        if (act === 'run') {
            if (msg.risk === 'high') {
                const ok = await confirmModal(
                    '高风险操作确认',
                    'AI 判断该命令风险较高，确定要在终端中执行吗？<br><code>' + esc(msg.commands[ci]) + '</code>',
                    '仍然执行',
                    true
                );
                if (!ok) return;
            }
            await runSingleAiCommand(s, msg, ci);
        }
    }

    function exportAiChat() {
        const s = active();
        if (!s) {
            toast('当前没有打开的会话', 'err');
            return;
        }
        const list = (s.ai && s.ai.messages) || [];
        if (!list.some((m) => m && !m.pending)) {
            toast('当前没有可导出的对话', 'err');
            return;
        }
        const lines = [
            '# WebSSH AI 对话',
            '',
            '- 主机：' + (s.host || '') + ':' + (s.port || 22),
            '- 用户：' + (s.username || ''),
            '- 导出时间：' + new Date().toLocaleString(),
            '',
        ];
        for (const m of list) {
            if (!m || m.pending) continue;
            if (m.role === 'user') {
                lines.push('## 用户', '');
                if (m.quote) lines.push('> 引用：' + String(m.quote).replace(/\n/g, '\n> '), '');
                lines.push(m.text || '', '');
                continue;
            }
            lines.push(m.role === 'error' ? '## 错误' : '## AI' + (m.model ? '（' + m.model + '）' : ''), '');
            lines.push(m.text || '', '');
            if (m.warnings && m.warnings.length) {
                for (const w of m.warnings) lines.push('- ⚠ ' + ((w && w.message) || w));
                lines.push('');
            }
            if (m.commands && m.commands.length) {
                m.commands.forEach((cmd, i) => {
                    const r = (m.execResults && m.execResults[i]) || null;
                    lines.push('```bash', cmd, '```');
                    if (r && r.state) lines.push('- 状态：' + aiExecStatusText(r));
                    if (r && r.output) lines.push('```text', r.output.slice(-2000), '```');
                });
                lines.push('');
            }
        }
        const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        a.href = url;
        a.download = 'webssh-ai-' + String(s.host || 'session').replace(/[^a-zA-Z0-9._-]/g, '_') + '-' + stamp + '.md';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('已导出 AI 对话');
    }

    function toggleAiPanel(force) {
        const panel = $('#ai-panel');
        const view = $('#view-term');
        if (!panel || !view) return;
        const open = force === undefined ? panel.hidden : !!force;
        panel.hidden = !open;
        state.aiOpen = open;
        view.classList.toggle('ai-open', open);
        const btn = $('#btn-ai');
        if (btn) btn.classList.toggle('on', open);
        if (open) {
            updateAiEnv();
            renderAiQuote();
            renderAiMessages();
            loadAiStatus();
            const s = active();
            if (s) ensureOs(s).then(() => updateAiEnv());
            setTimeout(() => {
                fitActive();
                const input = $('#ai-input');
                if (input) input.focus();
            }, 40);
        } else {
            setTimeout(() => fitActive(), 40);
        }
    }

    /* ------------------------------------------------------------ session */

    function wsUrl(opts) {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const q = new URLSearchParams();
        if (opts.hostId) q.set('hostId', opts.hostId);
        else {
            q.set('host', opts.host || '');
            q.set('port', String(opts.port || 22));
        }
        return proto + '//' + location.host + '/ws?' + q.toString();
    }

    function connect(s) {
        const ws = new WebSocket(wsUrl(s.opts));
        ws.binaryType = 'arraybuffer';
        s.ws = ws;

        ws.onopen = () => {
            send(s, {
                t: 'init',
                hostId: s.opts.hostId || undefined,
                host: s.opts.host || undefined,
                port: s.opts.port || undefined,
                username: s.opts.username || undefined,
                password: s.opts.password || undefined,
                privateKey: s.opts.privateKey || undefined,
                cols: s.term.cols,
                rows: s.term.rows,
                record: !!(c.getSettings && c.getSettings().record),
            });
            // first round trip right away so the RTT cell fills in immediately
            send(s, { t: 'ping', ts: Date.now() });
            s.pingTimer = setInterval(() => {
                if (s.ws && s.ws.readyState === 1) send(s, { t: 'ping', ts: Date.now() });
            }, 5000);
        };

        ws.onmessage = (ev) => {
            if (typeof ev.data === 'string') {
                let msg;
                try {
                    msg = JSON.parse(ev.data);
                } catch (_) {
                    return;
                }
                onMessage(s, msg);
            } else if (ev.data instanceof ArrayBuffer) {
                feedOutput(s, new Uint8Array(ev.data));
            } else if (ev.data && ev.data.arrayBuffer) {
                ev.data.arrayBuffer().then((buf) => feedOutput(s, new Uint8Array(buf)));
            }
        };

        ws.onerror = () => {
            s.status = 'err';
            updateTab(s);
            if (s.id === state.activeId) renderHostbar();
        };

        ws.onclose = () => {
            if (s.pingTimer) clearInterval(s.pingTimer);
            s.pingTimer = null;
            failSftp(s, '会话已断开');
            failAi(s, '会话已断开');
            // 只有「还没连上就断了」才算异常。已经 ready 或正常退出的会话保持原状态，
            // 否则用户敲完 exit 之后标签会莫名其妙变红。
            if (s.status === 'ready') s.status = 'closed';
            else if (s.status === 'wait') s.status = 'err';
            updateTab(s);
            if (s.id === state.activeId) renderHostbar();
        };
    }

    function onMessage(s, msg) {
        switch (msg.t) {
            case 'status':
                if (msg.phase === 'tcp') {
                    sysLine(s, msg.message, '38;5;245');
                } else if (msg.phase === 'auth') {
                    sysLine(s, msg.message + (msg.hostKeyType ? ' [' + msg.hostKeyType + ']' : ''), '38;5;245');
                } else if (msg.phase === 'closed') {
                    s.status = 'err';
                    updateTab(s);
                    sysLine(s, msg.message, '38;5;203');
                }
                break;

            case 'ready':
                s.status = 'ready';
                updateTab(s);
                if (s.id === state.activeId) {
                    renderHostbar();
                    // 用户点「连接」之后就该能直接打字，不该再点一次终端
                    if (!$('#view-term').hidden) s.term.focus();
                    if (state.aiOpen) {
                        ensureOs(s).then(() => updateAiEnv());
                        updateAiEnv();
                        renderAiMessages();
                    }
                }
                break;

            case 'banner':
                if (msg.message) s.term.write(msg.message.replace(/\r?\n/g, '\r\n'));
                break;

            case 'os':
                s.os = msg;
                if (s.id === state.activeId) {
                    renderHostbar();
                    if (state.aiOpen) updateAiEnv();
                }
                break;

            case 'exec': {
                const pending = s.execPending && s.execPending.get(msg.id);
                if (!pending) break;
                if (msg.ok) pending.resolve(msg);
                else pending.reject(new Error(msg.error || '远程命令执行失败'));
                break;
            }

            case 'stats':
                s.stats = msg.stats;
                s.statsOff = false;
                if (typeof msg.stats.cpu === 'number') {
                    s.hist.push(msg.stats.cpu);
                    if (s.hist.length > 40) s.hist.shift();
                }
                if (s.id === state.activeId) {
                    updateStats(s);
                    const osEl = $('#hb-os');
                    if (osEl && s.stats.uptime) {
                        const bits = [];
                        if (s.os) {
                            bits.push(s.os.pretty || [s.os.system, s.os.release].filter(Boolean).join(' ') || '');
                            if (s.os.arch) bits.push(s.os.arch);
                        }
                        bits.push('已运行 ' + fmtUptime(s.stats.uptime));
                        osEl.textContent = bits.filter(Boolean).join(' · ');
                    }
                }
                break;

            case 'stats-off':
                s.statsOff = true;
                s.stats = null;
                if (s.id === state.activeId) updateStats(s);
                break;

            case 'pong':
                if (msg.ts) s.rtt = Math.max(0, Date.now() - msg.ts);
                if (s.id === state.activeId) updateStats(s);
                break;

            case 'toast':
                toast(msg.message);
                break;

            case 'exit':
                s.status = 'closed';
                updateTab(s);
                sysLine(s, '会话已结束' + (msg.code != null ? '（退出码 ' + msg.code + '）' : ''), '38;5;245');
                if (s.id === state.activeId) renderHostbar();
                break;

            case 'eof':
                break;

            case 'error':
                s.status = 'err';
                updateTab(s);
                // 指纹变了：除了在终端留一行说明，再给一个「删除旧记录并重连」的出口，
                // 省掉「切到主机密钥页 → 找到这条 → 删掉 → 回来重连」的四步操作。
                if (msg.hostKeyMismatch) askReplaceHostKey(s, msg.hostKeyMismatch);
                else sysLine(s, msg.message || '发生未知错误', '38;5;203');
                if (s.id === state.activeId) renderHostbar();
                break;

            case 'hostkey':
                askHostKey(s, msg);
                break;

            case 'kbd':
                askKbd(s, msg);
                break;

            case 'sftp': {
                const pending = s.sftpPending.get(msg.id);
                if (!pending) break;
                if (msg.ok) pending.resolve(msg);
                else pending.reject(new Error(msg.error || '文件操作失败'));
                break;
            }

            default:
                break;
        }
    }

    /* ------------------------------------------------------- auth dialogs */

    function askHostKey(s, msg) {
        const body = el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
            el('p', {
                class: 'note-box',
                style: 'margin:0',
                text:
                    '首次连接到 ' + msg.host + ':' + msg.port + '，请确认下面这台主机的身份。' +
                    '接受后会记入「主机密钥」，之后指纹变化将自动拒绝连接。',
            }),
            el('div', { class: 'fp', text: (msg.type || '') + '\n' + (msg.fingerprint || '') }),
        ]);
        const foot = el('div', { style: 'display:flex;gap:8px' }, [
            el('button', {
                class: 'btn',
                type: 'button',
                text: '取消',
                onclick: () => {
                    send(s, { t: 'hostkey', id: msg.id, accept: false });
                    m.close();
                },
            }),
            el('button', {
                class: 'btn primary',
                type: 'button',
                text: '信任并保存',
                onclick: () => {
                    send(s, { t: 'hostkey', id: msg.id, accept: true });
                    m.close();
                },
            }),
        ]);
        const m = modal({ title: '验证主机密钥', body, footer: foot, onClose: () => send(s, { t: 'hostkey', id: msg.id, accept: false }) });
    }

    /**
     * 指纹和本地记录不一致（典型场景：机器重装系统后 sshd 重新生成了主机密钥）。
     * 服务端已经把 key / 新旧指纹一起带过来了，这里直接给「删除并重连」，
     * 但删除动作仍然要用户自己点，绝不自动放行新指纹。
     */
    function askReplaceHostKey(s, info) {
        const addr = (info.host || s.host || '') + ':' + (info.port || s.port || 22);
        sysLine(s, addr + ' 的主机密钥已变更，连接已在认证前中止', '38;5;203');

        const body = el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
            el('p', {
                class: 'note-box',
                style: 'margin:0',
                text:
                    addr +
                    ' 的主机密钥和本地记录不一致，连接在认证之前就被中止了。' +
                    '机器重装系统、重装 sshd、或换过主机密钥都会出现这种情况；' +
                    '如果不是你做的，请直接取消 —— 那可能是中间人在冒充这台服务器。',
            }),
            el('div', {
                class: 'fp',
                text:
                    '已保存  ' + (info.saved || '(空)') +
                    '\n服务器  ' + (info.current || '(空)') +
                    (info.type ? '\n算法    ' + info.type : ''),
            }),
            el('p', {
                class: 'note-box',
                style: 'margin:0',
                text: '删除后会立即重连，并重新弹出「验证主机密钥」——那一步仍然需要你自己核对指纹，不会自动信任。',
            }),
        ]);

        let busy = false;
        async function forget() {
            if (busy) return;
            if (!c.onForgetHostKey) {
                toast('请到「主机密钥」页手动删除该记录后重连', 'err');
                return;
            }
            busy = true;
            try {
                await c.onForgetHostKey(info.key);
            } catch (e) {
                busy = false;
                toast(String((e && e.message) || e), 'err');
                return;
            }
            m.close();
            toast('已删除旧的主机密钥记录，正在重连 …');
            // 弹窗开着的时候标签可能已经被关掉了，这时只删记录、不重连
            if (state.sessions.indexOf(s) >= 0) restartSession(s);
        }

        const foot = el('div', { style: 'display:flex;gap:8px' }, [
            el('button', { class: 'btn', type: 'button', text: '取消', onclick: () => m.close() }),
            el('button', { class: 'btn danger', type: 'button', text: '删除旧记录并重连', onclick: forget }),
        ]);
        const m = modal({ title: '主机密钥已变更', body, footer: foot, width: '540px' });
    }

    function askKbd(s, msg) {
        const prompts = msg.prompts || [];
        const inputs = [];
        const body = el('div', { style: 'display:flex;flex-direction:column;gap:10px' });
        if (msg.instruction) body.appendChild(el('p', { class: 'note-box', style: 'margin:0', text: msg.instruction }));
        prompts.forEach((p, i) => {
            const input = el('input', { type: p.echo ? 'text' : 'password', autocomplete: 'off' });
            inputs.push(input);
            body.appendChild(el('label', { text: p.prompt || '输入 ' + (i + 1) }, [input]));
        });
        const submit = () => {
            send(s, { t: 'kbd', id: msg.id, answers: inputs.map((i) => i.value) });
            m.close();
        };
        const form = el('form', { onsubmit: (ev) => { ev.preventDefault(); submit(); } }, [body]);
        const foot = el('div', { style: 'display:flex;gap:8px' }, [
            el('button', {
                class: 'btn',
                type: 'button',
                text: '取消',
                onclick: () => {
                    send(s, { t: 'kbd', id: msg.id, answers: null });
                    m.close();
                },
            }),
            el('button', { class: 'btn primary', type: 'submit', text: '提交', onclick: submit }),
        ]);
        const m = modal({ title: msg.name || '键盘交互认证', body: form, footer: foot, onClose: () => send(s, { t: 'kbd', id: msg.id, answers: null }) });
    }

    /* ------------------------------------------------------------- create */

    function openSession(opts) {
        const id = 's' + ++state.seq;
        const pane = el('div', { class: 'pane' });
        const holder = el('div', { style: 'height:100%;width:100%' });
        pane.appendChild(holder);
        panesEl.appendChild(pane);

        const term = new window.Terminal({
            theme: THEME,
            fontFamily: FONT_STACK,
            fontSize: fontSize(),
            lineHeight: 1.25,
            cursorBlink: true,
            cursorStyle: 'bar',
            scrollback: 8000,
            allowTransparency: true,
            macOptionIsMeta: true,
            rightClickSelectsWord: false,
        });
        const fit = new window.FitAddon.FitAddon();
        term.loadAddon(fit);
        term.open(holder);

        const s = {
            id,
            opts,
            hostId: opts.hostId || null,
            host: opts.host || '',
            port: opts.port || 22,
            username: opts.username || '',
            name: opts.name || opts.host || '会话',
            term,
            fit,
            pane,
            ws: null,
            status: 'wait',
            stats: null,
            statsOff: false,
            hist: [],
            rtt: null,
            os: null,
            cwd: '',
            pingTimer: null,
            tabEl: null,
            _ui: null,
            sftpPending: new Map(),
            sftpSeq: 0,
            execPending: new Map(),
            execSeq: 0,
            ai: {
                messages: [],
                history: [],
                quote: '',
                busy: false,
                executing: false,
                stopRequested: false,
                controller: null,
                watch: null,
                osPromise: null,
            },
        };
        state.sessions.push(s);
        loadAiChat(s);
        // 监听 shell 通过 OSC 7 上报的当前目录（zsh/bash 配置后可用），作为 AI 上下文
        try {
            if (term.parser && typeof term.parser.registerOscHandler === 'function') {
                term.parser.registerOscHandler(7, (data) => {
                    try {
                        let p = String(data || '').trim();
                        if (!p) return true;
                        if (p.startsWith('file://')) p = decodeURIComponent(new URL(p).pathname || '');
                        if (p && p.startsWith('/')) s.cwd = p.slice(0, 300);
                    } catch (_) {}
                    return true;
                });
            }
        } catch (_) {}
        renderTabs();

        term.onData((data) => sendInput(s, data));
        // 按键条上暂存的 Ctrl/Alt 也要能作用于真实键盘：点 Ctrl 再敲 c = Ctrl+C。
        // 键盘本身已经带修饰键的事件交给 xterm 原样处理，别和浏览器快捷键抢。
        term.attachCustomKeyEventHandler((ev) => {
            if (ev.type !== 'keydown' || (!state.ctrl && !state.alt)) return true;
            if (ev.ctrlKey || ev.metaKey || ev.altKey) return true;
            const seq = ev.key.length === 1 ? ev.key : SPECIAL_KEYS[ev.key];
            if (!seq) return true;
            sendInput(s, applyModifiers(seq, state.ctrl, state.alt));
            clearMods();
            ev.preventDefault();
            return false;
        });
        term.onResize(({ cols, rows }) => send(s, { t: 'resize', cols, rows }));

        setActive(id, true);
        connect(s);
        return s;
    }

    function setActive(id, silent) {
        const s = state.sessions.find((x) => x.id === id);
        if (!s) return;
        state.activeId = id;
        for (const other of state.sessions) {
            other.pane.classList.toggle('on', other.id === id);
            if (other.tabEl) other.tabEl.classList.toggle('on', other.id === id);
        }
        renderHostbar();
        if (state.aiOpen) {
            updateAiEnv();
            renderAiQuote();
            renderAiMessages();
            if (s.status === 'ready') ensureOs(s).then(() => updateAiEnv());
        }
        requestAnimationFrame(() => {
            fitSession(s);
            if (!silent) s.term.focus();
        });
    }

    function fitSession(s) {
        try {
            s.fit.fit();
        } catch (_) {}
    }

    function closeSession(id) {
        const idx = state.sessions.findIndex((s) => s.id === id);
        if (idx < 0) return;
        const s = state.sessions[idx];
        failSftp(s, '会话已关闭');
        failAi(s, '会话已关闭');
        try {
            if (s.ws && s.ws.readyState === 1) s.ws.send(JSON.stringify({ t: 'close' }));
            if (s.ws) s.ws.close();
        } catch (_) {}
        if (s.pingTimer) clearInterval(s.pingTimer);
        try {
            s.term.dispose();
        } catch (_) {}
        s.pane.remove();
        state.sessions.splice(idx, 1);
        if (state.activeId === id) {
            const next = state.sessions[Math.min(idx, state.sessions.length - 1)];
            state.activeId = next ? next.id : null;
            if (next) setActive(next.id, true);
        }
        renderTabs();
        renderHostbar();
        if (!state.sessions.length && c.onEmpty) c.onEmpty();
    }

    function restart() {
        restartSession(active());
    }

    function restartSession(s) {
        if (!s) return;
        failSftp(s, '会话已重连');
        failAi(s, '会话已重连');
        try {
            if (s.ws) {
                s.ws.onclose = null;
                s.ws.send(JSON.stringify({ t: 'close' }));
                s.ws.close();
            }
        } catch (_) {}
        if (s.pingTimer) clearInterval(s.pingTimer);
        s.status = 'wait';
        s.stats = null;
        s.statsOff = false;
        s.hist = [];
        s.rtt = null;
        s.os = null;
        s.cwd = '';
        s.term.reset();
        updateTab(s);
        renderHostbar();
        if (state.aiOpen) {
            updateAiEnv();
            renderAiMessages();
        }
        sysLine(s, '正在重新连接 …', '38;5;245');
        connect(s);
    }

    function duplicate() {
        const s = active();
        if (!s) return;
        openSession(Object.assign({}, s.opts));
    }

    /* ---------------------------------------------------------- key bar */

    function arrowSeq(final) {
        return applyModifiers('\x1b[' + final, state.ctrl, state.alt);
    }

    function syncMods() {
        const box = $('#keys');
        if (!box) return;
        for (const b of box.querySelectorAll('[data-mod]')) {
            const on = Boolean(state[b.dataset.mod]);
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
    }

    function clearMods() {
        state.ctrl = false;
        state.alt = false;
        syncMods();
    }

    function buildKeys() {
        const box = $('#keys');
        if (!box) return;
        box.textContent = '';
        for (const k of KEYS) {
            const btn = el('button', { class: 'key', type: 'button', text: k.label });
            if (k.mod) {
                btn.dataset.mod = k.mod;
                btn.title = '修饰键：点一下后再点其他键（或敲键盘），用后自动松开';
                btn.setAttribute('aria-pressed', 'false');
                btn.addEventListener('click', () => {
                    state[k.mod] = !state[k.mod];
                    syncMods();
                    if (state[k.mod]) toast((k.mod === 'ctrl' ? 'Ctrl' : 'Alt') + ' 已按下：再点一个键或敲键盘发送组合键');
                    // 修饰键点完立刻把焦点还给终端，接下来敲键盘才会送到这里
                    const s = active();
                    if (s) s.term.focus();
                });
            } else {
                btn.addEventListener('click', () => {
                    const s = active();
                    if (!s) {
                        toast('当前没有打开的会话', 'err');
                        return;
                    }
                    const seq = k.arrow ? '\x1b[' + k.arrow : k.send;
                    sendInput(s, applyModifiers(seq, state.ctrl, state.alt));
                    clearMods();
                    s.term.focus();
                });
            }
            box.appendChild(btn);
        }
        syncMods();
    }

    /* ------------------------------------------------------------- bindings */

    function bind() {
        if (bound) return;
        bound = true;

        buildKeys();
        renderTabs();
        renderHostbar();
        // 只绑一次，挂在 document 捕获阶段，覆盖所有会话的 pane：
        // 防止下拉刷新，并让触屏长按能弹浏览器原生菜单
        bindOverscrollGuard();
        bindNativeLongPress();

        const on = (sel, ev, fn) => {
            const node = $(sel);
            if (node) node.addEventListener(ev, fn);
        };

        on('.term-top-actions [data-act="back"]', 'click', () => c.onBack && c.onBack());
        on('.term-top-actions [data-act="settings"]', 'click', () => c.onSettings && c.onSettings());
        on('.term-top-actions [data-act="logout"]', 'click', () => c.onLogout && c.onLogout());
        on('#btn-snippets', 'click', () => c.onSnippets && c.onSnippets(sendToActive));
        on('#btn-files', 'click', () => {
            const s = active();
            if (!s) {
                toast('当前没有打开的会话', 'err');
                return;
            }
            if (s.status !== 'ready') {
                toast('会话还没连接就绪，请稍后再试', 'err');
                return;
            }
            if (c.onFiles) c.onFiles(s);
        });
        on('#btn-dup', 'click', duplicate);
        on('#btn-ai', 'click', () => toggleAiPanel());
        on('#ai-close', 'click', () => toggleAiPanel(false));
        on('#ai-stop', 'click', () => stopAi(active()));
        on('#ai-export', 'click', exportAiChat);
        // 恢复/保存 AI 面板选项偏好（自动执行、附带输出、只读模式、自动诊断）
        const aiPrefs = loadAiPrefs();
        for (const [id, dflt] of [
            ['ai-auto', true],
            ['ai-include-output', false],
            ['ai-readonly', false],
            ['ai-autofix', false],
        ]) {
            const box = $('#' + id);
            if (!box) continue;
            box.checked = typeof aiPrefs[id] === 'boolean' ? aiPrefs[id] : dflt;
            box.addEventListener('change', saveAiPrefs);
        }
        on('#ai-clear', 'click', () => {
            const s = active();
            if (!s) return;
            if (s.ai.busy || s.ai.executing) {
                toast('AI 正在处理中，请稍后再清空');
                return;
            }
            s.ai.messages = [];
            s.ai.history = [];
            s.ai.quote = '';
            clearAiChat(s);
            renderAiQuote();
            renderAiMessages();
        });
        on('#ai-quote-btn', 'click', () => {
            const s = active();
            if (!s) return;
            const sel = String(s.term.getSelection() || '').trim();
            if (!sel) {
                toast('请先在终端中选中要引用的文本', 'err');
                return;
            }
            setAiQuote(s, sel);
            toast('已引用选中内容');
            const input = $('#ai-input');
            if (input) input.focus();
        });
        on('#ai-quote-clear', 'click', () => {
            const s = active();
            if (s) s.ai.quote = '';
            renderAiQuote();
        });
        on('#ai-form', 'submit', (ev) => {
            ev.preventDefault();
            const input = $('#ai-input');
            sendAiMessage(input ? input.value : '');
        });
        const aiInput = $('#ai-input');
        if (aiInput) {
            aiInput.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
                    ev.preventDefault();
                    sendAiMessage(aiInput.value);
                }
            });
            // 输入框随内容自动增高（最多 140px，再超出由 textarea 自己滚动）
            aiInput.addEventListener('input', () => {
                aiInput.style.height = 'auto';
                aiInput.style.height = Math.min(140, Math.max(54, aiInput.scrollHeight)) + 'px';
            });
        }
        const aiMsgs = $('#ai-messages');
        if (aiMsgs) aiMsgs.addEventListener('click', onAiMessagesClick);
        on('#btn-reconnect', 'click', restart);
        on('#btn-disconnect', 'click', () => {
            const s = active();
            if (s) closeSession(s.id);
        });
        on('#btn-fullscreen', 'click', toggleFullscreen);
        on('#btn-logs', 'click', () => c.onLogs && c.onLogs(active()));
        on('#btn-help', 'click', showHelp);

        window.addEventListener('resize', () => {
            const s = active();
            if (s) fitSession(s);
        });
        document.addEventListener('fullscreenchange', () => {
            const s = active();
            if (s) setTimeout(() => fitSession(s), 60);
        });

        document.addEventListener('keydown', (ev) => {
            if ($('#view-term').hidden) return;
            const mod = ev.ctrlKey || ev.metaKey;
            // Alt+A：开关 AI 助手面板（用 code 认物理按键，macOS Option+A 会打出 å）
            if (ev.altKey && !mod && (ev.code === 'KeyA' || (ev.key || '').toLowerCase() === 'a')) {
                if (!document.querySelector('#modal-root .modal')) {
                    ev.preventDefault();
                    toggleAiPanel();
                }
                return;
            }
            if (mod && ev.shiftKey && ev.key.toLowerCase() === 'c') {
                const s = active();
                if (s && s.term.hasSelection()) {
                    copyText(s.term.getSelection());
                    ev.preventDefault();
                }
                return;
            }
            if (mod && ev.shiftKey && ev.key.toLowerCase() === 'v') {
                navigator.clipboard
                    .readText()
                    .then((text) => {
                        const s = active();
                        if (s && text) return pasteInto(s, text);
                    })
                    .catch(() => toast('浏览器拒绝了剪贴板读取', 'err'));
                ev.preventDefault();
                return;
            }
            if (mod && ev.shiftKey && ev.key.toLowerCase() === 'f') {
                toggleFullscreen();
                ev.preventDefault();
                return;
            }
            if (mod && ev.shiftKey && ev.key.toLowerCase() === 'r') {
                restart();
                ev.preventDefault();
                return;
            }
            if (mod && ev.shiftKey && ev.key.toLowerCase() === 'w') {
                const s = active();
                if (s) closeSession(s.id);
                ev.preventDefault();
                return;
            }
            if (ev.altKey && /^[1-9]$/.test(ev.key)) {
                const s = state.sessions[Number(ev.key) - 1];
                if (s) {
                    setActive(s.id);
                    ev.preventDefault();
                }
            }
        });
    }

    function sendToActive(command) {
        const s = active();
        if (!s) {
            toast('当前没有打开的会话', 'err');
            return false;
        }
        sendInput(s, command.replace(/\r?\n/g, '\r') + '\r');
        s.term.focus();
        return true;
    }

    function toggleFullscreen() {
        const node = $('#view-term');
        if (!document.fullscreenElement) {
            (node.requestFullscreen || node.webkitRequestFullscreen || function () {}).call(node);
        } else {
            (document.exitFullscreen || document.webkitExitFullscreen || function () {}).call(document);
        }
    }

    function showHelp() {
        const rows = SHORTCUTS.map((r) =>
            el('div', { class: 'list-row' }, [
                el('span', { class: 'grow mono', text: r[0] }),
                el('span', { style: 'color:#8b857a;font-size:12px', text: r[1] }),
            ])
        );
        modal({
            title: '快捷键',
            body: el('div', { class: 'list' }, rows),
        });
    }

    /* -------------------------------------------------------------- public */

    return {
        init: bind,
        open: openSession,
        setActive,
        close: closeSession,
        restart,
        duplicate,
        sendToActive,
        active,
        sftpRequest(session, payload, timeoutMs) {
            return sftpRequest(session || active(), payload, timeoutMs);
        },
        sessions: () => state.sessions,
        setFontSize(size) {
            for (const s of state.sessions) {
                s.term.options.fontSize = size;
                fitSession(s);
            }
        },
        fitActive() {
            const s = active();
            if (s) fitSession(s);
        },
    };
}
