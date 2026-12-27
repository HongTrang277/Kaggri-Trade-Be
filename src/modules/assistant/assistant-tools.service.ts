import { Injectable, ForbiddenException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { unitPriceFor } from '../products/price-tiers.js';
import { ProductsService } from '../products/products.service.js';
import { CreditService } from '../debt-core/credit.service.js';
import { DebtCheckoutService } from '../debt-core/debt-checkout.service.js';
import { SalesPaymentPolicyService } from '../debt-core/sales-payment-policy.service.js';
import { DebtCollectionService } from '../debt/services/debt-collection.service.js';
import { DebtExtensionReportService } from '../debt/services/debt-extension-report.service.js';
import { DemandForecastService } from '../demand-forecast/demand-forecast.service.js';
import { OverviewController } from '../orders/controllers/overview.controller.js';
import { computeDueStatus } from '../debt/debt.helpers.js';
import { ParentOrderStatus, VendorOrderStatus } from '../../generated/prisma/enums.js';
import { ALL_ROLES, type AssistantTool, type AssistantCard, type AssistantContext } from './assistant.types.js';
import { knowledgeTool, retrieveKnowledge } from './knowledge.js';

const str = (description: string) => ({type:'STRING' as const,description});
const num = (description: string) => ({type:'NUMBER' as const,description});
const buyer = ['BUYER'] as const;
const vendor = ['VENDOR'] as const;
const admin = ['ADMIN'] as const;
const forecastArgs = { code:str('Mã catalogItemCode chính xác'), region:str('ALL, NORTH, CENTRAL hoặc SOUTH'), sourceMode:str('PBL6_EXPERIMENT hoặc DEMO_ONLY') };
const tools: AssistantTool[] = [
  {name:'search_products',roles:ALL_ROLES,description:'Tìm và so sánh sản phẩm công khai, đơn giá, MOQ, tồn, ước tính tiền hàng. Dùng đúng tên ngắn mặt hàng. Không bao gồm phí vận chuyển.',args:{search:str('Tên mặt hàng, ví dụ Gạo ST25'),quantity:num('Số lượng mong muốn'),unit:str('Đơn vị bán KG, BAG, BOX, BUNCH hoặc PIECE')},required:['search']},
  {name:'payment_policy',roles:ALL_ROLES,description:'Xem chính sách công khai theo product slug, Buyer kiểm tra hạn mức của chính mình. Chưa xác nhận đủ điều kiện checkout.',args:{slug:str('Slug sản phẩm')}},
  {name:'checkout_options',roles:[...buyer],description:'Điều kiện chính xác của báo giá checkout đang xem, dùng khi hỏi lý do phương thức bị khóa.',args:{quoteId:str('ID báo giá nếu người dùng cung cấp')}},
  {name:'my_credit',roles:[...buyer],description:'Hạn mức của Buyer hiện tại theo Vendor.',args:{vendorId:str('ID Vendor nếu xác định được')}},
  {name:'my_orders',roles:['BUYER','VENDOR','ADMIN'],description:'Danh sách đơn hàng theo quyền, có thể tra mã đơn hoặc trạng thái.',args:{orderNumber:str('Mã đơn chính xác hoặc một phần'),status:str('Trạng thái đơn nếu có')}},
  {name:'debt_summary',roles:ALL_ROLES,description:'Tổng hợp công nợ theo vai trò.',args:{}},
  {name:'debt_list',roles:ALL_ROLES,description:'Khoản nợ còn lại, ngày đến hạn, quá hạn, phạm vi theo vai trò.',args:{}},
  {name:'overview',roles:[...vendor,...admin],description:'Tổng quan giao dịch, đơn cần xử lý, tồn thấp, tiền đã phân bổ và công nợ.',args:{}},
  {name:'inventory',roles:[...vendor],description:'Tồn kho sản phẩm thuộc cửa hàng, bao gồm tồn khả dụng và MOQ.',args:{}},
  {name:'demand_items',roles:ALL_ROLES,description:'Tìm mã mặt hàng và vùng hỗ trợ dự báo. Vendor mặc định xem mặt hàng riêng.',args:{scope:str('MARKET hoặc VENDOR'),search:str('Tên mặt hàng hoặc mã, tùy chọn')}},
  {name:'vendor_customer_credit',roles:[...vendor],description:'Tổng hợp hạn mức khách hàng thuộc cửa hàng, không truy xuất thông tin định danh.',args:{}},
  {name:'sales_ranking',roles:[...vendor,...admin],description:'Xếp hạng mặt hàng theo tiền hàng của đơn đã nghiệm thu trong số ngày gần đây.',args:{days:num('Số ngày, mặc định 30')}},
  {name:'market_demand',roles:ALL_ROLES,description:'Dự báo thị trường theo mã mặt hàng, vùng và nguồn. Nếu chưa biết mã, gọi search_products trước.',args:forecastArgs,required:['code']},
  {name:'my_demand',roles:[...vendor],description:'Dự báo nhu cầu riêng cửa hàng; nếu chưa biết mã gọi search_products hoặc inventory.',args:forecastArgs,required:['code']},
  {name:'compare_demand',roles:[...vendor],description:'So sánh dự báo riêng và thị trường cùng mã mặt hàng/vùng.',args:forecastArgs,required:['code']},
  {name:'forecast_metrics',roles:[...admin],description:'Chỉ số phiên AI-01 đang công bố.',args:{}},
  {name:'assistant_usage',roles:[...admin],description:'Số lần gọi Gemini và token 24 giờ qua.',args:{}},
  knowledgeTool,
];
function row(value: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([,v])=>v===null||['number','string','boolean','bigint'].includes(typeof v)||v instanceof Date).map(([k,v])=>[k,typeof v==='bigint'?v.toString():v]));
}
function jsonSafe<T>(x:T):T { return JSON.parse(JSON.stringify(x,(_,v:unknown)=>typeof v==='bigint'?String(v):v)) as T; }
const paymentLabels: Record<string,string> = {FULL_PAYMENT:'Thanh toán toàn bộ',DEPOSIT_ON_RECEIPT:'Đặt cọc, trả khi nhận',PARTIAL_CREDIT:'Mua chịu một phần',FULL_CREDIT:'Mua chịu toàn bộ'};
const blockedLabels: Record<string,string> = {
  CREDIT_NOT_APPROVED:'Nhà cung cấp chưa duyệt hạn mức mua chịu.',
  POLICY_NOT_ACCEPTED:'Bạn cần chấp nhận điều khoản mua chịu.',
  CREDIT_SUSPENDED:'Hạn mức đang bị tạm khóa.',
  CREDIT_ACCOUNT_SUSPENDED:'Hạn mức đang bị tạm khóa.',
  CREDIT_ACCOUNT_EXPIRED:'Hạn mức đã hết hiệu lực.',
  POLICY_NOT_EFFECTIVE:'Hạn mức chưa đến ngày áp dụng.',
  OVERDUE_DEBT:'Bạn có công nợ quá hạn cần thanh toán.',
  CREDIT_LIMIT_EXCEEDED:'Số tiền trả sau vượt hạn mức còn lại.',
  PLATFORM_BUDGET_EXCEEDED:'Phương thức mua chịu đã đạt giới hạn.',
  MODE_NOT_ALLOWED:'Điều khoản mua chịu chưa cho phép phương thức này.',
  MODE_NOT_SUPPORTED:'Nhà cung cấp chưa hỗ trợ phương thức này.',
  DEPOSIT_ON_RECEIPT_NOT_ALLOWED:'Điều khoản mua chịu chưa cho phép đặt cọc.',
};

@Injectable()
export class AssistantToolsService {
  constructor(private readonly db:PrismaService,private readonly products:ProductsService,
    private readonly credit:CreditService,private readonly checkout:DebtCheckoutService,
    private readonly policies:SalesPaymentPolicyService,private readonly collection:DebtCollectionService,
    private readonly reports:DebtExtensionReportService,private readonly demand:DemandForecastService) {}
  definitions(role: AuthenticatedUser['role']) {return tools.filter(t=>t.roles.includes(role));}
  async execute(user:AuthenticatedUser,name:string,input:unknown,context:AssistantContext):Promise<AssistantCard[]> {
    const tool=tools.find(t=>t.name===name);
    if(!tool||!tool.roles.includes(user.role)) throw new ForbiddenException('Không có quyền sử dụng công cụ');
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Tham số không hợp lệ');
    const args=input as Record<string,unknown>;
    for(const [key,value] of Object.entries(args)){
      const def=tool.args[key];
      if(!Object.hasOwn(tool.args,key)||!def||(def.type==='STRING'&&(typeof value!=='string'||!value.trim()||value.length>200))||(def.type==='NUMBER'&&(typeof value!=='number'||!Number.isFinite(value)))) throw new BadRequestException('Tham số không hợp lệ');
    }
    if(tool.required?.some(k=>!args[k])) throw new BadRequestException('Thiếu tham số');
    const s=(k:string)=>typeof args[k]==='string'?args[k]:undefined;
    const n=(k:string)=>typeof args[k]==='number'?args[k]:undefined;
    const card=(title:string,rows:Record<string,unknown>[],route?:string,note?:string,type:AssistantCard['type']='TABLE'):AssistantCard=>jsonSafe({title,rows,route,note,type,source:name,retrievedAt:new Date().toISOString()});
    const route=user.role==='BUYER'?'/buyer':user.role==='VENDOR'?'/vendor':'/admin';
    switch(name){
      case 'search_products': {
        const catalog=await this.products.catalog({page:1,limit:100,search:s('search'),sort:'priceAsc'});
        const quantity=n('quantity');
        if(quantity!==undefined&&(quantity<=0||quantity>1e8)) throw new BadRequestException('Số lượng không hợp lệ');
        if(quantity!==undefined&&!s('unit')) throw new BadRequestException('Cần đơn vị khi ước tính số lượng.');
        const rows=catalog.items.map(p=>({id:p.id,name:p.name,vendor:p.vendor.displayName,vendorId:p.vendorId,slug:p.slug,catalogItemCode:p.catalogItemCode,unit:p.saleUnit,unitPriceVnd:quantity===undefined?p.unitPriceVnd:unitPriceFor(p,quantity),moq:Number(p.minimumOrderQuantity),available:Number(p.inventory.availableQuantity),grade:p.grade,origin:p.originProvince,image:p.images[0]?.url}))
          .filter(p=>!s('unit')||p.unit===s('unit')?.toUpperCase())
          .map(p=>({...p, ...(quantity!==undefined?{quantity,eligible:quantity>=p.moq&&quantity<=p.available,estimatedGoodsVnd:Math.round(quantity*p.unitPriceVnd)}:{})}));
        const eligible=quantity===undefined?rows:rows.filter(p=>p.eligible);
        const selected=await Promise.all(eligible.slice(0,5).map(async offer=>{
          const {id,...visible}=offer;
          const policy=await this.policies.getPublicProductPaymentPolicy(id);
          return {...visible,supportedModes:policy.supportedModes.map(mode=>paymentLabels[mode]??mode).join(', ')};
        }));
        const result=[card('Sản phẩm và nhà cung cấp',selected,'/buyer/catalog','Giá tiền hàng chưa bao gồm vận chuyển. Chỉ so sánh cùng đơn vị và phẩm cấp. '+(!eligible.length&&rows.length?'Không có tin đáp ứng đủ số lượng/MOQ.':''),'PRODUCTS')];
        const comparisons=new Map<string,typeof selected>();
        for(const offer of selected){
          const key=JSON.stringify([offer.catalogItemCode??offer.name,offer.unit,offer.grade]);
          comparisons.set(key,[...(comparisons.get(key)??[]),offer]);
        }
        for(const offers of comparisons.values()){
          if(offers.length<2) continue;
          result.push(card('So sánh · '+offers[0]?.name,offers.map(({name,vendor,unit,unitPriceVnd,moq,available,grade,estimatedGoodsVnd,supportedModes})=>({name,vendor,unit,unitPriceVnd,moq,available,grade,estimatedGoodsVnd,supportedModes})),undefined,'Phương thức hiển thị theo chính sách công khai. Điều kiện của Buyer được kiểm tra tại checkout.'));
        }
        return result;
      }
      case 'payment_policy': {
        const slug=s('slug')||context.productSlug;
        if(!slug) throw new BadRequestException('Cần chọn sản phẩm');
        const p=await this.products.publicDetail(slug);
        const policy=await this.policies.getPublicProductPaymentPolicy(p.id);
        const result=[card('Chính sách công khai',[{...row(policy),supportedModes:policy.supportedModes.join(', ')}],undefined,'Điều kiện cuối cùng được xác định tại checkout.')];
        if(user.role==='BUYER') {
          const account=await this.credit.getBuyerCreditAccount(user.id,p.vendorId);
          result.push(card('Hạn mức tại nhà cung cấp',[{...row(account),blockedReasons:account.blockedReasons.join(', ')}],'/buyer/credit/apply'));
        }
        return result;
      }
      case 'checkout_options': {
        const id=s('quoteId')||context.checkoutQuoteId;
        if(!id) throw new BadRequestException('Hãy mở checkout và chọn báo giá hợp lệ.');
        const options=await this.checkout.getPaymentOptions(user.id,id);
        const results=[card('Điều kiện thanh toán theo báo giá',options.vendorGroups.flatMap(g=>g.options.map(o=>({vendor:g.vendorName,mode:paymentLabels[o.mode]??o.mode,supported:o.supported,eligible:o.eligible,blockedReasons:o.blockedReasons.map(reason=>blockedLabels[reason]??reason).join(' '),availableCreditVnd:g.availableCreditVnd,upfrontPercent:o.defaultUpfrontBps/100,payNowVnd:o.payNowVnd,remainingGoodsVnd:o.remainingGoodsVnd,termDays:o.effectiveTermDays}))),'/buyer/checkout','Báo giá hết hạn: '+options.expiresAt)];
        if(options.vendorGroups.some(g=>g.options.some(o=>o.blockedReasons.includes('CREDIT_NOT_APPROVED'))))results.push(card('Đăng ký hạn mức',[{note:'Nhà cung cấp cần duyệt hạn mức trước khi bạn có thể dùng phương thức phù hợp.'}],'/buyer/credit/apply'));
        return results;
      }
      case 'my_credit': return [card('Hạn mức của bạn',(await this.credit.listBuyerCreditAccounts(user.id,s('vendorId'))).slice(0,10).map(a=>({vendor:a.vendorName,status:a.status,creditLimitVnd:a.creditLimitVnd,availableCreditVnd:a.availableCreditVnd,outstandingAmountVnd:a.outstandingAmountVnd,blockedReasons:a.blockedReasons.map(reason=>blockedLabels[reason]??'Xem điều kiện ở trang hạn mức.').join(' ')})),'/buyer/credit/apply')];
      case 'my_orders': {
        const q=s('orderNumber'); const status=s('status');
        if(user.role==='BUYER'){
          if(status&&!Object.values(ParentOrderStatus).includes(status as ParentOrderStatus))throw new BadRequestException('Trạng thái không hợp lệ');
          const rows=await this.db.parentOrder.findMany({where:{buyerId:user.id,...(q?{orderNumber:{contains:q,mode:'insensitive'}}:{}),...(status?{status:status as ParentOrderStatus}:{})},orderBy:{createdAt:'desc'},take:10,select:{orderNumber:true,status:true,paymentStatus:true,totalVnd:true,createdAt:true,vendorOrders:{select:{vendor:{select:{displayName:true}}}}}});
          return [card('Đơn hàng của bạn',rows.map(({vendorOrders,...order})=>({...order,vendor:[...new Set(vendorOrders.map(v=>v.vendor.displayName))].join(', ')})),'/buyer/orders')];
        }
        if(status&&!Object.values(VendorOrderStatus).includes(status as VendorOrderStatus))throw new BadRequestException('Trạng thái không hợp lệ');
        const isAdmin=user.role==='ADMIN';
        const rows=await this.db.vendorOrder.findMany({where:{...(!isAdmin?{vendor:{userId:user.id}}:{}),...(q?{orderNumber:{contains:q,mode:'insensitive'}}:{}),...(status?{status:status as VendorOrderStatus}:{})},take:10,orderBy:{createdAt:'desc'},select:{orderNumber:true,status:true,totalVnd:true,createdAt:true,vendor:{select:{displayName:true}},items:{take:3,orderBy:{id:'asc'},select:{productNameSnapshot:true}},parentOrder:{select:{paymentStatus:true,buyer:{select:{fullName:isAdmin,buyerProfile:{select:{companyName:true}}}}}},receivables:{where:!isAdmin?{creditorVendor:{userId:user.id}}:{},take:1,select:{buyer:{select:{fullName:true}}}}}});
        return [card(isAdmin?'Đơn theo nhà cung cấp':'Đơn bán của cửa hàng',rows.map(r=>({
          customer:r.parentOrder.buyer.buyerProfile?.companyName?.trim()||r.parentOrder.buyer.fullName||r.receivables[0]?.buyer.fullName||'Khách hàng cá nhân',
          ...(isAdmin?{vendor:r.vendor.displayName}:{}),
          orderNumber:r.orderNumber,products:r.items.map(i=>i.productNameSnapshot).join(', '),status:r.status,paymentStatus:r.parentOrder.paymentStatus,totalVnd:r.totalVnd,createdAt:r.createdAt,
        })),isAdmin?'/admin/transactions':'/vendor/orders')];
      }
      case 'debt_summary': {
        if(user.role==='BUYER'){
          const d=await this.collection.getBuyerDebtsSummary(user.id);
          return [card('Công nợ của bạn',[{outstandingAmountVnd:d.totalOutstanding,overdueAmountVnd:d.totalOverdue,dueNowVnd:d.dueNowAmount,paidThisMonthVnd:d.paidThisMonth}],'/buyer/debts','Cần thanh toán gồm các khoản đến hạn hôm nay và đã quá hạn.')];
        }
        if(user.role==='VENDOR'){
          const d=await this.reports.getVendorSummary(user.id);
          return [card('Công nợ của cửa hàng',[{customerReceivableVnd:d.vendorReceivableOutstanding,overdueAmountVnd:d.overdueReceivable,platformPayableVnd:d.settlementPayableTotal}],'/vendor/finance')];
        }
        const d=await this.reports.getAdminSummary();
        return [card('Công nợ toàn sàn',[{customerReceivableVnd:d.totalAR,overdueAmountVnd:d.overdueAR,platformPayableVnd:d.totalAP,overduePayableVnd:d.overdueAP}],'/admin/finance')];
      }
      case 'debt_list': {
        const buyerView=user.role==='BUYER';
        const rows=await this.db.receivable.findMany({where:{...(buyerView?{buyerId:user.id}:user.role==='VENDOR'?{creditorVendor:{userId:user.id}}:{}),recordStatus:'OPEN',outstandingAmountVnd:{gt:0}},orderBy:{dueAt:'asc'},take:10,select:{outstandingAmountVnd:true,dueAt:true,recordStatus:true,buyer:{select:{fullName:true,buyerProfile:{select:{companyName:true}}}},vendorOrder:{select:{orderNumber:true,vendor:{select:{displayName:true}}}}}});
        return [card('Khoản nợ còn lại',rows.map(r=>({
          ...(buyerView||user.role==='ADMIN'?{vendor:r.vendorOrder.vendor.displayName}:{}),
          ...(!buyerView?{customer:r.buyer?.buyerProfile?.companyName?.trim()||r.buyer?.fullName||'Khách hàng'}:{}),
          orderNumber:r.vendorOrder.orderNumber,outstandingAmountVnd:r.outstandingAmountVnd,dueAt:r.dueAt,
          dueStatus:computeDueStatus(r.outstandingAmountVnd,r.recordStatus,r.dueAt),
        })),buyerView?'/buyer/debts':user.role==='ADMIN'?'/admin/finance/receivables':'/vendor/finance')];
      }
      case 'overview': {
        const result=[card('Tổng quan giao dịch',[row(await new OverviewController(this.db).overview(user))],route+'/dashboard')];
        if(user.role==='ADMIN') result.push(card('Quy mô sàn',[{vendors:await this.db.vendorProfile.count(),products:await this.db.product.count(),buyers:await this.db.user.count({where:{role:'BUYER'}})}],'/admin/dashboard'));
        return result;
      }
      case 'demand_items': {
        const scope=s('scope')??(user.role==='VENDOR'?'VENDOR':'MARKET');
        if(!['MARKET','VENDOR'].includes(scope)||scope==='VENDOR'&&user.role!=='VENDOR')throw new ForbiddenException('Phạm vi không hợp lệ');
        const data=scope==='VENDOR'?await this.demand.getVendorFilters(user.id):await this.demand.getMarketFilters(user.role);
        const filter=s('search')?.toLocaleLowerCase('vi');
        const items=data.items.filter(i=>i.catalogItemCode&&(!filter||i.name.toLocaleLowerCase('vi').includes(filter)||i.catalogItemCode.toLowerCase().includes(filter)));
        return [card('Mặt hàng hỗ trợ dự báo',items.slice(0,25).map(i=>({name:i.name,code:i.catalogItemCode,unit:i.saleUnit})),user.role==='ADMIN'?'/admin/reports/demand':route+'/market/demand')];
      }
      case 'vendor_customer_credit': {
        const rows=await this.db.creditAccount.groupBy({by:['status'],where:{vendor:{userId:user.id}},_count:true,_sum:{creditLimitVnd:true}});
        return [card('Hạn mức khách hàng theo trạng thái',rows.map(r=>({status:r.status,count:r._count,creditLimitVnd:String(r._sum.creditLimitVnd??0)})),'/vendor/credit-accounts')];
      }
      case 'inventory': {
        const rows=await this.db.product.findMany({where:{vendor:{userId:user.id},publishedRevisionId:{not:null}},take:100,include:{publishedRevision:true,inventory:true}});
        return [card('Tồn kho cửa hàng',rows.map(p=>{const available=Number(p.inventory?.onHandQuantity??0)-Number(p.inventory?.reservedQuantity??0);return {name:p.publishedRevision?.name,catalogItemCode:p.catalogItemCode,unit:p.publishedRevision?.saleUnit,available,moq:Number(p.publishedRevision?.minimumOrderQuantity??0),lowStock:available<Number(p.publishedRevision?.minimumOrderQuantity??0)};}).sort((a,b)=>Number(b.lowStock)-Number(a.lowStock)).slice(0,20),'/vendor/inventory')];
      }
      case 'sales_ranking': {
        const days=Math.min(365,Math.max(1,Math.floor(n('days')??30)));
        const rows=await this.db.orderItem.groupBy({by:['productNameSnapshot','saleUnitSnapshot'],where:{vendorOrder:{acceptedAt:{gte:new Date(Date.now()-days*86400000)},...(user.role==='VENDOR'?{vendor:{userId:user.id}}:{})}},_sum:{lineSubtotalVnd:true,quantity:true},orderBy:{_sum:{lineSubtotalVnd:'desc'}},take:10});
        return [card('Mặt hàng bán chạy',rows.map(r=>({name:r.productNameSnapshot,unit:r.saleUnitSnapshot,goodsAmountVnd:String(r._sum.lineSubtotalVnd??0),quantity:Number(r._sum.quantity??0)})),undefined,'Tiền hàng theo đơn đã nghiệm thu trong '+days+' ngày; chưa trừ hoàn tiền.')];
      }
      case 'my_demand': case 'market_demand': case 'compare_demand': {
        const region=s('region')??'ALL'; const sourceMode=s('sourceMode')??'PBL6_EXPERIMENT';
        if(!['ALL','NORTH','CENTRAL','SOUTH'].includes(region)||!['PBL6_EXPERIMENT','DEMO_ONLY'].includes(sourceMode)) throw new BadRequestException('Bộ lọc không hợp lệ');
        const code=s('code')!;
        const result:AssistantCard[]=[];
        if(name!=='market_demand'){
          if(sourceMode==='DEMO_ONLY') return [card('Nguồn dữ liệu',[{status:'NO_DATA',note:'Chưa có dự báo riêng chỉ dựa trên giao dịch ghi nhận.'}],'/vendor/market/demand')];
          const d=await this.demand.getVendorItemDetail(user.id,code,{regionCode:region,sourceMode});
          result.push(card('Nhu cầu riêng · '+d.seriesName,d.forecasts4w.map(r=>({week:r.targetWeekStart,unit:r.saleUnit,P10:r.p10,P50:r.p50,P90:r.p90,status:r.status,committedKg:r.committedQtyKg})), '/vendor/market/demand',(d.run?.hasSimulatedData?'Nguồn có dữ liệu tạo cho thực nghiệm. ':'')+d.regionName+' · '+(d.run?.modelVersion??"Chưa có phiên dự báo"),'FORECAST'));
          result.push(card('Lịch sử riêng 12 tuần',d.history12w.map(r=>({week:r.weekStart,orderedKg:r.orderedQtyKg,demoKg:r.demoQtyKg,simulatedKg:r.simQtyKg})), '/vendor/market/demand'));
        }
        if(name!=='my_demand'){
          const d=await this.demand.getMarketItemDetail(user.role,code,{regionCode:region,sourceMode});
          const sourceLabel=sourceMode==='DEMO_ONLY'?'Chỉ giao dịch ghi nhận':d.run?.hasSimulatedData?'Có dữ liệu tạo cho thực nghiệm':'Tổng hợp toàn sàn';
          result.push(card('Nhu cầu thị trường · '+d.seriesName,d.forecasts4w.map(r=>({week:r.targetWeekStart,unit:r.saleUnit,P10:r.p10,P50:r.p50,P90:r.p90,status:r.status,committedKg:r.committedQtyKg})),user.role==='ADMIN'?'/admin/reports/demand':route+'/market/demand',sourceLabel+' · '+(d.run?.modelVersion??"Chưa có phiên dự báo")+' · '+d.regionName,'FORECAST'));
          result.push(card('Lịch sử thị trường 12 tuần',d.history12w.map(r=>({week:r.weekStart,orderedKg:r.orderedQtyKg,demoKg:r.demoQtyKg,simulatedKg:r.simQtyKg})),user.role==='ADMIN'?'/admin/reports/demand':route+'/market/demand'));
        }
        return result;
      }
      case 'forecast_metrics': {
        const runs=await this.demand.adminListRuns(); const run=runs.runs.find(r=>r.status==='PUBLISHED');
        if(!run) return [card('AI-01',[{status:'NO_DATA'}],'/admin/reports/demand')];
        const metrics=await this.demand.adminGetRunMetrics(run.id);
        type MetricBlock=Record<'WAPE'|'MAE'|'RMSE',number|null>;
        const summary=metrics.metricsSummary as Record<string,Record<string,{overallItemRegion?:MetricBlock}>>|null;
        const cards=[card('Phiên dự báo đang công bố',[{modelVersion:run.modelVersion,publishedAt:run.publishedAt,datasetVersion:run.datasetVersion}],'/admin/reports/demand')];
        const scores=['VENDOR','MARKET'].flatMap(scope=>{
          const models=summary?.[scope];
          const score=(models?.Selected??models?.LightGBM_Quantile)?.overallItemRegion;
          return score?[{scope:scope==='VENDOR'?'Riêng nhà cung cấp':'Thị trường',WAPE:score.WAPE==null?null:score.WAPE*100,MAE:score.MAE,RMSE:score.RMSE}]:[];
        });
        if(scores.length)cards.push(card('Sai số dự báo theo phạm vi',scores,'/admin/reports/demand'));
        return cards;
      }
      case 'assistant_usage': {
        const stats=await this.db.assistantUsageLog.aggregate({where:{createdAt:{gte:new Date(Date.now()-86400000)}},_count:true,_sum:{inputTokens:true,outputTokens:true}});
        return [card('Gemini 24 giờ qua',[{requests:stats._count,inputTokens:stats._sum.inputTokens,outputTokens:stats._sum.outputTokens}])];
      }
      case 'search_knowledge_base':return [card('Tài liệu nghiệp vụ',retrieveKnowledge(s('query')!,user.role),undefined,undefined,'KNOWLEDGE')];
      default: throw new ForbiddenException('Công cụ không khả dụng');
    }
  }
}
