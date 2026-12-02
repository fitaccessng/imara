import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { AmbassadorReferralsService } from './ambassador-referrals.service';
import { SubmitAmbassadorApplicationDto } from './ambassador-referrals.dto';
import { ReferralsService } from './referrals.service';

@Controller('referrals')
export class ReferralsController {
  constructor(
    private readonly referrals: ReferralsService,
    private readonly ambassadors: AmbassadorReferralsService,
  ) {}

  @Get('me')
  @UseGuards(SessionGuard)
  summary(@Req() request: AuthenticatedRequest) {
    return this.referrals.summary(request.auth.userId);
  }

  @Get('promotion')
  promotion() {
    return this.referrals.promotion();
  }

  @Get('ambassador-promotion')
  ambassadorPromotion() {
    return this.ambassadors.getPublicPromotion();
  }

  @Get('ambassador/me')
  @UseGuards(SessionGuard)
  ambassadorStatus(@Req() request: AuthenticatedRequest) {
    return this.ambassadors.applicantStatus(request.auth.userId);
  }

  @Post('ambassador/apply')
  @UseGuards(SessionGuard)
  applyForAmbassadorship(
    @Req() request: AuthenticatedRequest,
    @Body() dto: SubmitAmbassadorApplicationDto,
  ) {
    return this.ambassadors.submitApplication(request.auth.userId, dto, request);
  }
}
