import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, BriefcaseBusiness, Check, Clock3, Copy, Gift, PartyPopper, Send, Users, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../lib/api";

interface ReferralSummary {
  active: boolean;
  referralCode: string;
  referralLink: string | null;
  verifiedReferrals: number;
  nextRewardAt: number;
  rewardedMilestones: number;
  bonusStorageBytes: string;
}

interface ReferralPromotion {
  enabled: boolean;
  title: string;
  message: string;
  instructions: string;
  updatedAt: string | null;
}

interface AmbassadorPromotion {
  enabled: boolean;
  updatedAt: string;
}

interface AmbassadorAccountStatus {
  application: {
    id: string;
    status: "PENDING" | "APPROVED" | "REJECTED";
    message: string | null;
    reviewNote: string | null;
    submittedAt: string;
    reviewedAt: string | null;
  } | null;
  ambassador: {
    id: string;
    name: string;
    referralCode: string;
    status: "ACTIVE" | "SUSPENDED";
    linkEnabled: boolean;
    referralLink: string | null;
    registrationRateNaira: string;
    activationRateNaira: string;
  } | null;
  personalReferralCode: string | null;
}

function useReferralSummary(enabled = true) {
  return useQuery({
    queryKey: ["referral-account"],
    queryFn: () => apiRequest<ReferralSummary>("/referrals/me"),
    enabled,
  });
}

function CopyReferralLink({ link, compact = false, inputId }: { link: string; compact?: boolean; inputId?: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  async function copyLink() {
    setCopied(false);
    setError("");
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setError("Could not copy automatically. Select and copy the link above.");
    }
  }

  return (
    <div className={`referral-copy-wrap${compact ? " is-compact" : ""}`}>
      <div className="referral-link-field">
        <input id={inputId} aria-label="Your personal referral link" value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
        <button type="button" onClick={() => void copyLink()} aria-label={copied ? "Referral link copied" : "Copy referral link"}>
          {copied ? <Check size={16} /> : <Copy size={16} />}
          <span>{copied ? "Copied" : "Copy link"}</span>
        </button>
      </div>
      {error && <p className="referral-copy-error" role="alert">{error}</p>}
      {copied && <p className="referral-copy-success" role="status">Referral link copied to clipboard.</p>}
    </div>
  );
}

function formatNaira(value: string) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(amount)
    : `₦${value}`;
}

export function ReferralSettingsCard() {
  const referral = useReferralSummary();

  if (referral.isPending) {
    return <section className="referral-settings-card"><span className="loader" />Loading your referral details…</section>;
  }
  if (referral.isError) {
    return (
      <section className="referral-settings-card referral-settings-error" role="alert">
        <Gift size={20} />
        <div><strong>Referral details couldn’t load</strong><p>{referral.error instanceof Error ? referral.error.message : "Please try again."}</p></div>
        <button type="button" onClick={() => void referral.refetch()}>Try again</button>
      </section>
    );
  }

  const data = referral.data;
  const referralsToNextReward = Math.max(0, data.nextRewardAt - data.verifiedReferrals);
  const progress = Math.max(0, 5 - referralsToNextReward);

  return (
    <section className="referral-settings-card">
      <div className="referral-settings-heading">
        <span className="referral-settings-icon"><Gift size={20} /></span>
        <div><span className="referral-kicker">GIVE A FRIEND MORE ROOM</span><h2>Share IMARA, earn storage</h2></div>
        <span className="referral-reward-chip">+1 GB <small>every 5</small></span>
      </div>
      <p className="referral-settings-intro">Invite friends with your personal link. When five people you invite verify their email, we add 1 GB to your storage. There’s no limit to the rewards you can earn.</p>

      <div className="referral-progress">
        <div className="referral-progress-label"><span><Users size={15} /> Verified referrals</span><strong>{data.verifiedReferrals}</strong></div>
        <div className="referral-progress-track" role="progressbar" aria-label="Progress toward your next storage reward" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={5}>
          <span style={{ width: `${(progress / 5) * 100}%` }} />
        </div>
        <p>{progress === 0 && data.verifiedReferrals > 0 ? "You’ve reached a reward milestone. Keep inviting friends for your next 1 GB." : `${referralsToNextReward} more verified ${referralsToNextReward === 1 ? "referral" : "referrals"} until your next 1 GB.`}</p>
      </div>

      <div className="referral-earned">
        <span><strong>{data.rewardedMilestones}</strong><small>rewards earned</small></span>
        <span className="referral-earned-divider" />
        <span><strong>{(Number(data.bonusStorageBytes) / (1024 ** 3)).toFixed(0)} GB</strong><small>bonus storage</small></span>
      </div>

      <div className="referral-share">
        <label htmlFor="account-referral-link">YOUR PERSONAL LINK</label>
        {data.referralLink
          ? <CopyReferralLink link={data.referralLink} inputId="account-referral-link" />
          : <p className="referral-copy-error" role="alert">Your referral link is not available right now.</p>}
      </div>
      <p className="referral-settings-footnote">Only new accounts that verify their email count toward your rewards.</p>
    </section>
  );
}

export function ReferralPromotionModal({ userId, suppressed = false }: { userId: string; suppressed?: boolean }) {
  const queryClient = useQueryClient();
  const promotion = useQuery({
    queryKey: ["referral-promotion"],
    queryFn: () => apiRequest<ReferralPromotion>("/referrals/promotion"),
    staleTime: 60_000,
  });
  const ambassadorPromotion = useQuery({
    queryKey: ["ambassador-promotion"],
    queryFn: () => apiRequest<AmbassadorPromotion>("/referrals/ambassador-promotion"),
    staleTime: 60_000,
  });
  const ambassadorStatus = useQuery({
    queryKey: ["ambassador-account"],
    queryFn: () => apiRequest<AmbassadorAccountStatus>("/referrals/ambassador/me"),
    refetchInterval: (query) => query.state.data?.application?.status === "PENDING" ? 30_000 : false,
    staleTime: 60_000,
  });
  const referral = useReferralSummary(promotion.data?.enabled === true);
  const version = `${promotion.data?.updatedAt ?? "referral-default"}:${ambassadorPromotion.data?.updatedAt ?? "ambassador-default"}`;
  const dismissalKey = `imara-referral-promo-dismissed:${userId}:${version}`;
  const [dismissed, setDismissed] = useState(false);
  const [dismissalLoaded, setDismissalLoaded] = useState(false);
  const [applicationOpen, setApplicationOpen] = useState(false);
  const [applicationMessage, setApplicationMessage] = useState("");
  const [approvalCheckedKey, setApprovalCheckedKey] = useState<string | null>(null);
  const [approvalDismissedKey, setApprovalDismissedKey] = useState<string | null>(null);
  const approvedApplication = ambassadorStatus.data?.application?.status === "APPROVED"
    ? ambassadorStatus.data.application
    : null;
  const approvalDismissalKey = approvedApplication
    ? `imara-ambassador-approved-dismissed:${userId}:${approvedApplication.id}:${approvedApplication.reviewedAt ?? ""}`
    : null;
  const dismiss = useCallback(() => {
    setDismissed(true);
    try {
      window.localStorage.setItem(dismissalKey, "true");
    } catch {
      // The dialog still closes for this visit if storage is unavailable.
    }
  }, [dismissalKey]);
  const dismissApproval = useCallback(() => {
    if (!approvalDismissalKey) return;
    setApprovalDismissedKey(approvalDismissalKey);
    try {
      window.localStorage.setItem(approvalDismissalKey, "true");
    } catch {
      // The dialog still closes for this visit if storage is unavailable.
    }
  }, [approvalDismissalKey]);

  useEffect(() => {
    if (!approvalDismissalKey) {
      setApprovalCheckedKey(null);
      setApprovalDismissedKey(null);
      return;
    }
    let alreadyDismissed = false;
    try {
      alreadyDismissed = window.localStorage.getItem(approvalDismissalKey) === "true";
    } catch {
      alreadyDismissed = false;
    }
    setApprovalDismissedKey(alreadyDismissed ? approvalDismissalKey : null);
    setApprovalCheckedKey(approvalDismissalKey);
  }, [approvalDismissalKey]);

  useEffect(() => {
    if ((!promotion.isSuccess && !promotion.isError) || (!ambassadorPromotion.isSuccess && !ambassadorPromotion.isError) || !userId) return;
    try {
      setDismissed(window.localStorage.getItem(dismissalKey) === "true");
    } catch {
      setDismissed(false);
    }
    setDismissalLoaded(true);
  }, [ambassadorPromotion.isError, ambassadorPromotion.isSuccess, dismissalKey, promotion.isError, promotion.isSuccess, userId]);

  useEffect(() => {
    if (dismissed || !dismissalLoaded) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [dismiss, dismissalLoaded, dismissed]);

  useEffect(() => {
    if (
      suppressed
      || !approvalDismissalKey
      || approvalCheckedKey !== approvalDismissalKey
      || approvalDismissedKey === approvalDismissalKey
    ) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissApproval();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [approvalCheckedKey, approvalDismissalKey, approvalDismissedKey, dismissApproval, suppressed]);

  const referralLink = promotion.data?.enabled ? referral.data?.referralLink : null;
  const showReferralCampaign = Boolean(promotion.data?.enabled && referralLink);
  const showAmbassadorCampaign = Boolean(
    ambassadorPromotion.data?.enabled && ambassadorStatus.data?.application?.status !== "APPROVED",
  );
  const ambassadorApplication = ambassadorStatus.data?.application;
  const ambassadorStatusReady = !showAmbassadorCampaign || ambassadorStatus.isSuccess || ambassadorStatus.isError;
  const applicationPending = ambassadorApplication?.status === "PENDING";
  const applicationRejected = ambassadorApplication?.status === "REJECTED";
  const apply = useMutation({
    mutationFn: () => apiRequest("/referrals/ambassador/apply", {
      method: "POST",
      body: JSON.stringify({ message: applicationMessage.trim() || undefined }),
    }),
    onSuccess: async () => {
      setApplicationOpen(false);
      setApplicationMessage("");
      await queryClient.invalidateQueries({ queryKey: ["ambassador-account"] });
    },
  });

  const approvedAmbassador = ambassadorStatus.data?.ambassador;
  const showApprovalCelebration = Boolean(
    !suppressed
    && approvalDismissalKey
    && approvalCheckedKey === approvalDismissalKey
    && approvalDismissedKey !== approvalDismissalKey,
  );
  if (showApprovalCelebration && approvedApplication) {
    return (
      <div className="referral-promo-backdrop ambassador-approved-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) dismissApproval(); }}>
        <section className="referral-promo-dialog ambassador-approved-dialog" role="dialog" aria-modal="true" aria-labelledby="ambassador-approved-title">
          <button className="referral-promo-close" type="button" aria-label="Close congratulations dialog" onClick={dismissApproval}><X size={19} /></button>
          <div className="ambassador-approved-mark" aria-hidden="true"><PartyPopper size={25} /></div>
          <span className="referral-kicker">IMARA AFFILIATE PROGRAMME</span>
          <h2 id="ambassador-approved-title">Congratulations{approvedAmbassador?.name ? `, ${approvedAmbassador.name}` : ""}!</h2>
          <p className="referral-promo-message">Your application is approved. Your affiliate profile is ready, and you can start sharing your personal referral link.</p>
          {approvedAmbassador?.referralLink ? (
            <div className="ambassador-approved-link">
              <label htmlFor="approved-ambassador-referral-link">YOUR PERSONAL REFERRAL LINK</label>
              <CopyReferralLink link={approvedAmbassador.referralLink} inputId="approved-ambassador-referral-link" />
            </div>
          ) : (
            <p className="ambassador-application-error" role="status">Your profile is approved, but the referral link is currently unavailable. Please contact IMARA support.</p>
          )}
          {approvedAmbassador && (
            <div className="ambassador-approved-rewards">
              <span><strong>{formatNaira(approvedAmbassador.registrationRateNaira)}</strong><small>when a referred user verifies their email</small></span>
              <span><strong>{formatNaira(approvedAmbassador.activationRateNaira)}</strong><small>after their first successful file upload</small></span>
            </div>
          )}
          <div className="ambassador-approved-rules">
            <strong>Partner rules</strong>
            <ul>
              <li>Share your unique link to attribute eligible new signups.</li>
              <li>Only genuine new users count; no self-referrals, duplicate accounts, or manipulated attribution.</li>
              <li>Registration rewards require email verification; activation rewards require a first successful upload.</li>
              <li>Referrals are reviewed for eligibility, and commissions must be approved before payout.</li>
            </ul>
          </div>
          <button className="ambassador-approved-continue" type="button" onClick={dismissApproval}>Let’s get started</button>
        </section>
      </div>
    );
  }

  if (
    suppressed
    || !dismissalLoaded
    || dismissed
    || !ambassadorStatusReady
    || (!showReferralCampaign && !showAmbassadorCampaign)
  ) return null;

  return (
    <div className="referral-promo-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) dismiss(); }}>
      <section className={`referral-promo-dialog${showAmbassadorCampaign ? " is-ambassador" : ""}`} role="dialog" aria-modal="true" aria-labelledby="referral-promo-title">
        <button className="referral-promo-close" type="button" aria-label="Close programme invitation" onClick={dismiss}><X size={19} /></button>
        {applicationOpen ? (
          <>
            <div className="referral-promo-art ambassador-promo-icon" aria-hidden="true"><span><BriefcaseBusiness size={24} /></span></div>
            <span className="referral-kicker">IMARA AFFILIATE PROGRAMME</span>
            <h2 id="referral-promo-title">Apply to join the partner network.</h2>
            <p className="referral-promo-message">Tell us a little about your audience or how you plan to introduce IMARA. Our team reviews every application before issuing a referral link.</p>
            <form className="ambassador-application-form" onSubmit={(event) => {
              event.preventDefault();
              apply.mutate();
            }}>
              <label htmlFor="ambassador-application-message">A note for our team <span>Optional</span></label>
              <textarea
                id="ambassador-application-message"
                maxLength={1000}
                rows={4}
                placeholder="Where do you plan to share IMARA?"
                value={applicationMessage}
                onChange={(event) => setApplicationMessage(event.target.value)}
              />
              {apply.isError && <p className="ambassador-application-error" role="alert">{apply.error instanceof Error ? apply.error.message : "Your application could not be submitted."}</p>}
              <button className="ambassador-application-submit" type="submit" disabled={apply.isPending}>
                <Send size={15} />{apply.isPending ? "Submitting…" : "Submit application"}
              </button>
            </form>
            <button className="ambassador-application-back" type="button" onClick={() => setApplicationOpen(false)}>Back to invitation</button>
          </>
        ) : showAmbassadorCampaign ? (
          <>
            <div className="referral-promo-art ambassador-promo-icon" aria-hidden="true"><span><BriefcaseBusiness size={24} /></span><i /><i /><i /></div>
            <span className="referral-kicker">IMARA AFFILIATE PROGRAMME</span>
            <h2 id="referral-promo-title">Grow with us. Earn for every introduction.</h2>
            <p className="referral-promo-message">Share IMARA with your community. Approved partners receive a personal referral link and earn configurable rewards for qualified signups and activations.</p>
            <div className="ambassador-promo-points">
              <span><i>01</i><span>Your own trackable referral link</span></span>
              <span><i>02</i><span>Rewards for eligible registrations and first uploads</span></span>
              <span><i>03</i><span>Applications reviewed by the IMARA team</span></span>
            </div>
            {ambassadorStatus.isError ? (
              <p className="ambassador-application-error" role="alert">Your application status could not be checked. Try again later.</p>
            ) : applicationPending ? (
              <p className="ambassador-application-status is-pending"><Clock3 size={15} /> Your application is under review.</p>
            ) : ambassadorApplication?.status === "APPROVED" ? (
              <p className={`ambassador-application-status${ambassadorStatus.data?.ambassador?.status === "SUSPENDED" ? " is-rejected" : ""}`}>
                {ambassadorStatus.data?.ambassador?.status === "SUSPENDED" ? <Clock3 size={15} /> : <BadgeCheck size={15} />}
                {ambassadorStatus.data?.ambassador?.status === "SUSPENDED" ? "Your affiliate profile is currently paused." : "You’re an approved partner. Your referral link is in Profile settings."}
              </p>
            ) : (
              <>
                {applicationRejected && <p className="ambassador-application-status is-rejected">Your last application wasn’t approved. You can apply again.</p>}
                <button className="ambassador-apply-button ambassador-promo-apply" type="button" onClick={() => setApplicationOpen(true)}>
                  {applicationRejected ? "Apply again" : "Apply to become a partner"} <Send size={15} />
                </button>
              </>
            )}
            {showReferralCampaign && referralLink && (
              <div className="referral-promo-secondary">
                <strong>Not ready to apply?</strong>
                <span>Invite friends and earn extra storage with your personal link.</span>
                <CopyReferralLink link={referralLink} compact />
              </div>
            )}
          </>
        ) : (
          <>
            <div className="referral-promo-art" aria-hidden="true"><span>{showReferralCampaign ? <Gift size={25} /> : <BriefcaseBusiness size={24} />}</span><i /><i /><i /></div>
            <span className="referral-kicker">{showReferralCampaign ? "A LITTLE MORE ROOM TO GROW" : "PARTNER WITH IMARA"}</span>
            <h2 id="referral-promo-title">{showReferralCampaign ? promotion.data?.title : "Grow with IMARA as a brand ambassador."}</h2>
            {showReferralCampaign && (
              <>
                <p className="referral-promo-message">{promotion.data?.message}</p>
                <div className="referral-promo-steps">
                  <span className="referral-step-number">01</span>
                  <p>{promotion.data?.instructions}</p>
                </div>
                {referralLink && <CopyReferralLink link={referralLink} />}
                <div className="referral-promo-reward"><Gift size={15} /><span><strong>1 GB extra storage</strong> for every 5 friends who verify</span></div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}

export function AmbassadorAccountCard() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["ambassador-account"],
    queryFn: () => apiRequest<AmbassadorAccountStatus>("/referrals/ambassador/me"),
    staleTime: 60_000,
  });

  if (status.isPending) return null;
  if (status.isError) {
    return (
      <section className="ambassador-account-card referral-settings-error" role="alert">
        <BriefcaseBusiness size={20} />
        <div><strong>Ambassador details couldn’t load</strong><p>{status.error instanceof Error ? status.error.message : "Please try again."}</p></div>
        <button type="button" onClick={() => void status.refetch()}>Try again</button>
      </section>
    );
  }
  if (!status.data?.application && !status.data?.ambassador) return null;
  const application = status.data.application;
  const ambassador = status.data.ambassador;
  const resubmit = useMutation({
    mutationFn: () => apiRequest("/referrals/ambassador/apply", {
      method: "POST",
      body: JSON.stringify({}),
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ambassador-account"] }),
  });

  return (
    <section className="ambassador-account-card">
      <div className="ambassador-account-heading">
        <span><BriefcaseBusiness size={19} /></span>
        <div><small>BRAND AMBASSADOR</small><h2>{ambassador ? "Your ambassador profile" : "Your application"}</h2></div>
      </div>
      {ambassador ? (
        ambassador.status === "SUSPENDED" ? (
          <p>Your ambassador profile is paused. Contact the IMARA team if you have questions.</p>
        ) : ambassador.referralLink ? (
          <>
            <p>Your ambassador profile is active. Share this link with your community to introduce them to IMARA.</p>
            <div className="ambassador-account-referral">
              <label htmlFor="account-ambassador-referral-link">YOUR PERSONAL AFFILIATE LINK</label>
              <CopyReferralLink link={ambassador.referralLink} inputId="account-ambassador-referral-link" />
            </div>
          </>
        ) : <p>Your ambassador referral link is currently disabled. Contact the IMARA team for details.</p>
      ) : application?.status === "PENDING" ? (
        <p className="ambassador-account-status"><Clock3 size={15} /> Your application is being reviewed. We’ll update your profile when a decision is made.</p>
      ) : application?.status === "REJECTED" ? (
        <div>
          <p className="ambassador-account-status is-rejected">Your application wasn’t approved.{application.reviewNote ? ` ${application.reviewNote}` : ""} You may submit a new application.</p>
          <button className="ambassador-apply-button ambassador-resubmit-button" type="button" disabled={resubmit.isPending} onClick={() => resubmit.mutate()}>
            {resubmit.isPending ? "Submitting…" : "Apply again"} <Send size={14} />
          </button>
          {resubmit.isError && <p className="ambassador-application-error" role="alert">{resubmit.error instanceof Error ? resubmit.error.message : "Your application could not be submitted."}</p>}
        </div>
      ) : null}
    </section>
  );
}
