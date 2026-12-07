// Thin helpers over the R2 bucket binding (auto-provisioned at deploy time).
const enc = new TextEncoder();
const dec = new TextDecoder();

export function bucket(env) {
    if (!env.BUCKET) {
        throw new Error('缺少 R2 绑定 BUCKET：请检查 wrangler.jsonc 中的 r2_buckets 配置并重新部署');
    }
    return env.BUCKET;
}

export async function getJSON(env, key) {
    const obj = await bucket(env).get(key);
    if (!obj) return null;
    try {
        return await obj.json();
    } catch (_) {
        return null;
    }
}

export async function putJSON(env, key, value, meta) {
    await bucket(env).put(key, JSON.stringify(value), {
        httpMetadata: { contentType: 'application/json' },
        customMetadata: meta,
    });
}

/**
 * 只在 key 不存在时写入（R2 的 If-None-Match: *，条件不满足时 put 返回 null）。
 * 返回 true 表示确实是本次写入的赢家。
 */
export async function putJSONIfAbsent(env, key, value, meta) {
    const obj = await bucket(env).put(key, JSON.stringify(value), {
        httpMetadata: { contentType: 'application/json' },
        customMetadata: meta,
        onlyIf: new Headers({ 'If-None-Match': '*' }),
    });
    return obj !== null;
}

export async function getBytes(env, key) {
    const obj = await bucket(env).get(key);
    if (!obj) return null;
    return { bytes: new Uint8Array(await obj.arrayBuffer()), meta: obj.customMetadata || {} };
}

export async function putBytes(env, key, bytes, meta) {
    await bucket(env).put(key, bytes, {
        httpMetadata: { contentType: 'application/octet-stream' },
        customMetadata: meta,
    });
}

export async function del(env, key) {
    await bucket(env).delete(key);
}

/**
 * 翻完前缀下所有分页，每拿到一页就交给 onPage。
 * 必须翻完所有分页：原来只翻 10 页，超出的部分静默丢失 ——
 * 会话数超量时「改密踢掉所有设备」会失效，主机/日志列表也会被截断。
 */
async function listPages(env, prefix, includeMeta, onPage) {
    let cursor;
    for (let i = 0; i < 200; i++) {
        const page = await bucket(env).list({
            prefix,
            cursor,
            // R2 list 单次最多 1000 条；用满上限，100 台主机从 10 页降到 1 页
            limit: 1000,
            include: includeMeta ? ['customMetadata', 'httpMetadata'] : undefined,
        });
        onPage(page);
        if (!page.truncated) return;
        cursor = page.cursor;
    }
}

export async function list(env, prefix, includeMeta) {
    const out = [];
    await listPages(env, prefix, includeMeta, (page) => {
        for (const o of page.objects) out.push(o);
    });
    return out;
}

/**
 * 带上限的 list：拿到 limit 条就停，不翻完所有页。
 * 只适用于「够数就能下结论」的场景（连接预算：limit+1 条就知道超没超；
 * 主机数量上限：MAX_HOSTS 条就知道满没满）。需要「一个都不能漏」的场景
 * （destroyAllSessions、pruneSessions、列表展示）继续用全量 list()。
 */
export async function listLimited(env, prefix, limit, includeMeta) {
    const out = [];
    let cursor;
    for (let i = 0; i < 200 && out.length < limit; i++) {
        const page = await bucket(env).list({
            prefix,
            cursor,
            limit: Math.min(1000, limit - out.length),
            include: includeMeta ? ['customMetadata', 'httpMetadata'] : undefined,
        });
        for (const o of page.objects) out.push(o);
        if (!page.truncated) return out;
        cursor = page.cursor;
    }
    return out;
}

/* ----------------------------------------------------- 并发批量读写 */

// R2 单次读的延迟在 10-50ms 量级，串行回读 100 个对象就是「首页打不开」。
// 分批并发把总耗时压到原来的约 1/24，且不改变总请求数（免费计划 50 子请求
// 的上限由对象数量决定，并发方式不影响它）。
// 50 个并发读只要 1 波就能覆盖 100 台主机（原来 24 个一波要 5 波）。
// R2 子请求总数没变，只是把串行等待压掉；上限太大容易触发 isolate 的
// 连接/内存高峰，50 是实测的甜点。
const BATCH = 50;

export async function getJSONAll(env, keys, batchSize = BATCH) {
    const out = new Array(keys.length).fill(null);
    for (let i = 0; i < keys.length; i += batchSize) {
        const chunk = keys.slice(i, i + batchSize);
        const parts = await Promise.all(chunk.map((k) => getJSON(env, k)));
        for (let j = 0; j < chunk.length; j++) out[i + j] = parts[j];
    }
    return out;
}

/**
 * 列出前缀下所有对象并并发回读内容：[ { key, rec } ]，读取失败/为空的条目跳过。
 *
 * 原来先 `list()` 翻完所有页、再回读对象：list 的 10 次往返和回读的 5 波
 * 完全串行。这里每拿到一页就把凑够一批的 key 发出去读，读和下一页 list
 * 重叠；总子请求数不变，关键路径从「list + 回读」压到接近两者取大。
 */
export async function listJSON(env, prefix, batchSize = BATCH) {
    const size = Math.max(1, batchSize);
    const allKeys = [];
    const pending = [];
    const reads = [];
    const flush = () => {
        while (pending.length >= size) {
            const chunk = pending.splice(0, size);
            reads.push(Promise.all(chunk.map((k) => getJSON(env, k))));
        }
    };
    try {
        await listPages(env, prefix, false, (page) => {
            for (const o of page.objects) {
                allKeys.push(o.key);
                pending.push(o.key);
            }
            flush();
        });
    } catch (e) {
        // 已发出的读别变成 unhandled rejection
        await Promise.all(reads).catch(() => {});
        throw e;
    }
    if (pending.length) reads.push(Promise.all(pending.map((k) => getJSON(env, k))));
    const parts = await Promise.all(reads);
    const out = [];
    let i = 0;
    for (const group of parts) {
        for (const rec of group) {
            if (rec) out.push({ key: allKeys[i], rec });
            i++;
        }
    }
    return out;
}

export async function putJSONAll(env, pairs, batchSize = BATCH) {
    for (let i = 0; i < pairs.length; i += batchSize) {
        const chunk = pairs.slice(i, i + batchSize);
        await Promise.all(chunk.map((p) => putJSON(env, p.key, p.rec, p.meta)));
    }
}

/* -------------------------------------------------- 列表页「公开摘要」 */

// 列表页只要每条记录的十几个字段，但 R2 的 list 不返回正文，只能一个对象
// 一次 GET。100 台主机 = 1 次 list + 100 次 GET，光子请求就 101 个（免费
// 计划上限是每请求 50 个），首屏要等 2 波并发读。
//
// 所以写入时顺手把「列表页要的那份投影」压成 JSON 塞进 customMetadata，
// 读列表时用 list({ include: ['customMetadata'] }) 一次拿全：101 个子请求
// 变 1 个，100 台主机的首屏从「list + 两波 GET」压到「一次 list」。
//
// 摘要和正文在同一个 put 里落盘，不会出现「正文写了摘要没写」的中间态；
// 老对象（摘要之前写入的）没有摘要就自动回退成 GET，读到的内容永远是对的，
// 只是这些对象慢一点，下次编辑保存后自动补上。
const DIGEST_FIELD = 'd';
const DIGEST_MAX = 1800; // R2 的 customMetadata 全量上限 2KB，留点余量
// 摘要的结构版本：以后投影（publicHost 之类）加字段，就把这个数字 +1，
// 老摘要会被判成过期 → 自动回退读正文，不会静默少字段。
const DIGEST_VER = 1;

/** 把一条投影包成 put 用的 customMetadata；序列化失败或超长就退化成「不写摘要」。 */
export function digestMeta(value) {
    if (value == null) return undefined;
    let s;
    try {
        s = JSON.stringify({ v: DIGEST_VER, d: value });
    } catch (_) {
        return undefined;
    }
    if (!s) return undefined;
    // R2 的 2KB 上限按 UTF-8 字节算，中文名一个字 3 字节 —— 按 length 判断
    // 会让「东京 · 生产环境」这种名字直接把 put 撑爆
    if (enc.encode(s).length > DIGEST_MAX) return undefined;
    return { [DIGEST_FIELD]: s };
}

/** 解析 customMetadata 里的摘要；格式不对或版本过旧都当「没有摘要」。 */
function readDigest(raw) {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.v !== DIGEST_VER || parsed.d == null) return null;
        return parsed.d;
    } catch (_) {
        return null;
    }
}

/**
 * 列出前缀下所有对象的摘要：[{ key, data }]。
 * data 就是写入时的那份投影；老对象没有摘要时用 project(正文) 现算，
 * 保证调用方拿到的形状始终一致。project 缺省时退化成整条记录。
 */
export async function listDigest(env, prefix, project, batchSize = BATCH) {
    const items = [];
    const need = [];
    await listPages(env, prefix, true, (page) => {
        for (const o of page.objects) {
            const data = readDigest(o.customMetadata && o.customMetadata[DIGEST_FIELD]);
            items.push({ key: o.key, data });
            if (!data) need.push(o.key);
        }
    });
    if (!need.length) return items;
    const recs = await getJSONAll(env, need, batchSize);
    const byKey = new Map();
    for (let i = 0; i < need.length; i++) byKey.set(need[i], recs[i]);
    for (const it of items) {
        if (it.data) continue;
        const rec = byKey.get(it.key);
        if (rec) it.data = project ? project(rec) : rec;
    }
    return items;
}

export async function delAll(env, keys, batchSize = BATCH) {
    for (let i = 0; i < keys.length; i += batchSize) {
        const chunk = keys.slice(i, i + batchSize);
        await Promise.all(chunk.map((k) => del(env, k)));
    }
}

export { enc, dec };
