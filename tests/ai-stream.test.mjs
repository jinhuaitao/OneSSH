/**
 * AI 命令隐藏标记过滤器用例：用真实 bash/zsh 在窄终端下的回显字节做回归，
 * 确保 `printf "\033]9999;AI..."` 回显不会留在终端上，同时 sudo 提示等不完整行能正常显示。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { AiMarkerFilter, filteredText, splitPartialMarker } from '../public/js/ai-stream.js';

const TOKEN = 'w9_mxpwqpk9';

function makeFilter(opts) {
    const o = opts || {};
    const state = { writes: '', erased: 0, marker: null, after: '' };
    const filter = new AiMarkerFilter(o.token || TOKEN, {
        holdMs: o.holdMs == null ? 30 : o.holdMs,
        lineHold: o.lineHold,
        onWrite: (b) => {
            state.writes += Buffer.from(b).toString('latin1');
        },
        onErase: () => {
            state.erased++;
        },
        onMarker: (code) => {
            state.marker = code;
        },
        onAfter: (b) => {
            state.after += Buffer.from(b).toString('latin1');
        },
    });
    return { filter, state };
}

function feed(filter, chunks) {
    for (const c of chunks) filter.push(Buffer.from(c, 'latin1'));
}

/* ------------------------------------------------------- 真实回显字节回归 */

const BASH80 =
    'echo hi\r\nhi\r\nroot@hostname:~# printf "\\033]9999;AI' +
    TOKEN +
    ';%s\\007" "$?"\r\n\x1b]9999;AI' +
    TOKEN +
    ';0\x07root@hostname:~# ';

// 40 列：readline 在 token 中间插入空格 + \r
const BASH40 =
    'echo hi\r\nhi\r\nroot@hostname:~# printf "\\033]9999;AIw9_ \rmxpwqpk9;%s\\007" "$?"\r\n\x1b]9999;AI' +
    TOKEN +
    ';0\x07root@hostname:~# ';

// 30 列：readline 在命令中间插入 \r 与空格
const BASH30 =
    'echo hi\r\nhi\r\nroot@hostname:~# printf "\\033] \r9999;AIw9_mxpwqpk9;%s\\007" "$? \r"\r\n\x1b]9999;AI' +
    TOKEN +
    ';0\x07root@hostname:~# ';

// 20 列：连 printf 本身都被拆成 "pri \rntf"
const BASH20 =
    'ech \ro hi\r\nhi\r\nroot@hostname:~# pri \rntf "\\033]9999;AIw9_ \rmxpwqpk9;%s\\007" "$? \r"\r\n\x1b]9999;AI' +
    TOKEN +
    ';0\x07root@hostname:~# ';

// zsh 带 bracketed-paste 与行刷新序列，30 列还会在 token 中间插入 \r\x1b[K
const ZSH80 =
    'e\x08echo hi\x1b[?2004l\r\r\nhi\r\n\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m   \r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[Jroot@hostname:~# \x1b[K\x1b[?2004hp\x08printf "\\033]9999;AI' +
    TOKEN +
    ';%s\\007" "$?"\x1b[?2004l\r\r\n\x1b]9999;AI' +
    TOKEN +
    ';0\x07\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m   \r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[Jroot@hostname:~# \x1b[K\x1b[?2004h';

const ZSH30 =
    'e\x08echo hi\x1b[?2004l\r\r\nhi\r\n\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m   \r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[Jroot@hostname:~# \x1b[K\x1b[?2004hp\x08printf "\\033] \r\x1b[K9\r9999;AI' +
    TOKEN +
    ';%s\\007" "$? \r\x1b[K"\x1b[?2004l\r\r\n\x1b]9999;AI' +
    TOKEN +
    ';0\x07\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m   \r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[Jroot@hostname:~# \x1b[K\x1b[?2004h';

for (const [name, raw] of [
    ['bash 80 列', BASH80],
    ['bash 40 列（token 被 \\r 拆开）', BASH40],
    ['bash 30 列（命令被 \\r 拆开）', BASH30],
    ['bash 20 列（printf 被拆成 pri \\rntf）', BASH20],
    ['zsh 80 列（bracketed paste）', ZSH80],
    ['zsh 30 列（折行 + 清行序列）', ZSH30],
]) {
    test('真实回显回归：' + name + ' 下不显示 printf 标记命令，退出码正确', () => {
        const { filter, state } = makeFilter();
        feed(filter, [raw]);
        assert.equal(state.marker, 0, '应当解析到退出码 0');
        assert.equal(state.writes.includes(TOKEN), false, '终端输出里不应包含标记 token');
        assert.equal(state.writes.includes('printf'), false, '终端输出里不应包含回显的 printf 命令');
        assert.equal(state.writes.includes('%s'), false, '终端输出里不应包含 printf 格式串');
        assert.ok(state.writes.includes('hi'), '命令输出 hi 应当正常显示');
        assert.ok(state.erased <= 1, '最多清一次行');
        assert.ok(state.after.includes('root@hostname:~#'), '标记之后的 shell 提示符应交给 onAfter');
        assert.equal(state.after.includes(TOKEN), false);
    });
}

/* ----------------------------------------------------------- 分片与边界 */

test('标记被任意分片截断（逐字节喂入）也能识别并清理回显行', () => {
    const { filter, state } = makeFilter();
    const bytes = Buffer.from(BASH40, 'latin1');
    for (let i = 0; i < bytes.length; i++) filter.push(bytes.subarray(i, i + 1));
    assert.equal(state.marker, 0);
    assert.equal(state.writes.includes(TOKEN), false);
    assert.equal(state.writes.includes('printf'), false);
    assert.ok(state.writes.includes('hi'));
    assert.ok(state.after.includes('root@hostname:~#'));
});

test('标记之前的命令输出与退出码：失败退出码原样返回，输出完整保留', () => {
    const raw = 'line1\r\nline2\r\nroot@h:~# printf "\\033]9999;AI' + TOKEN + ';%s\\007" "$?"\r\n\x1b]9999;AI' + TOKEN + ';100\x07root@h:~# ';
    const { filter, state } = makeFilter();
    feed(filter, [raw]);
    assert.equal(state.marker, 100);
    assert.equal(state.writes, 'line1\r\nline2\r\n');
});

test('不完整的 sudo 密码提示：超时后刷出，不会被藏住', async () => {
    const { filter, state } = makeFilter({ holdMs: 15 });
    filter.push(Buffer.from('[sudo] password for user: ', 'latin1'));
    assert.equal(state.writes, '', '刚到达时先短暂保留，用于判断是否回显行');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(state.writes, '[sudo] password for user: ', '等待输入时应自动刷出提示');
    assert.equal(state.marker, null);

    // 用户输入密码后命令继续，最终出现标记
    filter.push(Buffer.from('\r\ninstalled\r\nroot@h:~# printf "\\033]9999;AI' + TOKEN + ';%s\\007" "$?"\r\n\x1b]9999;AI' + TOKEN + ';0\x07root@h:~# ', 'latin1'));
    assert.equal(state.marker, 0);
    assert.equal(state.writes.includes(TOKEN), false);
    assert.ok(state.writes.includes('installed'));
});

test('长输出流式显示：完整行立即写出，不完整行只保留末尾用于判断', () => {
    const { filter, state } = makeFilter({ lineHold: 32 });
    const long = 'x'.repeat(200);
    filter.push(Buffer.from('start ' + long, 'latin1'));
    assert.ok(state.writes.length > 0, '长行超出保留阈值后应尽快刷出');
    assert.ok(state.writes.length <= 200);
    assert.ok(!state.writes.includes('printf'));
    filter.push(Buffer.from('\r\nroot@h:~# printf "\\033]9999;AI' + TOKEN + ';%s\\007" "$?"\r\n\x1b]9999;AI' + TOKEN + ';0\x07', 'latin1'));
    assert.equal(state.marker, 0);
    assert.equal(state.writes.includes(TOKEN), false);
    assert.ok(state.writes.includes('start ' + long + '\r\n'));
});

test('echo 行与标记分两块到达时也能清除', () => {
    const { filter, state } = makeFilter();
    filter.push(Buffer.from('hi\r\nroot@h:~# printf "\\033]9999;AI' + TOKEN + ';%s\\007" "$?"\r\n', 'latin1'));
    assert.equal(state.marker, null);
    assert.equal(state.writes, 'hi\r\n');
    assert.equal(state.writes.includes('printf'), false);
    filter.push(Buffer.from('\x1b]9999;AI' + TOKEN + ';0\x07root@h:~# ', 'latin1'));
    assert.equal(state.marker, 0);
    assert.equal(state.after, 'root@h:~# ');
});

test('纯文本输出中不含 token 时不会误判，输出原样保留', () => {
    const { filter, state } = makeFilter();
    filter.push(Buffer.from('normal output\r\nsecond line\r\n', 'latin1'));
    assert.equal(state.writes, 'normal output\r\nsecond line\r\n');
    assert.equal(state.erased, 0);
});

test('filteredText 去掉 ANSI 与空白；splitPartialMarker 只扣留标记前缀', () => {
    const txt = filteredText(Buffer.from('root@h:~# pri \rntf "\\033]9 \x1b[K9;AIw9_ \rmx\x07', 'latin1'));
    assert.equal(txt.includes('printf'), true);
    assert.equal(txt.includes('AIw9_mx'), true);

    const marker = Buffer.from('\x1b]9999;AI' + TOKEN + ';0\x07', 'latin1');
    for (let cut = 1; cut < marker.length; cut++) {
        const head = Buffer.from('output\n', 'latin1');
        const buf = Buffer.concat([head, marker.subarray(0, cut)]);
        const split = splitPartialMarker(buf);
        assert.deepEqual(Buffer.from(split.usable).toString('latin1'), 'output\n', 'cut=' + cut);
        assert.deepEqual(Buffer.from(split.partial).toString('latin1'), marker.subarray(0, cut).toString('latin1'));
    }
    const normal = Buffer.from('hello\x1b[0m', 'latin1');
    const split = splitPartialMarker(normal);
    assert.equal(split.partial.length, 0);
    assert.equal(Buffer.from(split.usable).toString('latin1'), 'hello\x1b[0m');
});
