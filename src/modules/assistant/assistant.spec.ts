import { describe, expect, it, vi } from 'vitest';
import { AssistantToolsService } from './assistant-tools.service.js';
import { retrieveKnowledge } from './knowledge.js';
import { redact, ASSISTANT_LIMITS } from './assistant.types.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';

const actor=(role:AuthenticatedUser['role'],id='user-a'):AuthenticatedUser=>({id,role,sessionId:'session',email:'hidden@example.com',fullName:'Test',phone:null,accountStatus:'ACTIVE'});
function harness(){
  const catalog=vi.fn().mockResolvedValue({items:[
    {id:'product-a',name:'Gạo ST25',vendor:{displayName:'A'},vendorId:'v1',slug:'a',catalogItemCode:'C',saleUnit:'KG',unitPriceVnd:10000,minimumOrderQuantity:50,inventory:{availableQuantity:1000},images:[]},
    {id:'product-b',name:'Gạo ST25',vendor:{displayName:'B'},vendorId:'v2',slug:'b',catalogItemCode:'C',saleUnit:'KG',unitPriceVnd:9000,minimumOrderQuantity:600,inventory:{availableQuantity:1000},images:[]},
  ]});
  const parentOrder= {findMany:vi.fn().mockResolvedValue([])};
  const checkout=vi.fn().mockResolvedValue({expiresAt:'2026-12-21T12:00:00Z',vendorGroups:[{vendorName:'Vendor',availableCreditVnd:0,options:[{mode:'FULL_CREDIT',supported:true,eligible:false,blockedReasons:['CREDIT_NOT_APPROVED'],defaultUpfrontBps:0,payNowVnd:30000,remainingGoodsVnd:100000, effectiveTermDays:0}]}]});
  const service=new AssistantToolsService({parentOrder} as never,{catalog} as never,{} as never,{getPaymentOptions:checkout} as never,{getPublicProductPaymentPolicy:vi.fn().mockResolvedValue({supportedModes:["FULL_PAYMENT"]})} as never,{} as never,{} as never,{} as never);
  return {service,catalog,parentOrder,checkout};
}
describe('Assistant read-only tools',()=>{
  it('filters by MOQ, stock and unit and calculates purchase estimate',async()=>{
    const {service}=harness();
    const cards=await service.execute(actor('BUYER'),'search_products',{search:'Gạo ST25',quantity:500,unit:'KG'},{});
    expect(cards[0]?.rows).toHaveLength(1);
    expect(cards[0]?.rows[0]?.estimatedGoodsVnd).toBe(5_000_000);
  });
  it('rejects model-supplied owner fields and private role tools',async()=>{
    const {service,parentOrder}=harness();
    await expect(service.execute(actor('BUYER'),'my_orders',{buyerId:'other'},{})).rejects.toThrow();
    await expect(service.execute(actor('BUYER'),'my_demand',{code:'C'},{})).rejects.toThrow();
    await expect(service.execute(actor('VENDOR'),'checkout_options',{},{})).rejects.toThrow();
    expect(parentOrder.findMany).not.toHaveBeenCalled();
  });
  it('scopes order data to authenticated buyer',async()=>{
    const {service,parentOrder}=harness();
    await service.execute(actor('BUYER','buyer-b'),'my_orders',{orderNumber:'ABC'},{});
    expect(parentOrder.findMany.mock.calls[0]?.[0].where.buyerId).toBe('buyer-b');
  });
  it('uses actual checkout service rather than public policy',async()=>{
    const {service,checkout}=harness();
    const cards=await service.execute(actor('BUYER'),'checkout_options',{},{checkoutQuoteId:'quote'});
    expect(checkout).toHaveBeenCalledWith('user-a','quote');
    expect(cards[0]?.rows[0]?.eligible).toBe(false);
    expect(cards[0]?.rows[0]?.blockedReasons).toContain('chưa duyệt');
  });
  it('limits knowledge to authorized documents and top three',()=>{
    const docs=retrieveKnowledge('quản trị công nợ Admin duyệt sản phẩm', 'BUYER');
    expect(docs.length).toBeLessThanOrEqual(3);
    expect(docs.every(d=>d.id!=='ADMIN'&&d.id!=='INVENTORY')).toBe(true);
  });
  it('redacts sensitive values before external calls',()=>{
    expect(redact('test@example.com 0901234567')).toBe('[email] [số riêng tư]');
    expect(ASSISTANT_LIMITS.rpm).toBe(15);
  });
});
