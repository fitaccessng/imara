import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  BadRequestException: class BadRequestException extends Error {},
  ServiceUnavailableException: class ServiceUnavailableException extends Error {},
}));

import { ServiceUnavailableException } from '@nestjs/common';
import { ObjectStorageService } from './object-storage.service';

describe('ObjectStorageService drivers', () => {
  const originalEnvironment = { ...process.env };
  let directory: string;
  let storage: ObjectStorageService;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'imara-object-store-'));
    process.env.NODE_ENV = 'test';
    process.env.OBJECT_STORAGE_DRIVER = 'local';
    process.env.OBJECT_STORAGE_LOCAL_DIR = directory;
    delete process.env.HIVEPOD_STORAGE_URL;
    delete process.env.HIVEPOD_STORAGE_TOKEN;
    storage = new ObjectStorageService();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(() => {
    process.env = originalEnvironment;
  });

  it('writes and reads bytes under the configured local directory, then deletes them', async () => {
    const bytes = Buffer.from('local test media');
    await storage.assertConfigured();
    await storage.put('user-id/event-id/media.bin', bytes, 'application/octet-stream');
    const object = await storage.get('user-id/event-id/media.bin');
    const chunks: Buffer[] = [];
    for await (const chunk of object.body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    expect(Buffer.concat(chunks)).toEqual(bytes);

    await storage.delete('user-id/event-id/media.bin');
    await expect(storage.get('user-id/event-id/media.bin')).rejects.toThrow();
  });

  it('copies disk-backed uploads to local storage without buffering the object', async () => {
    const bytes = Buffer.alloc(1024, 7);
    const sourcePath = path.join(directory, 'temporary-upload');
    await writeFile(sourcePath, bytes);

    await storage.put(
      'user-id/event-id/disk-upload.bin',
      { path: sourcePath, size: bytes.length },
      'application/octet-stream',
    );
    const object = await storage.get('user-id/event-id/disk-upload.bin');
    const chunks: Buffer[] = [];
    for await (const chunk of object.body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    expect(Buffer.concat(chunks)).toEqual(bytes);
  });

  it('hashes a disk-backed upload while streaming it to storage', async () => {
    const bytes = Buffer.alloc(1024, 9);
    const sourcePath = path.join(directory, 'hashed-upload');
    await writeFile(sourcePath, bytes);

    await expect(storage.putAndHash(
      'user-id/event-id/hashed-upload.bin',
      { path: sourcePath, size: bytes.length },
      'application/octet-stream',
    )).resolves.toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(await readFile(path.join(directory, 'user-id/event-id/hashed-upload.bin'))).toEqual(bytes);
  });

  it('stores and hashes an explicitly allowed empty object', async () => {
    const sourcePath = path.join(directory, 'empty-upload');
    await writeFile(sourcePath, Buffer.alloc(0));

    await expect(storage.putAndHash(
      'user-id/device-backup/empty/file',
      { path: sourcePath, size: 0 },
      'application/octet-stream',
      { allowEmpty: true },
    )).resolves.toBe(createHash('sha256').digest('hex'));
    expect(await readFile(path.join(directory, 'user-id/device-backup/empty/file'))).toHaveLength(0);

    await expect(storage.put(
      'user-id/device-backup/disallowed-empty/file',
      Buffer.alloc(0),
      'application/octet-stream',
    )).rejects.toThrow('uploaded file is invalid');
  });

  it('rejects object keys that escape the storage root', async () => {
    await expect(storage.put('../outside.bin', Buffer.from('x'), 'text/plain'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not allow local storage in production', async () => {
    process.env.NODE_ENV = 'production';

    await expect(storage.assertConfigured()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('reports local storage health', async () => {
    await expect(storage.healthCheck()).resolves.toEqual({
      status: 'healthy',
      driver: 'local',
    });
  });

  it('reports HivePod storage as not configured without a URL and service token', async () => {
    process.env.NODE_ENV = 'production';
    process.env.OBJECT_STORAGE_DRIVER = 'hivepod';
    delete process.env.HIVEPOD_STORAGE_URL;
    delete process.env.HIVEPOD_STORAGE_TOKEN;

    await expect(storage.assertConfigured()).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(storage.healthCheck()).resolves.toEqual({
      status: 'not-configured',
      driver: 'hivepod',
    });
  });

  it('stores, reads, and deletes files through the authenticated HivePod service', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    const token = 'a'.repeat(64);
    process.env.NODE_ENV = 'production';
    process.env.OBJECT_STORAGE_DRIVER = 'hivepod';
    process.env.HIVEPOD_STORAGE_URL = 'https://storage.example.test';
    process.env.HIVEPOD_STORAGE_TOKEN = token;
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(Buffer.from('remote file'), {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await storage.assertConfigured();
    await storage.put('user-id/workspaces/workspace-id/file-id', Buffer.from('upload'), 'text/plain');
    const result = await storage.get('user-id/workspaces/workspace-id/file-id');
    const chunks: Buffer[] = [];
    for await (const chunk of result.body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    await storage.delete('user-id/workspaces/workspace-id/file-id');

    expect(Buffer.concat(chunks).toString()).toBe('remote file');
    expect(result.contentType).toBe('application/octet-stream');
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://storage.example.test/objects/user-id/workspaces/workspace-id/file-id',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      'https://storage.example.test/objects/user-id/workspaces/workspace-id/file-id',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('sends an empty backup object as a zero-length HivePod PUT', async () => {
    const sourcePath = path.join(directory, 'empty-hivepod-upload');
    await writeFile(sourcePath, Buffer.alloc(0));
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    process.env.NODE_ENV = 'production';
    process.env.OBJECT_STORAGE_DRIVER = 'hivepod';
    process.env.HIVEPOD_STORAGE_URL = 'https://storage.example.test';
    process.env.HIVEPOD_STORAGE_TOKEN = 'a'.repeat(64);

    await expect(storage.putAndHash(
      'user-id/device-backup/empty/file',
      { path: sourcePath, size: 0 },
      'application/octet-stream',
      { allowEmpty: true },
    )).resolves.toBe(createHash('sha256').digest('hex'));

    const request = fetchMock.mock.calls[0][1]!;
    expect(request).toMatchObject({
      method: 'PUT',
      headers: expect.objectContaining({ 'Content-Length': '0' }),
      body: new Uint8Array(),
    });
  });

  it('hashes a disk-backed HivePod upload as its stream is sent', async () => {
    const bytes = Buffer.alloc(1024, 5);
    const sourcePath = path.join(directory, 'hivepod-upload');
    await writeFile(sourcePath, bytes);
    const token = 'b'.repeat(64);
    const fetchMock = jest.spyOn(global, 'fetch');
    process.env.NODE_ENV = 'production';
    process.env.OBJECT_STORAGE_DRIVER = 'hivepod';
    process.env.HIVEPOD_STORAGE_URL = 'https://storage.example.test';
    process.env.HIVEPOD_STORAGE_TOKEN = token;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/health')) return new Response(null, { status: 200 });
      const requestBody = init?.body as ReadableStream<Uint8Array> | null;
      if (!requestBody || typeof requestBody.getReader !== 'function') {
        throw new Error('Expected a streamed HivePod request body.');
      }
      const reader = requestBody.getReader();
      const chunks: Buffer[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
      expect(Buffer.concat(chunks)).toEqual(bytes);
      return new Response(null, { status: 201 });
    });

    await storage.assertConfigured();
    await expect(storage.putAndHash(
      'user-id/event-id/hivepod-upload.bin',
      { path: sourcePath, size: bytes.length },
      'application/octet-stream',
    )).resolves.toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('requires an HTTPS HivePod URL and a 32-byte hex service token in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.OBJECT_STORAGE_DRIVER = 'hivepod';
    process.env.HIVEPOD_STORAGE_URL = 'http://storage.example.test';
    process.env.HIVEPOD_STORAGE_TOKEN = 'short';

    await expect(storage.assertConfigured()).rejects.toThrow('valid HTTPS base URL');
    await expect(storage.healthCheck()).resolves.toEqual({
      status: 'not-configured',
      driver: 'hivepod',
    });
  });

  it('reports missing production S3 configuration without exposing credentials', async () => {
    process.env.OBJECT_STORAGE_DRIVER = 's3';
    process.env.NODE_ENV = 'production';
    delete process.env.DOCKHIVE_S3_ENDPOINT;
    delete process.env.DOCKHIVE_ACCESS_KEY_ID;
    delete process.env.DOCKHIVE_SECRET_ACCESS_KEY;
    delete process.env.DOCKHIVE_BUCKET;

    await expect(storage.healthCheck()).resolves.toEqual({
      status: 'not-configured',
      driver: 's3',
    });
  });
});
