import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

type NotificationClient = any;

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async createIfMissing(
    client: NotificationClient,
    input: {
      userId: string;
      title: string;
      message: string;
      type: string;
      orderId?: string;
      dedupeKey?: string;
    },
  ) {
    if (!input.dedupeKey) {
      return client.inAppNotification.create({ data: input });
    }

    return client.inAppNotification.upsert({
      where: { dedupeKey: input.dedupeKey },
      create: input,
      update: {},
    });
  }

  list(userId: string, unreadOnly = false) {
    return this.prisma.inAppNotification.findMany({
      where: {
        userId,
        ...(unreadOnly ? { readAt: null } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  markRead(userId: string, notificationId: string) {
    return this.prisma.inAppNotification.updateMany({
      where: { id: notificationId, userId },
      data: { readAt: new Date() },
    });
  }

  markAllRead(userId: string) {
    return this.prisma.inAppNotification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
  }
}
