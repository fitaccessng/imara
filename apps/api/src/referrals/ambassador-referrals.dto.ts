import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const MAX_COMMISSION_NAIRA = 10_000_000;

export class UpdateAmbassadorProgramDto {
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_NAIRA)
  registrationRateNaira?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_NAIRA)
  activationRateNaira?: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  @Matches(/\{code\}/, { message: 'Referral link template must contain {code}' })
  linkTemplate?: string;
}

export class CreateAmbassadorDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_NAIRA)
  registrationRateNaira?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_NAIRA)
  activationRateNaira?: number;
}

export class UpdateAmbassadorDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @IsOptional()
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status?: 'ACTIVE' | 'SUSPENDED';

  @IsOptional()
  @IsBoolean()
  linkEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_NAIRA)
  registrationRateNaira?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_NAIRA)
  activationRateNaira?: number;
}

export class CreateAmbassadorAdjustmentDto {
  @IsInt()
  @Min(-MAX_COMMISSION_NAIRA)
  @Max(MAX_COMMISSION_NAIRA)
  amountNaira!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class ReviewAmbassadorReferralDto {
  @IsBoolean()
  riskCleared!: boolean;
}

export class ConfirmAmbassadorPayoutDto {
  @IsBoolean()
  confirmed!: boolean;

  @IsString()
  @MinLength(1)
  @MaxLength(160)
  transactionReference!: string;
}

export class SubmitAmbassadorApplicationDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;
}

export class ReviewAmbassadorApplicationDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
