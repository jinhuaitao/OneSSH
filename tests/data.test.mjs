import test from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/worker.js';
import * as auth from '../src/auth.js';
import { makeEnv, call, cookieFrom, stored, ADMIN, SETUP_TOKEN } from './helpers.mjs';

const PW = ADMIN.password;

async function setupApp(extra) {
    const env = makeEnv(Object.assign({ __worker: worker }, extra || {}));
    const res = await call(env, '/api/setup', {
        method: 'POST',
        body: { username: ADMIN.username, password: PW, token: SETUP_TOKEN },
    });
    assert.equal(res.status, 200, '初始化应当成功: ' + res.text);
    return { env, cookie: cookieFrom(res) };
}

async function seedData(env, cookie) {
    await call(env, '/api/hosts', { method: 'POST', cookie, body: { host: '203.0.113.10', username: 'root', password: 'host-secret' } });
    await call(env, '/api/creds', { method: 'POST', cookie, body: { name: 'root', username: 'root', password: 'cred-secret' } });
    await call(env, '/api/snippets', { method: 'POST', cookie, body: { snippets: [{ name: '磁盘', command: 'df -h' }] } });
    await call(env, '/api/groups', { method: 'POST', cookie, body: { op: 'add', name: 'prod' } });
}

/* ------------------------------------------------------- 乐观并发版本 */

test('版本：GET 返回 version，POST 带过期 expectedVersion 返回 409', async () => {
    const { env, cookie } = await setupApp();

    let g = await call(env, '/api/groups', { cookie });
    assert.equal(g.json.version, 0, '未写过时版本为 0');
    const stale = await call(env, '/api/groups', { method: 'POST', cookie, body: { op: 'add', name: 'prod', expectedVersion: 99 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error, 'version_conflict');
    assert.equal(stale.json.currentVersion, 0);

    const ok = await call(env, '/api/groups', { method: 'POST', cookie, body: { op: 'add', name: 'prod', expectedVersion: 0 } });
    assert.equal(ok.status, 200, ok.text);
    g = await call(env, '/api/groups', { cookie });
    assert.equal(g.json.version, 1, '写一次版本 +1');

    const stale2 = await call(env, '/api/groups', { method: 'POST', cookie, body: { op: 'add', name: 'stage', expectedVersion: 0 } });
    assert.equal(stale2.status, 409);
    assert.equal(stale2.json.currentVersion, 1);

    // 片段同样受版本保护
    const s0 = await call(env, '/api/snippets', { cookie });
    assert.equal(s0.json.version, 0);
    const bad = await call(env, '/api/snippets', { method: 'POST', cookie, body: { snippets: [{ name: 'x', command: 'ls' }], expectedVersion: 5 } });
    assert.equal(bad.status, 409);
    const good = await call(env, '/api/snippets', { method: 'POST', cookie, body: { snippets: [{ name: 'x', command: 'ls' }], expectedVersion: 0 } });
    assert.equal(good.status, 200);
    assert.equal((await call(env, '/api/snippets', { cookie })).json.version, 1);
});

test('版本：不带 expectedVersion 的旧客户端仍可写（向后兼容）', async () => {
    const { env, cookie } = await setupApp();
    const res = await call(env, '/api/groups', { method: 'POST', cookie, body: { op: 'add', name: 'prod' } });
    assert.equal(res.status, 200);
});

/* ------------------------------------------------------- 加密导出 / 导入 */

test('导出/导入：往返恢复数据，错密码与未确认都不覆盖现有数据', async () => {
    const { env, cookie } = await setupApp();
    await seedData(env, cookie);
    const beforeHosts = (await call(env, '/api/hosts', { cookie })).json.hosts;
    assert.equal(beforeHosts.length, 1);

    const exp = await call(env, '/api/export', { method: 'POST', cookie, body: { exportPassword: 'export-pass-long' } });
    assert.equal(exp.status, 200, exp.text);
    assert.ok(exp.json.salt && exp.json.iv && exp.json.ciphertext, '导出包是 {salt, iv, ciphertext}');
    assert.equal(exp.json.masterKey, undefined, '主密钥不能明文出现在响应里');

    // 未确认拒绝
    const noConfirm = await call(env, '/api/import', { method: 'POST', cookie, body: { exportPassword: 'export-pass-long', data: exp.json } });
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.json.error, 'confirm_required');
    assert.equal((await call(env, '/api/hosts', { cookie })).json.hosts.length, 1, '拒绝导入后数据不动');

    // 错密码拒绝
    const wrong = await call(env, '/api/import', { method: 'POST', cookie, body: { exportPassword: 'wrong-password', data: exp.json, confirm: true } });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.json.error, 'bad_export');
    assert.equal((await call(env, '/api/hosts', { cookie })).json.hosts.length, 1);

    // 先删掉主机，再导入恢复
    await call(env, '/api/hosts/' + beforeHosts[0].id, { method: 'DELETE', cookie });
    assert.equal((await call(env, '/api/hosts', { cookie })).json.hosts.length, 0);
    const imp = await call(env, '/api/import', { method: 'POST', cookie, body: { exportPassword: 'export-pass-long', data: exp.json, confirm: true } });
    assert.equal(imp.status, 200, imp.text);
    assert.deepEqual(imp.json.imported, { hosts: 1, keys: 0, creds: 1, groups: 1, snippets: 1 });
    const after = (await call(env, '/api/hosts', { cookie })).json.hosts;
    assert.equal(after.length, 1);
    assert.equal(after[0].host, '203.0.113.10');
    assert.equal(after[0].hasSecret, true, '导入后凭据仍在（主密钥一起恢复了）');
    // 凭据确实能解开：用主密钥直接解密落盘密文
    const saved = stored(env, 'hosts/' + after[0].id);
    assert.equal(await auth.decryptSecret(env, saved.secretEnc, 'host:' + after[0].id), 'host-secret');
});

test('导出：密码太短被拒；启用 TOTP 后导出需验证码', async () => {
    const { env, cookie } = await setupApp();
    const short = await call(env, '/api/export', { method: 'POST', cookie, body: { exportPassword: 'short' } });
    assert.equal(short.status, 400);

    const setup = await call(env, '/api/totp/setup', { method: 'POST', cookie });
    const secret = setup.json.secret;
    await call(env, '/api/totp/enable', { method: 'POST', cookie, body: { code: await auth.totpCodeFor(secret, auth.totpCounter()) } });

    const noCode = await call(env, '/api/export', { method: 'POST', cookie, body: { exportPassword: 'export-pass-long' } });
    assert.equal(noCode.status, 401);
    assert.equal(noCode.json.error, 'totp_required');
    const withCode = await call(env, '/api/export', {
        method: 'POST',
        cookie,
        body: { exportPassword: 'export-pass-long', totpCode: await auth.totpCodeFor(secret, auth.totpCounter() + 1) },
    });
    assert.equal(withCode.status, 200, withCode.text);
});

test('录制保留期：GET /api/logs 时清掉 90 天前的录制', async () => {
    const env = makeEnv({ __worker: worker });
    const put = async (key, daysAgo) => {
        await env.BUCKET.put(key, new Uint8Array([1, 2, 3]), { customMetadata: { enc: 'v2' } });
        env.BUCKET.map.get(key).uploaded = new Date(Date.now() - daysAgo * 24 * 3600 * 1000);
    };
    await put('logs/old.log', 100);
    await put('logs/new.log', 40);
    // 先初始化拿到会话（seed 的日志与账号无关，但 /api/logs 需要登录）
    const setup = await call(env, '/api/setup', { method: 'POST', body: { username: ADMIN.username, password: PW, token: SETUP_TOKEN } });
    assert.equal(setup.status, 200, setup.text);
    const res = await call(env, '/api/logs', { cookie: cookieFrom(setup) });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.logs.map((l) => l.key), ['logs/new.log'], '列表里不应再有过期录制');
    assert.deepEqual(env.BUCKET.keys('logs/'), ['logs/new.log']);
});

/* ------------------------------------------- 列表页投影（customMetadata） */

/** 统计 R2 get 次数：投影生效时列表接口的 get 次数不该随主机数量增长。 */
function countingBucket() {
    const env = makeEnv({ __worker: worker });
    const bucket = env.BUCKET;
    const counter = { gets: 0, lists: 0 };
    const get = bucket.get.bind(bucket);
    const list = bucket.list.bind(bucket);
    bucket.get = (k) => { counter.gets++; return get(k); };
    bucket.list = (q) => { counter.lists++; return list(q); };
    return { env, counter };
}

async function seedHosts(env, cookie, n) {
    for (let i = 0; i < n; i++) {
        const r = await call(env, '/api/hosts', {
            method: 'POST',
            cookie,
            body: { name: 'h' + i, host: '203.0.113.' + (i + 1), username: 'root', password: 'pw' + i, group: i % 2 ? 'dev' : 'prod' },
        });
        assert.equal(r.status, 200, r.text);
    }
}

test('投影：新建主机时把列表页字段写进 customMetadata，且不含任何密文', async () => {
    const { env, cookie } = await setupApp();
    await seedHosts(env, cookie, 1);
    const key = [...env.BUCKET.map.keys()].find((k) => k.startsWith('hosts/'));
    const obj = env.BUCKET.map.get(key);
    const raw = obj.customMetadata && obj.customMetadata.d;
    assert.ok(raw, 'customMetadata.d 应当存在');
    assert.ok(raw.length < 2048, '摘要必须远小于 R2 的 2KB customMetadata 上限');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.v, 1, '摘要要带结构版本号');
    const digest = parsed.d;
    assert.equal(digest.host, '203.0.113.1');
    assert.equal(digest.name, 'h0');
    assert.equal(digest.hasSecret, true);
    assert.equal(digest.group, 'prod');
    // 密文绝不能进 metadata（list 结果可能被日志、面板直接看到）
    for (const k of ['secretEnc', 'keyEnc', 'passphraseEnc', 'password']) {
        assert.equal(digest[k], undefined, '摘要里不该出现 ' + k);
        assert.equal(raw.includes('pw0'), false, '摘要里不该出现明文密码');
    }
});

test('投影：主机列表的 R2 get 次数不随主机数量增长', async () => {
    const small = countingBucket();
    const setupA = await call(small.env, '/api/setup', { method: 'POST', body: { username: ADMIN.username, password: PW, token: SETUP_TOKEN } });
    const cookieA = cookieFrom(setupA);
    await seedHosts(small.env, cookieA, 5);
    small.counter.gets = 0; small.counter.lists = 0;
    const a = await call(small.env, '/api/hosts', { cookie: cookieA });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.hosts.length, 5);
    const getsFor5 = small.counter.gets;

    const big = countingBucket();
    const setupB = await call(big.env, '/api/setup', { method: 'POST', body: { username: ADMIN.username, password: PW, token: SETUP_TOKEN } });
    const cookieB = cookieFrom(setupB);
    await seedHosts(big.env, cookieB, 20);
    big.counter.gets = 0; big.counter.lists = 0;
    const b = await call(big.env, '/api/hosts', { cookie: cookieB });
    assert.equal(b.status, 200, b.text);
    assert.equal(b.json.hosts.length, 20);
    assert.equal(big.counter.gets, getsFor5, '5 台和 20 台的 get 次数必须一致（都是 0 次额外 GET）');
    assert.ok(big.counter.gets <= 1, '列表只该读一次会话，不该逐条回读主机');
});

test('投影：老对象没有摘要时自动回退读正文，内容不缺字段', async () => {
    const { env, cookie } = await setupApp();
    await seedHosts(env, cookie, 2);
    // 模拟「投影功能上线前写入的」老对象：抹掉 customMetadata
    for (const key of [...env.BUCKET.map.keys()].filter((k) => k.startsWith('hosts/'))) {
        env.BUCKET.map.get(key).customMetadata = {};
    }
    const res = await call(env, '/api/hosts', { cookie });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.hosts.length, 2);
    for (const h of res.json.hosts) {
        assert.ok(h.id && h.host && h.username, '回退路径也要给出完整投影');
        assert.equal(h.hasSecret, true);
        assert.equal(h.secretEnc, undefined, '回退路径同样不能泄露密文');
    }
});

test('投影：分组/启动聚合与逐条读取结果一致', async () => {
    const { env, cookie } = await setupApp();
    await seedHosts(env, cookie, 6); // prod / dev 交替
    // 老对象（无摘要）也要算进分组
    for (const key of [...env.BUCKET.map.keys()].filter((k) => k.startsWith('hosts/')).slice(0, 2)) {
        env.BUCKET.map.get(key).customMetadata = {};
    }
    const groups = await call(env, '/api/groups', { cookie });
    assert.equal(groups.status, 200, groups.text);
    assert.deepEqual(groups.json.groups.sort(), ['dev', 'prod']);

    const boot = await call(env, '/api/bootstrap', { cookie });
    assert.equal(boot.status, 200, boot.text);
    assert.equal(boot.json.hosts.length, 6);
    assert.deepEqual(boot.json.groups.sort(), ['dev', 'prod']);
    const list = await call(env, '/api/hosts', { cookie });
    assert.deepEqual(
        boot.json.hosts.map((h) => h.id).sort(),
        list.json.hosts.map((h) => h.id).sort(),
        'bootstrap 与 /api/hosts 的主机集合必须一致'
    );
});

test('投影：改分组/导入后摘要跟着更新（列表读到的是新值）', async () => {
    const { env, cookie } = await setupApp();
    await seedHosts(env, cookie, 3);
    const rename = await call(env, '/api/groups', { method: 'POST', cookie, body: { op: 'rename', from: 'prod', to: '生产' } });
    assert.equal(rename.status, 200, rename.text);
    const list = await call(env, '/api/hosts', { cookie });
    assert.ok(list.json.hosts.every((h) => h.group === '生产' || h.group === 'dev'), '摘要必须同步成新分组名');

    // 导入会整批重写主机，摘要也要一起写
    const exp = await call(env, '/api/export', { method: 'POST', cookie, body: { exportPassword: 'export-pass-123' } });
    assert.equal(exp.status, 200, exp.text);
    const imp = await call(env, '/api/import', { method: 'POST', cookie, body: { exportPassword: 'export-pass-123', data: exp.json, confirm: true } });
    assert.equal(imp.status, 200, imp.text);
    const after = await call(env, '/api/hosts', { cookie });
    assert.equal(after.json.hosts.length, 3);
    assert.ok(after.json.hosts.every((h) => h.id && h.host));
});

test('投影：中文/超长字段不会把 customMetadata 撑爆（按 UTF-8 字节判长度）', async () => {
    const { env, cookie } = await setupApp();
    // 全中文 + 长备注：字节数远超字符数，摘要超限时必须「不写摘要」而不是让 put 失败
    const long = '东'.repeat(400);
    const r = await call(env, '/api/hosts', {
        method: 'POST',
        cookie,
        body: { name: '东京生产环境', host: '203.0.113.77', username: 'root', password: 'pw', group: '生产', note: long },
    });
    assert.equal(r.status, 200, '写入必须成功：' + r.text);
    const key = [...env.BUCKET.map.keys()].find((k) => k.startsWith('hosts/'));
    const meta = env.BUCKET.map.get(key).customMetadata || {};
    const raw = meta.d || '';
    assert.ok(raw.length < 2048, '摘要文本必须短于 2KB');
    if (raw) assert.ok(new TextEncoder().encode(raw).length <= 1800, '摘要字节数必须在限额内');
    // 有没有摘要都必须能正确列出
    const list = await call(env, '/api/hosts', { cookie });
    assert.equal(list.status, 200, list.text);
    assert.equal(list.json.hosts.length, 1);
    assert.equal(list.json.hosts[0].name, '东京生产环境');
    assert.equal(list.json.hosts[0].group, '生产');
});
