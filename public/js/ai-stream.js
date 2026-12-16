// 终端输出中 AI 命令隐藏标记的过滤器（纯逻辑，可在 Node 中单测）。
//
// AI 命令执行完后，shell 会执行一段 printf 输出隐藏标记：
//   ESC ] 9999 ; AI<token> ; <exit code> BEL
// 但这段 printf 命令行本身会被 tty/shell 回显，而且在窄终端下 readline 会在字符之间
// 插入 \r、空格、\x1b[K 等控制序列（甚至折行），不能按完整字符串匹配来剥离。
//
// 处理方式（按行状态机）：
// - 普通行照常交给 onWrite；
// - 某行过滤掉控制序列/空白后若包含本次 token，就判定为回显的标记命令：
//   调用 onErase 清掉当前行（提示符可能已经输出），并丢弃该行直到换行；
// - 不完整的当前行只保留末尾 lineHold 字节用于判断，其余照常输出；若 holdMs 内没有新输出
//   （例如 sudo 密码提示正在等待输入），就把保留部分也刷出，避免提示被藏住；
// - 检测到完整标记时回调 onMarker(code)，标记之后的字节交给 onAfter（后续 shell 提示符）。

const EMPTY = new Uint8Array(0);

function concat(a, b) {
    if (!a || !a.length) return b || EMPTY;
    if (!b || !b.length) return a;
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
}

function toLatin1(buf) {
    let str = '';
    for (let i = 0; i < buf.length; i++) str += String.fromCharCode(buf[i]);
    return str;
}

/** 去掉 ANSI 控制序列、空白与退格，只留可见 ASCII 字符 */
export function filteredText(buf) {
    let out = '';
    for (let i = 0; i < buf.length; i++) {
        const c = buf[i];
        if (c === 0x1b) {
            const n = buf[i + 1];
            if (n === 0x5b) {
                i += 2;
                while (i < buf.length && !(buf[i] >= 0x40 && buf[i] <= 0x7e)) i++;
            } else if (n === 0x5d) {
                i += 2;
                while (i < buf.length && buf[i] !== 0x07 && buf[i] !== 0x1b) i++;
            } else {
                i += 1;
            }
            continue;
        }
        if (c === 0x20 || c === 0x09 || c === 0x0d || c === 0x08 || c === 0x0a) continue;
        if (c >= 0x21 && c <= 0x7e) out += String.fromCharCode(c);
    }
    return out;
}

/** 末尾若是被 TCP/SSH 分片截断的隐藏标记前缀，先扣下来等下一块拼接 */
export function splitPartialMarker(buf, token) {
    const max = 40;
    const start = Math.max(0, buf.length - max);
    let esc = -1;
    for (let i = buf.length - 1; i >= start; i--) {
        if (buf[i] === 0x1b) {
            esc = i;
            break;
        }
    }
    if (esc < 0) return { usable: buf, partial: EMPTY };
    const tail = toLatin1(buf.subarray(esc));
    let partial = false;
    if (token) {
        const head = '\x1b]9999;AI' + token + ';';
        if (head.startsWith(tail)) partial = true;
        else if (tail.startsWith(head) && /^\d*$/.test(tail.slice(head.length))) partial = true;
    } else {
        partial = /^\x1b(\](\d{0,4}(;(A(I([A-Za-z0-9_]*)(;(\d*))?)?)?)?)?)?$/.test(tail);
    }
    if (partial) return { usable: buf.subarray(0, esc), partial: buf.subarray(esc).slice() };
    return { usable: buf, partial: EMPTY };
}

export class AiMarkerFilter {
    /**
     * @param {string} token 本次命令的唯一标记
     * @param {object} opts  onWrite/onErase/onMarker/onAfter 回调，holdMs/lineHold 可调
     */
    constructor(token, opts) {
        const o = opts || {};
        this.token = String(token);
        this.holdMs = o.holdMs == null ? 250 : o.holdMs;
        this.lineHold = o.lineHold == null ? 256 : o.lineHold;
        this.onWrite = o.onWrite || (() => {});
        this.onErase = o.onErase || (() => {});
        this.onMarker = o.onMarker || (() => {});
        this.onAfter = o.onAfter || (() => {});
        this.pending = EMPTY;
        this.partial = EMPTY;
        this.suppress = false;
        this.erased = false;
        this.lineWritten = false;
        this.holdTimer = null;
        this.done = false;
    }

    // 写出字节并记录当前行是否已经有内容显示在终端上（决定清行时是否需要真的擦除）
    emitWrite(bytes) {
        if (!bytes || !bytes.length) return;
        this.onWrite(bytes);
        let lastNl = -1;
        for (let i = bytes.length - 1; i >= 0; i--) {
            if (bytes[i] === 0x0a) {
                lastNl = i;
                break;
            }
        }
        if (lastNl >= 0) this.lineWritten = lastNl < bytes.length - 1;
        else this.lineWritten = true;
    }

    push(u8) {
        if (!u8 || !u8.length) return;
        if (this.done) {
            this.onAfter(u8);
            return;
        }
        this.clearHold();
        this.pending = concat(concat(this.pending, this.partial), u8.slice());
        this.partial = EMPTY;
        this.pump();
    }

    pump() {
        const buf = this.pending;
        const str = toLatin1(buf);
        const re = /\x1b\]9999;AI([A-Za-z0-9_]+);(\d+)\x07/g;
        let m;
        let hit = null;
        while ((m = re.exec(str))) {
            if (m[1] === this.token) {
                hit = m;
                break;
            }
        }
        if (hit) {
            this.clearHold();
            const pre = buf.subarray(0, hit.index);
            const post = buf.subarray(hit.index + hit[0].length);
            this.pending = EMPTY;
            this.partial = EMPTY;
            this.process(pre, true);
            this.done = true;
            this.onMarker(Number(hit[2]));
            if (post.length) this.onAfter(post);
            return;
        }
        const split = splitPartialMarker(buf, this.token);
        const keep = this.process(split.usable, false);
        this.pending = keep;
        this.partial = split.partial;
        this.armHold();
    }

    // 处理标记之前（或暂无标记）的输出流，返回需要留到下一块继续判断的行尾字节
    process(bytes, final) {
        let pos = 0;
        let keep = EMPTY;
        while (pos < bytes.length) {
            if (this.suppress) {
                let nl = -1;
                for (let i = pos; i < bytes.length; i++) {
                    if (bytes[i] === 0x0a) {
                        nl = i;
                        break;
                    }
                }
                if (nl < 0) {
                    pos = bytes.length;
                    break;
                }
                pos = nl + 1;
                this.suppress = false;
                this.erased = false;
                this.lineWritten = false;
                continue;
            }
            let nl = -1;
            for (let i = pos; i < bytes.length; i++) {
                if (bytes[i] === 0x0a) {
                    nl = i;
                    break;
                }
            }
            const complete = nl >= 0;
            const end = complete ? nl + 1 : bytes.length;
            const seg = bytes.subarray(pos, end);
            if (filteredText(seg).includes(this.token)) {
                // 回显的 printf 命令行：清掉当前行（提示符可能已经输出）并丢弃整行
                if (!this.erased && this.lineWritten) {
                    this.onErase();
                    this.erased = true;
                }
                if (complete) {
                    this.suppress = false;
                    this.erased = false;
                    this.lineWritten = false;
                } else {
                    this.suppress = true;
                }
                pos = end;
                continue;
            }
            if (!complete && !final) {
                // 不完整的当前行先保留末尾一小段，用来判断它会不会是回显的标记命令行
                if (seg.length > this.lineHold) {
                    const cut = seg.length - this.lineHold;
                    this.emitWrite(seg.subarray(0, cut));
                    keep = seg.subarray(cut).slice();
                } else {
                    keep = seg.slice();
                }
                pos = end;
                break;
            }
            this.emitWrite(seg);
            pos = end;
            if (complete) this.erased = false;
        }
        return keep;
    }

    armHold() {
        this.clearHold();
        if (!this.pending.length || this.done || this.suppress) return;
        this.holdTimer = setTimeout(() => {
            this.holdTimer = null;
            if (this.done || this.suppress || !this.pending.length) return;
            const p = this.pending;
            this.pending = EMPTY;
            this.emitWrite(p);
        }, this.holdMs);
    }

    clearHold() {
        if (this.holdTimer) clearTimeout(this.holdTimer);
        this.holdTimer = null;
    }

    /** 超时等场景：把尚未输出的行尾刷出（不含未完成的标记前缀） */
    flush() {
        this.clearHold();
        if (this.pending.length) {
            const p = this.pending;
            this.pending = EMPTY;
            this.emitWrite(p);
        }
    }

    dispose() {
        this.clearHold();
        this.done = true;
    }
}
