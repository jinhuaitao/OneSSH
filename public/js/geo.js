/* Country / city coordinates used by the dashboard filters and the globe. */

// c = ISO 3166-1 alpha-2, n = 中文名, f = flag, lat/lon = 地理中心, city = 默认城市
export const COUNTRIES = [
    { c: 'CN', n: '中国', f: '🇨🇳', lat: 39.9, lon: 116.4, city: '北京' },
    { c: 'HK', n: '中国香港', f: '🇭🇰', lat: 22.32, lon: 114.17, city: '香港' },
    { c: 'MO', n: '中国澳门', f: '🇲🇴', lat: 22.2, lon: 113.54, city: '澳门' },
    { c: 'TW', n: '中国台湾', f: '🇨🇳', lat: 25.03, lon: 121.56, city: '台北' },
    { c: 'SG', n: '新加坡', f: '🇸🇬', lat: 1.35, lon: 103.82, city: '新加坡' },
    { c: 'JP', n: '日本', f: '🇯🇵', lat: 35.68, lon: 139.69, city: '东京' },
    { c: 'KR', n: '韩国', f: '🇰🇷', lat: 37.57, lon: 126.98, city: '首尔' },
    { c: 'US', n: '美国', f: '🇺🇸', lat: 38.9, lon: -77.04, city: '华盛顿' },
    { c: 'CA', n: '加拿大', f: '🇨🇦', lat: 45.42, lon: -75.7, city: '渥太华' },
    { c: 'GB', n: '英国', f: '🇬🇧', lat: 51.51, lon: -0.13, city: '伦敦' },
    { c: 'DE', n: '德国', f: '🇩🇪', lat: 52.52, lon: 13.4, city: '柏林' },
    { c: 'FR', n: '法国', f: '🇫🇷', lat: 48.86, lon: 2.35, city: '巴黎' },
    { c: 'NL', n: '荷兰', f: '🇳🇱', lat: 52.37, lon: 4.9, city: '阿姆斯特丹' },
    { c: 'IE', n: '爱尔兰', f: '🇮🇪', lat: 53.35, lon: -6.26, city: '都柏林' },
    { c: 'SE', n: '瑞典', f: '🇸🇪', lat: 59.33, lon: 18.07, city: '斯德哥尔摩' },
    { c: 'NO', n: '挪威', f: '🇳🇴', lat: 59.91, lon: 10.75, city: '奥斯陆' },
    { c: 'FI', n: '芬兰', f: '🇫🇮', lat: 60.17, lon: 24.94, city: '赫尔辛基' },
    { c: 'DK', n: '丹麦', f: '🇩🇰', lat: 55.68, lon: 12.57, city: '哥本哈根' },
    { c: 'PL', n: '波兰', f: '🇵🇱', lat: 52.23, lon: 21.01, city: '华沙' },
    { c: 'CH', n: '瑞士', f: '🇨🇭', lat: 46.95, lon: 7.45, city: '伯尔尼' },
    { c: 'AT', n: '奥地利', f: '🇦🇹', lat: 48.21, lon: 16.37, city: '维也纳' },
    { c: 'IT', n: '意大利', f: '🇮🇹', lat: 41.9, lon: 12.5, city: '罗马' },
    { c: 'ES', n: '西班牙', f: '🇪🇸', lat: 40.42, lon: -3.7, city: '马德里' },
    { c: 'PT', n: '葡萄牙', f: '🇵🇹', lat: 38.72, lon: -9.14, city: '里斯本' },
    { c: 'CZ', n: '捷克', f: '🇨🇿', lat: 50.08, lon: 14.44, city: '布拉格' },
    { c: 'HU', n: '匈牙利', f: '🇭🇺', lat: 47.5, lon: 19.04, city: '布达佩斯' },
    { c: 'RO', n: '罗马尼亚', f: '🇷🇴', lat: 44.43, lon: 26.1, city: '布加勒斯特' },
    { c: 'BG', n: '保加利亚', f: '🇧🇬', lat: 42.7, lon: 23.32, city: '索菲亚' },
    { c: 'GR', n: '希腊', f: '🇬🇷', lat: 37.98, lon: 23.73, city: '雅典' },
    { c: 'RU', n: '俄罗斯', f: '🇷🇺', lat: 55.76, lon: 37.62, city: '莫斯科' },
    { c: 'UA', n: '乌克兰', f: '🇺🇦', lat: 50.45, lon: 30.52, city: '基辅' },
    { c: 'TR', n: '土耳其', f: '🇹🇷', lat: 39.93, lon: 32.86, city: '安卡拉' },
    { c: 'AE', n: '阿联酋', f: '🇦🇪', lat: 24.47, lon: 54.37, city: '阿布扎比' },
    { c: 'SA', n: '沙特阿拉伯', f: '🇸🇦', lat: 24.71, lon: 46.68, city: '利雅得' },
    { c: 'QA', n: '卡塔尔', f: '🇶🇦', lat: 25.29, lon: 51.53, city: '多哈' },
    { c: 'KW', n: '科威特', f: '🇰🇼', lat: 29.38, lon: 47.99, city: '科威特城' },
    { c: 'OM', n: '阿曼', f: '🇴🇲', lat: 23.59, lon: 58.41, city: '马斯喀特' },
    { c: 'IN', n: '印度', f: '🇮🇳', lat: 28.61, lon: 77.21, city: '新德里' },
    { c: 'ID', n: '印度尼西亚', f: '🇮🇩', lat: -6.21, lon: 106.85, city: '雅加达' },
    { c: 'MY', n: '马来西亚', f: '🇲🇾', lat: 3.14, lon: 101.69, city: '吉隆坡' },
    { c: 'TH', n: '泰国', f: '🇹🇭', lat: 13.76, lon: 100.5, city: '曼谷' },
    { c: 'VN', n: '越南', f: '🇻🇳', lat: 21.03, lon: 105.85, city: '河内' },
    { c: 'PH', n: '菲律宾', f: '🇵🇭', lat: 14.6, lon: 120.98, city: '马尼拉' },
    { c: 'AU', n: '澳大利亚', f: '🇦🇺', lat: -33.87, lon: 151.21, city: '悉尼' },
    { c: 'NZ', n: '新西兰', f: '🇳🇿', lat: -36.85, lon: 174.76, city: '奥克兰' },
    { c: 'BR', n: '巴西', f: '🇧🇷', lat: -23.55, lon: -46.63, city: '圣保罗' },
    { c: 'AR', n: '阿根廷', f: '🇦🇷', lat: -34.6, lon: -58.38, city: '布宜诺斯艾利斯' },
    { c: 'CL', n: '智利', f: '🇨🇱', lat: -33.45, lon: -70.67, city: '圣地亚哥' },
    { c: 'CO', n: '哥伦比亚', f: '🇨🇴', lat: 4.71, lon: -74.07, city: '波哥大' },
    { c: 'MX', n: '墨西哥', f: '🇲🇽', lat: 19.43, lon: -99.13, city: '墨西哥城' },
    { c: 'PE', n: '秘鲁', f: '🇵🇪', lat: -12.05, lon: -77.04, city: '利马' },
    { c: 'ZA', n: '南非', f: '🇿🇦', lat: -26.2, lon: 28.05, city: '约翰内斯堡' },
    { c: 'EG', n: '埃及', f: '🇪🇬', lat: 30.04, lon: 31.24, city: '开罗' },
    { c: 'NG', n: '尼日利亚', f: '🇳🇬', lat: 6.52, lon: 3.38, city: '拉各斯' },
    { c: 'KE', n: '肯尼亚', f: '🇰🇪', lat: -1.29, lon: 36.82, city: '内罗毕' },
    { c: 'MA', n: '摩洛哥', f: '🇲🇦', lat: 33.57, lon: -7.59, city: '卡萨布兰卡' },
    { c: 'KZ', n: '哈萨克斯坦', f: '🇰🇿', lat: 43.24, lon: 76.89, city: '阿拉木图' },
    { c: 'PK', n: '巴基斯坦', f: '🇵🇰', lat: 24.86, lon: 67.01, city: '卡拉奇' },
    { c: 'BD', n: '孟加拉国', f: '🇧🇩', lat: 23.81, lon: 90.41, city: '达卡' },
    { c: 'LK', n: '斯里兰卡', f: '🇱🇰', lat: 6.93, lon: 79.86, city: '科伦坡' },
    { c: 'MM', n: '缅甸', f: '🇲🇲', lat: 16.87, lon: 96.2, city: '仰光' },
    { c: 'KH', n: '柬埔寨', f: '🇰🇭', lat: 11.56, lon: 104.92, city: '金边' },
    { c: 'MN', n: '蒙古', f: '🇲🇳', lat: 47.89, lon: 106.91, city: '乌兰巴托' },
    { c: 'UZ', n: '乌兹别克斯坦', f: '🇺🇿', lat: 41.3, lon: 69.24, city: '塔什干' },
    { c: 'IS', n: '冰岛', f: '🇮🇸', lat: 64.15, lon: -21.94, city: '雷克雅未克' },
    { c: 'LU', n: '卢森堡', f: '🇱🇺', lat: 49.61, lon: 6.13, city: '卢森堡' },
    { c: 'BE', n: '比利时', f: '🇧🇪', lat: 50.85, lon: 4.35, city: '布鲁塞尔' },
    { c: 'CR', n: '哥斯达黎加', f: '🇨🇷', lat: 9.93, lon: -84.09, city: '圣何塞' },
    { c: 'PA', n: '巴拿马', f: '🇵🇦', lat: 8.98, lon: -79.52, city: '巴拿马城' },
    { c: 'UY', n: '乌拉圭', f: '🇺🇾', lat: -34.9, lon: -56.16, city: '蒙得维的亚' },
];

const BY_CODE = new Map(COUNTRIES.map((c) => [c.c, c]));

export function countryOf(code) {
    return BY_CODE.get(String(code || '').toUpperCase()) || null;
}

export function countryName(code) {
    const c = countryOf(code);
    return c ? c.n : '未标注地区';
}

export function flagOf(code) {
    const c = countryOf(code);
    return c ? c.f : '🌐';
}

/* --------------------------------------------------------------- cities */

const C = (n, lat, lon, c) => ({ n, lat, lon, c });

export const CITIES = [
    C('香港', 22.32, 114.17, 'HK'), C('九龙', 22.32, 114.17, 'HK'), C('澳门', 22.2, 113.54, 'MO'),
    C('台北', 25.03, 121.56, 'TW'), C('高雄', 22.63, 120.3, 'TW'),
    C('北京', 39.9, 116.4, 'CN'), C('上海', 31.23, 121.47, 'CN'), C('广州', 23.13, 113.26, 'CN'),
    C('深圳', 22.54, 114.06, 'CN'), C('杭州', 30.27, 120.15, 'CN'), C('成都', 30.57, 104.07, 'CN'),
    C('南京', 32.06, 118.8, 'CN'), C('武汉', 30.59, 114.31, 'CN'), C('西安', 34.34, 108.94, 'CN'),
    C('重庆', 29.56, 106.55, 'CN'), C('青岛', 36.07, 120.38, 'CN'), C('厦门', 24.48, 118.09, 'CN'),
    C('新加坡', 1.35, 103.82, 'SG'),
    C('东京', 35.68, 139.69, 'JP'), C('大阪', 34.69, 135.5, 'JP'), C('名古屋', 35.18, 136.91, 'JP'),
    C('福冈', 33.59, 130.4, 'JP'), C('札幌', 43.06, 141.35, 'JP'),
    C('首尔', 37.57, 126.98, 'KR'), C('釜山', 35.18, 129.08, 'KR'),
    C('洛杉矶', 34.05, -118.24, 'US'), C('圣何塞', 37.34, -121.89, 'US'), C('旧金山', 37.77, -122.42, 'US'),
    C('西雅图', 47.61, -122.33, 'US'), C('纽约', 40.71, -74.01, 'US'), C('芝加哥', 41.88, -87.63, 'US'),
    C('达拉斯', 32.78, -96.8, 'US'), C('阿什本', 39.04, -77.49, 'US'), C('迈阿密', 25.76, -80.19, 'US'),
    C('亚特兰大', 33.75, -84.39, 'US'), C('凤凰城', 33.45, -112.07, 'US'), C('丹佛', 39.74, -104.99, 'US'),
    C('多伦多', 43.65, -79.38, 'CA'), C('温哥华', 49.28, -123.12, 'CA'), C('蒙特利尔', 45.5, -73.57, 'CA'),
    C('伦敦', 51.51, -0.13, 'GB'), C('曼彻斯特', 53.48, -2.24, 'GB'), C('爱丁堡', 55.95, -3.19, 'GB'),
    C('法兰克福', 50.11, 8.68, 'DE'), C('柏林', 52.52, 13.4, 'DE'), C('慕尼黑', 48.14, 11.58, 'DE'),
    C('巴黎', 48.86, 2.35, 'FR'), C('马赛', 43.3, 5.37, 'FR'),
    C('阿姆斯特丹', 52.37, 4.9, 'NL'), C('都柏林', 53.35, -6.26, 'IE'),
    C('斯德哥尔摩', 59.33, 18.07, 'SE'), C('奥斯陆', 59.91, 10.75, 'NO'), C('赫尔辛基', 60.17, 24.94, 'FI'),
    C('哥本哈根', 55.68, 12.57, 'DK'), C('华沙', 52.23, 21.01, 'PL'), C('苏黎世', 47.37, 8.54, 'CH'),
    C('日内瓦', 46.2, 6.14, 'CH'), C('维也纳', 48.21, 16.37, 'AT'), C('米兰', 45.46, 9.19, 'IT'),
    C('罗马', 41.9, 12.5, 'IT'), C('马德里', 40.42, -3.7, 'ES'), C('巴塞罗那', 41.39, 2.17, 'ES'),
    C('里斯本', 38.72, -9.14, 'PT'), C('布拉格', 50.08, 14.44, 'CZ'), C('布达佩斯', 47.5, 19.04, 'HU'),
    C('布加勒斯特', 44.43, 26.1, 'RO'), C('索菲亚', 42.7, 23.32, 'BG'), C('雅典', 37.98, 23.73, 'GR'),
    C('莫斯科', 55.76, 37.62, 'RU'), C('圣彼得堡', 59.93, 30.34, 'RU'), C('基辅', 50.45, 30.52, 'UA'),
    C('伊斯坦布尔', 41.01, 28.98, 'TR'), C('安卡拉', 39.93, 32.86, 'TR'),
    C('迪拜', 25.2, 55.27, 'AE'), C('阿布扎比', 24.47, 54.37, 'AE'), C('利雅得', 24.71, 46.68, 'SA'),
    C('多哈', 25.29, 51.53, 'QA'), C('马斯喀特', 23.59, 58.41, 'OM'), C('科威特城', 29.38, 47.99, 'KW'),
    C('孟买', 19.08, 72.88, 'IN'), C('班加罗尔', 12.97, 77.59, 'IN'), C('新德里', 28.61, 77.21, 'IN'),
    C('金奈', 13.08, 80.27, 'IN'), C('雅加达', -6.21, 106.85, 'ID'), C('泗水', -7.25, 112.75, 'ID'),
    C('吉隆坡', 3.14, 101.69, 'MY'), C('曼谷', 13.76, 100.5, 'TH'), C('河内', 21.03, 105.85, 'VN'),
    C('胡志明市', 10.82, 106.63, 'VN'), C('马尼拉', 14.6, 120.98, 'PH'),
    C('悉尼', -33.87, 151.21, 'AU'), C('墨尔本', -37.81, 144.96, 'AU'), C('布里斯班', -27.47, 153.03, 'AU'),
    C('珀斯', -31.95, 115.86, 'AU'), C('奥克兰', -36.85, 174.76, 'NZ'), C('惠灵顿', -41.29, 174.78, 'NZ'),
    C('圣保罗', -23.55, -46.63, 'BR'), C('里约热内卢', -22.91, -43.17, 'BR'),
    C('布宜诺斯艾利斯', -34.6, -58.38, 'AR'), C('圣地亚哥', -33.45, -70.67, 'CL'),
    C('波哥大', 4.71, -74.07, 'CO'), C('利马', -12.05, -77.04, 'PE'), C('墨西哥城', 19.43, -99.13, 'MX'),
    C('蒙得维的亚', -34.9, -56.16, 'UY'), C('圣何塞', 9.93, -84.09, 'CR'), C('巴拿马城', 8.98, -79.52, 'PA'),
    C('约翰内斯堡', -26.2, 28.05, 'ZA'), C('开普敦', -33.92, 18.42, 'ZA'), C('开罗', 30.04, 31.24, 'EG'),
    C('拉各斯', 6.52, 3.38, 'NG'), C('内罗毕', -1.29, 36.82, 'KE'), C('卡萨布兰卡', 33.57, -7.59, 'MA'),
    C('阿拉木图', 43.24, 76.89, 'KZ'), C('塔什干', 41.3, 69.24, 'UZ'), C('乌兰巴托', 47.89, 106.91, 'MN'),
    C('卡拉奇', 24.86, 67.01, 'PK'), C('达卡', 23.81, 90.41, 'BD'), C('科伦坡', 6.93, 79.86, 'LK'),
    C('金边', 11.56, 104.92, 'KH'), C('仰光', 16.87, 96.2, 'MM'), C('雷克雅未克', 64.15, -21.94, 'IS'),
    C('卢森堡', 49.61, 6.13, 'LU'), C('布鲁塞尔', 50.85, 4.35, 'BE'),
];

const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_.·]/g, '');

const CITY_INDEX = new Map();
for (const c of CITIES) {
    CITY_INDEX.set(norm(c.n), c);
}

export function findCity(name) {
    const key = norm(name);
    if (!key) return null;
    if (CITY_INDEX.has(key)) return CITY_INDEX.get(key);
    // 允许 "东京 Tokyo" 之类的输入：取第一个能命中的片段
    for (const part of String(name).split(/[\s,，/|]+/)) {
        const hit = CITY_INDEX.get(norm(part));
        if (hit) return hit;
    }
    return null;
}

/* IP 归属地接口返回英文城市名；这里映射到本项目的中文城市与经纬度。
   同名城市（如圣何塞 US/CR）用国家代码消歧。 */
const CITY_EN = {
    'hong kong': '香港', kowloon: '九龙', macau: '澳门', macao: '澳门',
    taipei: '台北', kaohsiung: '高雄',
    beijing: '北京', shanghai: '上海', guangzhou: '广州', shenzhen: '深圳',
    hangzhou: '杭州', chengdu: '成都', nanjing: '南京', wuhan: '武汉',
    xian: '西安', "xi'an": '西安', chongqing: '重庆', qingdao: '青岛', xiamen: '厦门',
    singapore: '新加坡',
    tokyo: '东京', osaka: '大阪', nagoya: '名古屋', fukuoka: '福冈', sapporo: '札幌',
    seoul: '首尔', busan: '釜山',
    'los angeles': '洛杉矶', 'san jose': '圣何塞', 'san francisco': '旧金山',
    seattle: '西雅图', 'new york': '纽约', chicago: '芝加哥', dallas: '达拉斯',
    ashburn: '阿什本', miami: '迈阿密', atlanta: '亚特兰大', phoenix: '凤凰城', denver: '丹佛',
    toronto: '多伦多', vancouver: '温哥华', montreal: '蒙特利尔',
    london: '伦敦', manchester: '曼彻斯特', edinburgh: '爱丁堡',
    frankfurt: '法兰克福', berlin: '柏林', munich: '慕尼黑',
    paris: '巴黎', marseille: '马赛', amsterdam: '阿姆斯特丹', dublin: '都柏林',
    stockholm: '斯德哥尔摩', oslo: '奥斯陆', helsinki: '赫尔辛基', copenhagen: '哥本哈根',
    warsaw: '华沙', zurich: '苏黎世', geneva: '日内瓦', vienna: '维也纳',
    milan: '米兰', rome: '罗马', madrid: '马德里', barcelona: '巴塞罗那',
    lisbon: '里斯本', prague: '布拉格', budapest: '布达佩斯', bucharest: '布加勒斯特',
    sofia: '索菲亚', athens: '雅典', moscow: '莫斯科', 'saint petersburg': '圣彼得堡',
    kyiv: '基辅', kiev: '基辅', istanbul: '伊斯坦布尔', ankara: '安卡拉',
    dubai: '迪拜', 'abu dhabi': '阿布扎比', riyadh: '利雅得', doha: '多哈',
    muscat: '马斯喀特', 'kuwait city': '科威特城',
    mumbai: '孟买', bangalore: '班加罗尔', bengaluru: '班加罗尔', 'new delhi': '新德里',
    chennai: '金奈', jakarta: '雅加达', surabaya: '泗水', 'kuala lumpur': '吉隆坡',
    bangkok: '曼谷', hanoi: '河内', 'ho chi minh city': '胡志明市', manila: '马尼拉',
    sydney: '悉尼', melbourne: '墨尔本', brisbane: '布里斯班', perth: '珀斯',
    auckland: '奥克兰', wellington: '惠灵顿',
    'sao paulo': '圣保罗', 'são paulo': '圣保罗', 'rio de janeiro': '里约热内卢',
    'buenos aires': '布宜诺斯艾利斯', santiago: '圣地亚哥', bogota: '波哥大', bogotá: '波哥大',
    lima: '利马', 'mexico city': '墨西哥城', montevideo: '蒙得维的亚',
    'panama city': '巴拿马城', johannesburg: '约翰内斯堡', 'cape town': '开普敦',
    cairo: '开罗', lagos: '拉各斯', nairobi: '内罗毕', casablanca: '卡萨布兰卡',
    almaty: '阿拉木图', tashkent: '塔什干', ulaanbaatar: '乌兰巴托',
    karachi: '卡拉奇', dhaka: '达卡', colombo: '科伦坡', 'phnom penh': '金边',
    yangon: '仰光', reykjavik: '雷克雅未克', luxembourg: '卢森堡', brussels: '布鲁塞尔',
};

export function findCityEn(name, cc) {
    const key = String(name || '').toLowerCase().replace(/[\s\-_.·]+/g, ' ').trim();
    const zh = CITY_EN[key];
    if (!zh) return null;
    const code = String(cc || '').toUpperCase();
    if (code) {
        const match = CITIES.find((c) => c.n === zh && c.c === code);
        if (match) return match;
    }
    return findCity(zh);
}

/**
 * Resolve a host record to a globe position.
 * City wins over country (it is more precise), country is the fallback.
 */
export function locate(host) {
    const cityName = String((host && host.city) || '').trim();
    const cc = String((host && host.country) || '').toUpperCase();
    const hit = cityName ? findCity(cityName) : null;
    if (hit) return { lat: hit.lat, lon: hit.lon, city: hit.n, cc: cc || hit.c };
    const co = countryOf(cc);
    if (co) return { lat: co.lat, lon: co.lon, city: cityName || co.city, cc: co.c };
    if (cityName) return null;
    return null;
}

export function regionLabel(host) {
    const cc = String((host && host.country) || '').toUpperCase();
    const city = String((host && host.city) || '').trim();
    const co = countryOf(cc);
    if (co && city) return co.n + ' · ' + city;
    if (co) return co.n;
    if (city) return city;
    return '未标注地区';
}
