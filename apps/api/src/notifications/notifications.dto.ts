import { IsEnum, IsString, MaxLength, MinLength } from 'class-validator';

export enum PushDevicePlatform {
  IOS = 'IOS',
  ANDROID = 'ANDROID',
  WEB = 'WEB',
}

export class RegisterPushDeviceDto {
  @IsEnum(PushDevicePlatform)
  platform!: PushDevicePlatform;

  @IsString()
  @MinLength(1)
  @MaxLength(16_384)
  token!: string;
}
