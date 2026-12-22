import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../dist/app.module.js';
import { PrismaService } from '../dist/database/prisma.service.js';
import { AssistantService } from '../dist/modules/assistant/assistant.service.js';
import { AssistantToolsService } from '../dist/modules/assistant/assistant-tools.service.js';
import { GeminiProvider } from '../dist/modules/assistant/gemini.provider.js';

const target = new URL(process.env.DATABASE_URL);
assert.equal(target.host,'127.0.0.1:55436');
assert.equal(target.pathname,'/kaggri_pbl6_demo');
const app=await NestFactory.createApplicationContext(AppModule,{logger:['warn','error']});
const db=app.get(PrismaService);
const assistant=app.get(AssistantService);
const tools=app.get(AssistantToolsService);
const provider=app.get(GeminiProvider);
const created=[];
const select={id:true,role:true,accountStatus:true};
const load=async role=>(await db.user.findMany({where:{role,accountStatus:'ACTIVE'},take:2,orderBy:{id:'asc'},select})).map(u=>({...u,sessionId:'test',email:'',fullName:'',phone:null}));
let checks=0;
const check=(label)=>{checks++;console.log('PASS '+label);};
try{
  const [buyers,vendors,admins]=await Promise.all(['BUYER','VENDOR','ADMIN'].map(load));
  assert.ok(buyers.length===2&&vendors.length===2&&admins.length>=1);
  const [b1,b2]=buyers;const [v1,v2]=vendors;const [admin]=admins;
  for(const u of [b1,b2,v1,v2,admin]){
    const conversation=await assistant.create(u);created.push([u,conversation.id]);
    assert.ok((await assistant.messages(u,conversation.id,1)).length===0);
    const other=u.id===b1.id?b2:b1;
    await assert.rejects(()=>assistant.messages(other,conversation.id,1));
    await assert.rejects(()=>assistant.delete(other,conversation.id));
    check('Conversation isolation '+u.role);
  }
  for(const u of [b1,b2]){
    const [search]=await tools.execute(u,'search_products',{search:'Gạo ST25',quantity:500,unit:'KG'},{});
    assert.ok(search.rows.every(r=>r.available>=500&&r.moq<=500&&r.estimatedGoodsVnd===r.unitPriceVnd*500));
    const [orders]=await tools.execute(u,'my_orders',{},{});
    const own=await db.parentOrder.findMany({where:{buyerId:u.id},select:{orderNumber:true}});
    assert.ok(orders.rows.every(r=>own.some(o=>o.orderNumber===r.orderNumber)));
    await assert.rejects(()=>tools.execute(u,'my_demand',{code:'KGC-RIC-001'},{}));
    const foreign=await db.checkoutQuote.findFirst({where:{buyerId:{not:u.id}},select:{id:true}});
    if(foreign)await assert.rejects(()=>tools.execute(u,'checkout_options',{quoteId:foreign.id},{}));
    check('Buyer scope and catalog '+u.id.slice(0,8));
  }
  for(const v of [v1,v2]){
    const [list]=await tools.execute(v,'inventory',{},{});
    const own=await db.product.findMany({where:{vendor:{userId:v.id}},select:{catalogItemCode:true}});
    assert.ok(list.rows.every(r=>own.some(o=>o.catalogItemCode===r.catalogItemCode)));
    await assert.rejects(()=>tools.execute(v,'my_demand',{code:'KGC-RIC-001',vendorId:'foreign'},{}));
    const [items]=await tools.execute(v,'demand_items',{},{});
    if(items.rows.length){
      const [forecast]=await tools.execute(v,'my_demand',{code:items.rows[0].code},{});
      assert.ok(forecast.rows.length<=4);
    }
    const [orders]=await tools.execute(v,'my_orders',{},{});
    const ownedOrders=await db.vendorOrder.findMany({where:{vendor:{userId:v.id}},select:{orderNumber:true}});
    assert.ok(orders.rows.every(r=>ownedOrders.some(o=>o.orderNumber===r.orderNumber)&&typeof r.customer==='string'&&typeof r.products==='string'&&!('buyerId' in r)&&!('financialStatus' in r)));
    const [debts]=await tools.execute(v,'debt_list',{},{});
    assert.ok(debts.rows.every(r=>ownedOrders.some(o=>o.orderNumber===r.orderNumber)&&typeof r.customer==='string'&&!('email' in r)));
    check('Vendor inventory and forecast scope '+v.id.slice(0,8));
  }
  const [overview]=await tools.execute(admin,'overview',{},{});
  assert.equal(overview.rows[0].orders,await db.vendorOrder.count());check('Admin overview matches DB');
  if(process.argv.includes('--live')){
    assert.ok(provider.available(),'Configure the Gemini key before running a live check');
    const prompts=[
      [b1,'Tìm gạo ST25 có sẵn và so sánh giá.','search_products'],
      [v1,'Xem tồn kho của cửa hàng tôi.','inventory'],
      [admin,'Tổng quan giao dịch và sản phẩm chờ duyệt.','overview'],
    ];
    for(const [user,question,expectedSource] of prompts){
      const conversation=await assistant.create(user);
      created.push([user,conversation.id]);
      const result=await assistant.send(user,conversation.id,question,randomUUID(),{});
      assert.ok(result.structuredContent.some(card=>card.source===expectedSource&&card.rows.length>0),
        'Live Gemini did not return authorized data from '+expectedSource);
      check('Gemini live '+user.role);
    }
  }
  // Mock only in isolated verification process, never in the running application.
  provider.available=()=>true;
  let calls=0;
  provider.generate=async()=>++calls===1?{
    functionCalls:[{name:'search_products',args:{search:'Gạo ST25',quantity:500,unit:'KG'}}],
    candidates:[{content:{role:'model',parts:[{functionCall:{name:'search_products',args:{search:'Gạo ST25',quantity:500,unit:'KG'}}}]}}]
  }:{functionCalls:[],text:'Kết quả'};
  const reply=await assistant.send(b1,created[0][1],'Tìm 500 kg gạo ST25',randomUUID(),{});
  assert.equal(calls,2);assert.ok(reply.structuredContent.length);
  assert.equal((await assistant.messages(b1,created[0][1],1)).length,2);
  check('Multi-step function calling + persisted message (mock provider)');
  let financeCalls=0;
  provider.generate=async()=>{
    financeCalls++;
    const parts=['debt_summary','debt_list'].map(name=>({functionCall:{name,args:{}}}));
    return {functionCalls:parts.map(part=>part.functionCall),candidates:[{content:{role:'model',parts}}]};
  };
  const finance=await assistant.send(v1,created[2][1],'Công nợ chưa thu và các khoản nợ đến hạn',randomUUID(),{});
  assert.equal(financeCalls,1);
  assert.deepEqual(finance.structuredContent.map(card=>card.source),['debt_summary','debt_list']);
  check('Vendor debt renders authorized data after one model round (mock provider)');
  console.log(JSON.stringify({checks,liveGemini:process.argv.includes('--live')}));
}finally{
  for(const [u,id] of created)await assistant.delete(u,id);
  await app.close();
}
