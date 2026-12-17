import { createHash } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';

/**
 * An opaque generation token. Hashing the object key avoids exposing storage paths
 * while ensuring identical content saved as a new generation gets a new ETag.
 */
export function fileEtag(objectKey: string): string {
  return `"${createHash('sha256').update(objectKey).digest('hex')}"`;
}

export function assertFileIfMatch(value: string | undefined): string {
  if (value === undefined) {
    throw new HttpException('If-Match is required when replacing file content.', HttpStatus.PRECONDITION_REQUIRED);
  }
  if (!/^"[a-f0-9]{64}"$/.test(value)) {
    throw new BadRequestException('If-Match must contain one strong IMARA file ETag.');
  }
  return value;
}

export function throwFilePreconditionFailed(): never {
  throw new HttpException('The file changed since it was read. Reload it before saving.', HttpStatus.PRECONDITION_FAILED);
}
