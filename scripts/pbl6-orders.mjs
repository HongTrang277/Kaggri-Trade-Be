import 'reflect-metadata';
import { ProductsService } from '../dist/modules/products/products.service.js';
import { PaymentRefundService } from '../dist/modules/payments/services/payment-refund.service.js';
import { DebtCollectionService } from '../dist/modules/debt/services/debt-collection.service.js';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../dist/app.module.js';
import { PrismaService } from '../dist/database/prisma.service.js';
import { CreditService } from '../dist/modules/debt-core/credit.service.js';
import { DebtCheckoutService } from '../dist/modules/debt-core/debt-checkout.service.js';
import { CheckoutService } from '../dist/modules/cart/services/checkout.service.js';
import { CartService } from '../dist/modules/cart/services/cart.service.js';
import { OrdersService } from '../dist/modules/orders/services/orders.service.js';
import { VendorOrdersService } from '../dist/modules/orders/services/vendor-orders.service.js';
import { PaymentsService } from '../dist/modules/payments/services/payments.service.js';
import { MockPaymentSimulatorService } from '../dist/modules/payments/services/mock-payment-simulator.service.js';
import { actorFromUser } from '../dist/modules/payments/services/payment-audit.js';

const url = new URL(process.env.DATABASE_URL);
if (url.host !== '127.0.0.1:55436' || url.pathname !== '/kaggri_pbl6_demo' || url.search ||
    process.env.PAYMENT_PROVIDER !== 'MOCK' || process.env.DEMO_FIXTURES_ENABLED !== 'true' ||
    process.env.NODE_ENV !== 'development') throw Error('PBL6 database required');
const app = await NestFactory.createApplicationContext(AppModule,{logger:['error']});
const db = app.get(PrismaService);
const credit = app.get(CreditService);
const orders = app.get(OrdersService);
const vendors = app.get(VendorOrdersService);
const cart = app.get(CartService);

async function setupCredit(buyer, vendor) {
  const buyerId = buyer.id;
  const vendorId = vendor.id;
  await db.buyerProfile.upsert({where:{userId:buyerId},update:{},
    create:{userId:buyerId,buyerType:'BUSINESS',companyName:buyer.fullName}});
  const pair = {buyerId,vendorId};
  const where = {buyerId_vendorId:pair};
  let account = await db.creditAccount.findUnique({where});
  if (!account) {
    const existing = await db.creditApplication.findFirst({where:pair});
    const application = existing ?? await credit.applyForCredit(buyerId,{
      vendorId, requestedLimitVnd:20000000,purpose:'Thu mua định kỳ',verificationRef:buyer.email
    });
    await credit.approveApplication(vendor.userId,application.id,{
      version:application.version,creditLimitVnd:20000000,minUpfrontBps:3000,
      depositOnReceiptAllowed:true,minReceiptDepositBps:2000,partialCreditAllowed:true,
      fullCreditAllowed:true,termDays:15,effectiveFrom:new Date().toISOString(),overdueBlock:true,graceMinutes:0
    });
    account = await db.creditAccount.findUniqueOrThrow({where});
  }
  if (account.status === 'PENDING_ACCEPTANCE') {
    const policy = await db.creditPolicyVersion.findFirstOrThrow({where:{accountId:account.id},orderBy:{versionNo:'desc'}});
    await credit.acceptPolicy(buyerId,{vendorId,policyVersionId:policy.id,version:account.version,accepted:true});
  }
}

async function trade(index,buyer,vendor,product) {
  const buyerId = buyer.id;
  const idempotencyKey = 'pbl6-order-'+index;
  const prior = await db.orderIdempotencyRecord.findUnique({where:{buyerId_idempotencyKey:{buyerId,idempotencyKey}}});
  let order;
  if (prior) {
    order = await orders.getBuyerOrderDetail(buyerId,prior.parentOrderId);
  } else {
    const productId = product.id;
    const basket = await cart.getOrCreateCart(buyerId);
    let item = await db.cartItem.findFirst({where:{cartId:basket.id,productId}});
    if (!item) {
      await cart.addToCart(buyerId,{productId,quantity:Number(product.publishedRevision.minimumOrderQuantity)});
      item = await db.cartItem.findFirstOrThrow({where:{cartId:basket.id,productId}});
    }
    const preview = await app.get(CheckoutService).preview(buyerId,{cartItemIds:[item.id],deliveryAddress:{
      recipientName:buyer.fullName,recipientPhone:'0900000001',province:'Đà Nẵng',ward:'Hải Châu',addressLine:'12 Nguyễn Văn Linh'
    }});
    const checkoutQuoteId = preview.quotes[0].id;
    const paymentMode = index < 30 ? 'PARTIAL_CREDIT' : 'FULL_PAYMENT';
    const options = await app.get(DebtCheckoutService).getPaymentOptions(buyerId,checkoutQuoteId);
    const vendorSelections = options.vendorGroups.map(group => {
      const option = group.options.find(o => o.mode === paymentMode && o.eligible);
      if (!option) throw Error(JSON.stringify(group.options));
      return {vendorGroupId:group.vendorGroupId,paymentMode,upfrontBps:option.defaultUpfrontBps,
        policyVersionId:option.policyVersionId ?? undefined,policyFingerprint:option.policyFingerprint};
    });
    order = await orders.createOrder(buyerId,idempotencyKey,{checkoutQuoteId,vendorSelections});
  }
  if (['PENDING_PAYMENT','READY_FOR_PAYMENT'].includes(order.status)) {
    const actor = actorFromUser(buyer);
    const payment = await app.get(PaymentsService).initiatePayment(buyerId,order.id,'pbl6-pay-'+index,actor);
    await app.get(MockPaymentSimulatorService).resolveAttempt(payment.attemptId,'SUCCESS',buyer,actor);
    order = await orders.getBuyerOrderDetail(buyerId,order.id);
  }
  let sub = order.vendorOrders[0];
  if (index >= 145) return;
  if (['PAID','FINANCIAL_AUTHORIZED'].includes(sub.status)) sub = await vendors.prepareOrder(vendor.userId,sub.id);
  if (sub.status === 'PREPARING') sub = await vendors.readyToShip(vendor.userId,sub.id);
  if (sub.status === 'READY_TO_SHIP') sub = await vendors.shipOrder(vendor.userId,sub.id,'KG-'+sub.orderNumber);
  if (sub.status === 'SHIPPED') sub = await vendors.markDelivered(vendor.userId,sub.id);
  if (sub.status === 'DELIVERED') await vendors.acceptDelivery(buyerId,sub.id,{});
}

async function settleExamples() {
  const admin = await db.user.findUniqueOrThrow({where:{email:process.env.ADMIN_EMAIL}});
  const actor = actorFromUser(admin);
  const refunds = app.get(PaymentRefundService);
  for (let i=30;i<35;i++) {
    const reference = 'pbl6-refund-'+i;
    const existing = await db.paymentRefund.findUnique({where:{refundReference:reference}});
    if (existing?.status === 'SUCCEEDED') continue;
    const record = await db.orderIdempotencyRecord.findFirstOrThrow({where:{idempotencyKey:'pbl6-order-'+i}});
    const payment = await db.payment.findUniqueOrThrow({where:{parentOrderId:record.parentOrderId}});
    const refund = existing ?? await refunds.createApprovedRefund({
      paymentId:payment.id,refundReference:reference,amountVnd:10000,reason:'Điều chỉnh phí giao hàng',
      approvedByUserId:admin.id,actor
    });
    await refunds.executeRefund(refund.id,actor,{simulatedOutcome:'SUCCESS'});
  }
  const collections = app.get(DebtCollectionService);
  for (let i=0;i<12;i++) {
    const record = await db.orderIdempotencyRecord.findFirstOrThrow({where:{idempotencyKey:'pbl6-order-'+i}});
    const debt = await db.receivable.findFirstOrThrow({where:{vendorOrder:{parentOrderId:record.parentOrderId}}});
    if (debt.paidAmountVnd > 0n) continue;
    const amountVnd = Number(i<6 ? debt.originalAmountVnd : debt.originalAmountVnd/2n);
    const dto = {vendorId:debt.creditorVendorId, purpose:'DEBT_COLLECTION', strategy:'SELECTED',
      amountVnd, receivableIds:[debt.id],provider:'MOCK'};
    const payment = await collections.createDebtPayment(debt.buyerId,'pbl6-collect-'+i,dto);
    await collections.resolveDebtPayment(payment.id,'SUCCEEDED');
  }
}

try {
  const pairs = [];
  for (let i=0;i<20;i++) {
    const buyer = await db.user.findUniqueOrThrow({where:{email:'buyer'+(i+1)+'@pbl6.example'}});
    const vendor = await db.vendorProfile.findFirstOrThrow({where:{user:{email:'vendor'+String(i%15+1).padStart(3,'0')+'@example.com'}}});
    await setupCredit(buyer,vendor);
    const products = await db.product.findMany({where:{vendorId:vendor.id,importKey:{startsWith:'pbl6:'},publishedRevisionId:{not:null}},
      include:{publishedRevision:true},orderBy:{importKey:'asc'}});
    pairs.push({buyer,vendor,products});
  }
  for (let i=0;i<150;i++) {
    const {buyer,vendor,products} = pairs[i%20];
    await trade(i,buyer,vendor,products[Math.floor(i/20)%products.length]);
    if ((i+1)%10 === 0) console.info('Orders:',i+1);
  }
  await settleExamples();
  const catalog = app.get(ProductsService);
  for (let i=0;i<4;i++) {
    const {vendor,products} = pairs[i];
    const product = products.at(-1);
    const stock = await catalog.inventory(vendor.userId,product.id);
    const reason = 'Kiểm kê cuối vụ PBL6';
    const history = await catalog.inventoryHistory(vendor.userId,product.id);
    if (history.some(entry => entry.reason === reason) || Number(stock.reservedQuantity) > 0) continue;
    await catalog.preorder(vendor.userId,product.id,i<2 ? {preorderEnabled:true,preorderLeadDays:5} : {preorderEnabled:false});
    if (Number(stock.onHandQuantity) > 0) {
      await catalog.adjustInventory(vendor.userId,product.id,{changeQuantity:-Number(stock.onHandQuantity),reason});
    }
  }
} finally { await app.close(); }
