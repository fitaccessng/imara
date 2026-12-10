import { IsString, Length, Matches } from 'class-validator';

export class ScannerAnalyzeDto {
  @IsString()
  @Length(1, 20_000)
  @Matches(/\S/)
  text!: string;
}
