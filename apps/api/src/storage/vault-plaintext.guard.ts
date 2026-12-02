import { CanActivate, ConflictException, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { VaultStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class VaultPlaintextGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      auth?: { userId?: string };
      method?: string;
      originalUrl?: string;
    }>();
    const userId = request.auth?.userId;
    if (!userId) return true; // SessionGuard reports the unauthenticated request.
    const vault = await this.prisma.vaultAccount.findUnique({
      where: { userId },
      select: { status: true },
    });
    if (request.originalUrl?.includes('/files/backup/')
      && vault?.status !== undefined
      && vault.status !== VaultStatus.DISABLED) {
      throw new ForbiddenException('Legacy device-backup APIs are disabled while the encrypted vault is active.');
    }
    if (vault?.status === VaultStatus.COMPLETE) {
      throw new ForbiddenException('Legacy personal-storage APIs are disabled for completed encrypted vaults.');
    }
    if (vault?.status === VaultStatus.MIGRATING
      && request.method !== 'GET'
      && !request.originalUrl?.includes('/vault/')) {
      throw new ConflictException('Personal-storage mutations are paused during vault migration.');
    }
    return true;
  }
}
