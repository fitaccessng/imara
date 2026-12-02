jest.mock('@nestjs/common', () => ({
  ConflictException: class ConflictException extends Error {},
  ForbiddenException: class ForbiddenException extends Error {},
  Injectable: () => (target: unknown) => target,
}));

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { VaultStatus } from '@prisma/client';
import { VaultPlaintextGuard } from './vault-plaintext.guard';

describe('VaultPlaintextGuard', () => {
  const findUnique = jest.fn();
  const guard = new VaultPlaintextGuard({ vaultAccount: { findUnique } } as never);

  beforeEach(() => jest.clearAllMocks());

  const context = (request: Record<string, unknown>) => ({
    switchToHttp: () => ({ getRequest: () => request }),
  }) as never;

  it('rejects legacy personal endpoints after atomic vault cutover', async () => {
    findUnique.mockResolvedValue({ status: VaultStatus.COMPLETE });
    await expect(guard.canActivate(context({
      auth: { userId: 'owner-id' },
      method: 'GET',
      originalUrl: '/api/v1/files',
    }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows reads during migration but blocks mutations that could invalidate staged ciphertext', async () => {
    findUnique.mockResolvedValue({ status: VaultStatus.MIGRATING });
    await expect(guard.canActivate(context({
      auth: { userId: 'owner-id' },
      method: 'GET',
      originalUrl: '/api/v1/files',
    }))).resolves.toBe(true);
    await expect(guard.canActivate(context({
      auth: { userId: 'owner-id' },
      method: 'PATCH',
      originalUrl: '/api/v1/files/file-id',
    }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not affect users who have not started a vault', async () => {
    findUnique.mockResolvedValue({ status: VaultStatus.DISABLED });
    await expect(guard.canActivate(context({
      auth: { userId: 'owner-id' },
      method: 'POST',
      originalUrl: '/api/v1/files',
    }))).resolves.toBe(true);
  });
});
