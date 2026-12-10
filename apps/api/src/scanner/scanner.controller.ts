import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { SessionGuard } from '../auth/session.guard';
import { ScannerAnalyzeDto } from './scanner.dto';
import { ScannerService } from './scanner.service';

@Controller('scanner')
@UseGuards(SessionGuard)
export class ScannerController {
  constructor(private readonly scanner: ScannerService) {}

  @Post('analyze')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  analyze(@Body() dto: ScannerAnalyzeDto) {
    return this.scanner.analyze(dto.text);
  }
}
