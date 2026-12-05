// 主机地理信息查询。
//
// 安全约束：外部请求只发往两个固定域名（Cloudflare DoH 与 ipwho.is），
// 用户输入只作为查询参数，且先经 normalizeHost / isPublicHost 校验，
// 因此不存在「把用户传入的 URL 直接 fetch」的 SSRF 面。
import { normalizeHost, isPublicHost, isLiteralIP } from './hostaddr.js';

const DOH_URL = 'https://cloudflare-dns.com/dns-query';
const GEO_URL = 'https://ipwho.is/';
const CACHE_TTL = 24 * 60 * 60 * 1000;
const CACHE_MAX = 300;

const cache = new Map(); // normalized target -> { at, value }

function clip(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max);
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
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error('geo_http_' + res.status);
    const data = await res.json();
    if (!data || data.success !== true) throw new Error('geo_failed');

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
