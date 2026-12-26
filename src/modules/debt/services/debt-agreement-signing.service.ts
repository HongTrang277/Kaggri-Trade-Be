import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { DebtAgreementStatus, DebtAgreementType, OrderActorType } from '../../../generated/prisma/enums.js';
import type { DocumentBlock } from '../../../signing-core/document-pdf.js';
import { DocumentSigningService } from '../../signing/document-signing.service.js';
import type { DebtActor } from '../debt.decorator.js';
import type { CreateDebtAgreementDto } from '../dto/debt.dto.js';
import { DebtSettlementService } from './debt-settlement.service.js';

const TITLES: Record<DebtAgreementType, string> = {
  G3_A: 'Biên bản đối soát công nợ',
  G3_B: 'Biên bản điều chỉnh, bù trừ công nợ',
  G3_C: 'Thỏa thuận tạm giữ, giải tỏa công nợ',
};

const money = (value: bigint): string => `${new Intl.NumberFormat('vi-VN').format(value)} ₫`;
const day = (value: Date): string => new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }).format(value);

/** Turns a G3 debt agreement into a PDF that both parties sign; it takes effect after the second signature. */
@Injectable()
export class DebtAgreementSigningService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settlements: DebtSettlementService,
    private readonly signing: DocumentSigningService,
  ) {}

  onModuleInit(): void {
    this.signing.registerHandler('DEBT_AGREEMENT', {
      signed: async (tx, event) => {
        if (!event.completed) return;
        await this.settlements.applyAgreementEffectiveInTransaction(tx, event.documentId, event.signedAt, {
          type: OrderActorType.ADMIN, userId: event.signerUserId, ...(event.evidence.requestId ? { requestId: event.evidence.requestId } : {}),
        });
      },
    });
  }

  async create(adminUserId: string, settlementId: string, dto: CreateDebtAgreementDto, actor: DebtActor) {
    const { reference, ...document } = await this.render({ settlementId, revision: dto.revision, type: dto.type, reason: dto.reason, createdAt: new Date() });
    try {
      return await this.settlements.createDebtAgreement(adminUserId, settlementId, dto, actor, async (tx, agreement) => {
        await this.signing.createDocument(tx, { id: agreement.documentId, vendorId: agreement.vendorId, reference, ...document, subject: { debtAgreementId: agreement.id } });
      });
    } catch (error) {
      await this.signing.discard(document.file.fileKey);
      throw error;
    }
  }

  /** Gives an agreement created before digital signing a document to sign. */
  async convertPendingToDigital(debtAgreementId: string): Promise<boolean> {
    const agreement = await this.prisma.debtAgreement.findUniqueOrThrow({ where: { id: debtAgreementId }, include: { signingDocument: { select: { id: true } }, settlement: { select: { revision: true } } } });
    if (agreement.signingDocument || agreement.status !== DebtAgreementStatus.PENDING_SIGNATURE || !agreement.settlementId) return false;
    const { reference, ...document } = await this.render({
      settlementId: agreement.settlementId, revision: agreement.settlement!.revision, type: agreement.type, reason: agreement.reason ?? '', createdAt: agreement.createdAt,
    });
    try {
      await this.prisma.$transaction((tx) => this.signing.createDocument(tx, { id: agreement.documentId, vendorId: agreement.vendorId, reference, ...document, subject: { debtAgreementId } }));
    } catch (error) {
      await this.signing.discard(document.file.fileKey);
      throw error;
    }
    return true;
  }

  private async render(input: { settlementId: string; revision: number; type: DebtAgreementType; reason: string; createdAt: Date }) {
    const settlement = await this.prisma.settlement.findUnique({
      where: { id: input.settlementId },
      include: {
        vendor: { include: { applications: { orderBy: { createdAt: 'desc' }, take: 1, select: { legalName: true, representativeName: true } } } },
        items: { orderBy: { id: 'asc' }, include: { payable: { select: { vendorOrder: { select: { orderNumber: true } } } } } },
      },
    });
    if (!settlement) throw new AppException(ErrorCode.RESOURCE_NOT_FOUND, 'Không tìm thấy bảng kê đối soát', HttpStatus.NOT_FOUND);
    // The transaction checks the revision again under a lock, so the PDF always matches the agreed figures.
    if (settlement.revision !== input.revision) throw new AppException(ErrorCode.STALE_VERSION, 'Revision bảng kê không khớp', HttpStatus.CONFLICT);

    const title = TITLES[input.type];
    const reference = `G3-${input.type.slice(-1)}-${settlement.id.slice(0, 8).toUpperCase()}-R${settlement.revision}-${input.createdAt.getTime().toString(36).toUpperCase()}`;
    const application = settlement.vendor.applications[0];
    const blocks: DocumentBlock[] = [
      { kind: 'title', text: title.toUpperCase() },
      { kind: 'row', label: 'Số biên bản', value: reference },
      { kind: 'row', label: 'Ngày lập', value: day(input.createdAt) },
      { kind: 'heading', text: '1. Các bên' },
      { kind: 'row', label: 'Nền tảng', value: 'Kaggri' },
      { kind: 'row', label: 'Nhà cung cấp', value: application?.legalName ?? settlement.vendor.displayName ?? '' },
      { kind: 'row', label: 'Người đại diện', value: application?.representativeName ?? '' },
      { kind: 'heading', text: '2. Bảng kê đối soát' },
      { kind: 'row', label: 'Mã bảng kê', value: settlement.id },
      { kind: 'row', label: 'Phiên bản', value: String(settlement.revision) },
      { kind: 'row', label: 'Kỳ đối soát', value: `${day(settlement.periodStart)} – ${day(settlement.periodEnd)}` },
      { kind: 'row', label: 'Số tiền phải trả nhà cung cấp', value: money(settlement.netPayableVnd) },
      { kind: 'heading', text: `3. Chi tiết (${settlement.items.length} khoản)` },
      ...settlement.items.map((item): DocumentBlock => ({ kind: 'row', label: item.payable.vendorOrder.orderNumber, value: money(item.amountVnd) })),
      { kind: 'heading', text: '4. Nội dung thống nhất' },
      { kind: 'text', text: input.reason },
      { kind: 'text', text: 'Hai bên xác nhận số liệu trên là đúng tại thời điểm ký. Biên bản có hiệu lực khi Kaggri ký xác nhận sau chữ ký của nhà cung cấp.' },
    ];
    return { title, reference, file: await this.signing.render(`agreements/${settlement.vendorId}`, { title, reference, blocks }) };
  }
}
