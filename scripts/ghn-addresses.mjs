// Refreshes the province and ward list used at checkout from GHN's public address data.
// Usage: node --env-file=.env.pbl6-cloud scripts/ghn-addresses.mjs
import { writeFileSync } from 'node:fs';

const headers = { Token: process.env.GHN_LIVE_TOKEN ?? '', ShopId: process.env.GHN_LIVE_SHOP_ID ?? '' };
if (!headers.Token || !headers.ShopId) throw new Error('GHN_LIVE_TOKEN and GHN_LIVE_SHOP_ID are required');

async function read(path) {
  const response = await fetch(`https://online-gateway.ghn.vn/shiip/public-api/v3/master-data/${path}`, { headers, signal: AbortSignal.timeout(15_000) });
  const { data } = await response.json();
  if (!response.ok || !Array.isArray(data) || !data.length) throw new Error(`GHN returned no data for ${path} (HTTP ${response.status})`);
  return data.filter((item) => item.status === 1);
}

const compare = new Intl.Collator('vi', { numeric: true }).compare;
// The rest of the system, including the demand forecast, knows this province by its longer name.
const provinceName = (name) => (name === 'Hồ Chí Minh' ? 'TP. Hồ Chí Minh' : name);
const provinces = await read('province/all?offset=0&limit=200');
const entries = await Promise.all(provinces.map(async ({ _id, name }) => {
  const wards = await read(`ward/all-by-province-id?province_id=${_id}`);
  return [provinceName(name), Object.fromEntries(wards.sort((a, b) => compare(a.name, b.name)).map((ward) => [ward.name.trim(), ward._id]))];
}));
entries.sort(([a], [b]) => compare(a, b));

writeFileSync('src/modules/cart/data/ghn-wards.json', `{\n${entries.map(([name, wards]) => `${JSON.stringify(name)}: ${JSON.stringify(wards)}`).join(',\n')}\n}\n`);
console.log(`${entries.length} provinces, ${entries.reduce((total, [, wards]) => total + Object.keys(wards).length, 0)} wards`);
