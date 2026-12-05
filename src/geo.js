// 主机地理信息查询。
//
// 安全约束：外部请求只发往三个固定域名（Cloudflare DoH、ipwho.is、freeipapi.com），
// 用户输入只作为查询参数，且先经 normalizeHost / isPublicHost 校验，
// 因此不存在「把用户传入的 URL 直接 fetch」的 SSRF 面。
import { normalizeHost, isPublicHost, isLiteralIP } from './hostaddr.js';

const DOH_URL = 'https://cloudflare-dns.com/dns-query';
const GEO_URL = 'https://ipwho.is/';
const GEO_FALLBACK_URL = 'https://freeipapi.com/api/json/';
const CACHE_TTL = 24 * 60 * 60 * 1000;
const CACHE_MAX = 300;

const cache = new Map(); // normalized target -> { at, value }

function clip(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max);
}

/** 把服务商的具体失败原因转成稳定的错误码，便于前端给出可操作的提示。 */
function providerError(message) {
    const m = String(message || '').toLowerCase();
    if (m.includes('reserved') || m.includes('private')) return 'reserved_range';
    if (m.includes('rate') || m.includes('limit')) return 'rate_limited';
    if (m.includes('not found') || m.includes('404') || m.includes('invalid')) return 'not_found';
    return 'geo_failed';
}

/** 域名解析成公网 IP：先 A，再 AAAA。返回裸 IP（IPv6 不含方括号）。 */
async function resolveDomain(host, fetchImpl) {
    for (const type of ['A', 'AAAA']) {
        const url = DOH_URL + '?name=' + encodeURIComponent(host) + '&type=' + type;
        const res = await fetchImpl(url, {
            headers: { accept: 'application/dns-json' },
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) continue;
        const data = await res.json();
        const answers = Array.isArray(data && data.Answer) ? data.Answer : [];
        for (const a of answers) {
            const raw = clip(a && a.data, 64);
            const norm = normalizeHost(raw);
            if (norm && isPublicHost(norm)) return norm.startsWith('[') ? norm.slice(1, -1) : norm;
        }
    }
    return '';
}

/**
 * 查询目标主机的国家（ISO 3166-1 alpha-2）与城市。
 * 域名先经 DoH 解析；结果在 Worker 实例内缓存 24 小时，避免反复打第三方接口。
 */
export async function lookupHostGeo(rawHost, fetchImpl = globalThis.fetch) {
    const target = normalizeHost(rawHost);
    if (!target || !isPublicHost(target)) throw new Error('invalid_host');

    const hit = cache.get(target);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value;

    let ip = target.startsWith('[') ? target.slice(1, -1) : target;
    if (!isLiteralIP(target)) {
        ip = await resolveDomain(target, fetchImpl);
        if (!ip) throw new Error('dns_failed');
    }

    const url = GEO_URL + encodeURIComponent(ip) + '?fields=success,message,country,country_code,city,ip';
    let data = null;
    let lastError = 'geo_failed';
    try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(6000) });
        if (!res.ok) throw new Error('geo_http_' + res.status);
        const body = await res.json();
        if (!body || body.success !== true) throw new Error(providerError(body && body.message));
        data = body;
    } catch (e) {
        lastError = String((e && e.message) || 'geo_failed');
    }

    // 主服务商查不到（限流 / 暂时的数据库缺口）时退到备用服务商；
    // 保留地址两边都查不到，保留第一次的明确错误码。
    if (!data) {
        try {
            const res = await fetchImpl(GEO_FALLBACK_URL + encodeURIComponent(ip), { signal: AbortSignal.timeout(6000) });
            if (!res.ok) throw new Error('fallback_http_' + res.status);
            const body = await res.json();
            const code = String((body && body.countryCode) || '').toUpperCase();
            if (/^[A-Z]{2}$/.test(code)) {
                data = {
                    ip: body.ipAddress || ip,
                    country_code: code,
                    country: body.countryName || '',
                    city: body.cityName || '',
                };
            }
        } catch (e) {
            lastError = String((e && e.message) || lastError);
        }
    }
    if (!data) throw new Error(lastError);

    const code = String(data.country_code || '').toUpperCase();
    const value = {
        ip: clip(data.ip || ip, 64),
        country: /^[A-Z]{2}$/.test(code) ? code : '',
        countryName: clip(data.country, 60),
        city: clip(data.city, 60),
    };
    if (!value.country && !value.city) throw new Error('geo_empty');

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(target, { at: Date.now(), value });
    return value;
}
