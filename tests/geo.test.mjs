import test from 'node:test';
import assert from 'node:assert/strict';

import { lookupHostGeo } from '../src/geo.js';

function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function geoData(ip, code, city) {
    return { success: true, ip, country: 'Testland', country_code: code, city };
}

test('地区识别：字面 IP 直接查询，返回国家代码与城市', async () => {
    const urls = [];
    const fetchStub = async (url) => {
        urls.push(String(url));
        return jsonResponse(geoData('8.8.8.8', 'US', 'San Jose'));
    };
    const res = await lookupHostGeo('8.8.8.8', fetchStub);
    assert.deepEqual(res, { ip: '8.8.8.8', country: 'US', countryName: 'Testland', city: 'San Jose' });
    assert.equal(urls.length, 1);
    assert.ok(urls[0].startsWith('https://ipwho.is/8.8.8.8?'));
});

test('地区识别：域名先经 Cloudflare DoH 解析成公网 IP 再查询', async () => {
    const urls = [];
    const fetchStub = async (url) => {
        const u = String(url);
        urls.push(u);
        if (u.includes('cloudflare-dns.com')) {
            return jsonResponse({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] });
        }
        return jsonResponse(geoData('1.1.1.1', 'AU', 'Sydney'));
    };
    const res = await lookupHostGeo('geo-example.test', fetchStub);
    assert.equal(res.country, 'AU');
    assert.equal(res.city, 'Sydney');
    assert.equal(urls[0].includes('name=geo-example.test'), true);
    assert.equal(urls[0].includes('type=A'), true);
    assert.ok(urls[1].startsWith('https://ipwho.is/1.1.1.1?'));
});

test('地区识别：私网地址被拒绝，且不发外部请求', async () => {
    let called = 0;
    const fetchStub = async () => {
        called++;
        return jsonResponse(geoData('', '', ''));
    };
    await assert.rejects(() => lookupHostGeo('192.168.1.1', fetchStub), /invalid_host/);
    await assert.rejects(() => lookupHostGeo('[::1]', fetchStub), /invalid_host/);
    assert.equal(called, 0);
});

test('地区识别：24 小时内重复查询命中缓存，不再打第三方接口', async () => {
    let calls = 0;
    const fetchStub = async () => {
        calls++;
        return jsonResponse(geoData('9.9.9.9', 'DE', 'Frankfurt'));
    };
    const a = await lookupHostGeo('9.9.9.9', fetchStub);
    const b = await lookupHostGeo('9.9.9.9', fetchStub);
    assert.deepEqual(a, b);
    assert.equal(calls, 1);
});
