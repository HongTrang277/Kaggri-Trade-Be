import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const { chromium } = await import('../../.local-run/browser-tools/node_modules/playwright/index.mjs');
const base = 'http://127.0.0.1:3100/api/v1';
const frontend = 'http://127.0.0.1:4300';
const out = '../.local-run/ai03';
await mkdir(out,{recursive:true});
const guest = await fetch(base+'/assistant/capabilities');
assert.equal(guest.status,401);
const fixtures = [
  ['buyer','buyer1@pbl6.example','/buyer/catalog'],
  ['vendor','vendor001@example.com','/vendor/dashboard'],
  ['admin','admin@pbl6.example','/admin/dashboard'],
];
const browser = await chromium.launch({channel:'chrome',headless:true});
try {
  for (const [role,email,route] of fixtures) {
    const login = await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:role==='admin'?process.env.ADMIN_PASSWORD:process.env.DEMO_PASSWORD})});
    assert.ok(login.ok,'Login failed for '+role+' (HTTP '+login.status+')');
    const {data:session}=await login.json();
    const response=await fetch(base+'/assistant/capabilities',{headers:{Authorization:'Bearer '+session.accessToken}});
    assert.ok(response.ok);
    const {data:cap}=await response.json();
    assert.equal(cap.role,role.toUpperCase());
    assert.equal(cap.model,'gemini-3.1-flash-lite');
    const context=await browser.newContext({viewport:{width:1440,height:900}});
    await context.addInitScript(auth=>{
      sessionStorage.setItem('kaggri_access_token',auth.accessToken);
      sessionStorage.setItem('kaggri_refresh_token',auth.refreshToken);
      sessionStorage.setItem('kaggri_auth_user',JSON.stringify(auth.user));
    },session);
    const page=await context.newPage();
    await page.goto(frontend+route);
    await page.getByRole('button',{name:'Mở Kaggri Assistant'}).click();
    if(!cap.available)await page.getByRole('alert').filter({hasText:'chưa được cấu hình Gemini'}).waitFor();
    await page.screenshot({path:out+'/'+role+'.png'});
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('region',{name:'Kaggri Assistant'}).waitFor();
    const box=await page.getByRole('region',{name:'Kaggri Assistant'}).boundingBox();
    assert.ok(box&&box.x===0&&box.width<=390);
    if(role==='buyer')await page.screenshot({path:out+'/buyer-mobile.png'});
    await page.getByRole('button',{name:'Đóng',exact:true}).click();
    await page.getByRole('button',{name:'Mở Kaggri Assistant'}).waitFor();
    await context.close();
    console.log('PASS '+role+' desktop, mobile, role capabilities; Gemini configured='+cap.available);
  }
}finally{await browser.close();}
