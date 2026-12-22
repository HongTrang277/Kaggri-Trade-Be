import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {parse} from 'dotenv';

const config = parse(readFileSync('.env.pbl6-demo'));
const db = new URL(config.DATABASE_URL);
assert.equal(db.host,'127.0.0.1:55436');
assert.equal(db.pathname,'/kaggri_pbl6_demo');
assert.equal(config.PAYMENT_PROVIDER,'MOCK');
const base = 'http://127.0.0.1:3100/api/v1/';
async function request(path, token, body, key = randomUUID(), expected) {
  const response = await fetch(base+path,{
    method:body ? 'POST':'GET', redirect:'error',
    headers:{'Content-Type':'application/json','Idempotency-Key':key,...(token ? {Authorization:'Bearer '+token} : {})},
    body:body ? JSON.stringify(body) : undefined
  });
  const json = await response.json();
  if (expected) assert.equal(response.status,expected);
  else if (!response.ok) throw Error(path+' '+response.status+' '+JSON.stringify(json.error));
  return json.data;
}
async function login(email) {
  const session = await request('auth/login',null,{email,password:config.DEMO_PASSWORD});
  return session;
}
const buyer = await login('buyer1@pbl6.example');
const token = buyer.accessToken;
const sellers = await Promise.all(['vendor001@example.com','vendor002@example.com'].map(login));
await request('overview', token, undefined, undefined, 403);
const catalog = await request('products/catalog/filters');
const ids = [];
const owners = new Map();
for (const seller of sellers) {
  const rows = await request('vendor/products',seller.accessToken);
  const product = rows.items.find(p => p.publishedRevision && Number(p.inventory.onHandQuantity)>Number(p.inventory.reservedQuantity));
  assert.ok(catalog.vendors.some(v => v.id===product.vendorId));
  owners.set(product.vendorId,seller.accessToken);
  const cart = await request('cart/items',token,{productId:product.id,quantity:Number(product.publishedRevision.minimumOrderQuantity)});
  const item = cart.items.find(row => row.productId===product.id);
  ids.push(item.id);
}
const preview = await request('checkout/preview',token,{cartItemIds:ids,deliveryAddress:{
  recipientName:'An Nhiên',recipientPhone:'0900000001',province:'Đà Nẵng',ward:'Hải Châu',addressLine:'12 Nguyễn Văn Linh'
}});
const checkoutQuoteId = preview.quotes[0].id;
const options = await request('buyer/checkout/payment-options',token,{checkoutQuoteId});
assert.equal(options.mockEnabled,true);
assert.equal(options.payosEnabled,false);
assert.equal(options.vendorGroups.length,2);
const vendorSelections = options.vendorGroups.map(group => {
  const option = group.options.find(o=>o.mode==='FULL_PAYMENT' && o.eligible);
  return {vendorGroupId:group.vendorGroupId,paymentMode:option.mode,upfrontBps:option.defaultUpfrontBps,policyFingerprint:option.policyFingerprint};
});
const key = randomUUID();
const create = () => request('orders',token,{checkoutQuoteId,vendorSelections},key);
const order = await create();
assert.equal((await create()).id,order.id);
const payment = await request('payments/orders/'+order.id+'/initiate',token,{});
await request('dev/mock-payments/'+payment.attemptId+'/resolve',token,{result:'SUCCESS'});
for (const sub of order.vendorOrders) {
  const vendor = owners.get(sub.vendorId);
  const other = sellers.find(s=>s.accessToken!==vendor);
  const path = 'vendor/orders/'+sub.id+'/';
  await request(path+'prepare',other.accessToken,{},undefined,403);
  for (const action of ['prepare','ready-to-ship','ship','deliver']) {
    await request(path+action,vendor,action==='ship'?{trackingCode:'KG-'+sub.orderNumber}:{});
  }
  await request('orders/vendor-orders/'+sub.id+'/accept',token,{});
}
const result = await request('orders/'+order.id,token);
assert.equal(result.status,'COMPLETED');
assert.equal(result.paymentStatus,'SUCCEEDED');
assert.ok(result.vendorOrders.every(row=>row.trackingCode==='KG-'+row.orderNumber));
console.info(result.orderNumber, result.status, result.paymentStatus, result.vendorOrders.length, 'vendors');
