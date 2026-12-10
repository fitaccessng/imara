import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BadgeCheck,
  Banknote,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  ExternalLink,
  Link2Off,
  Mail,
  Plus,
  Save,
  ShieldAlert,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../../lib/api";
import {
  AdminManagementError,
  AdminManagementHeader,
  AdminManagementLoading,
  AdminManagementPagination,
  adminDate,
} from "./AdminManagementCommon";

interface AmbassadorProgram {
  active: boolean;
  registrationRateNaira: string;
  activationRateNaira: string;
  linkTemplate: string;
  updatedAt: string;
}

interface ProgramSummary {
  totalInfluencers: number;
  totalReferralRegistrations: number;
  activatedUsers: number;
  pendingCommissionsNaira: string;
  approvedCommissionsNaira: string;
  totalPayoutsNaira: string;
  conversionRate: number;
  payouts: AmbassadorPayout[];
}

interface UpdateProgramPayload {
  active: boolean;
  registrationRateNaira: number;
  activationRateNaira: number;
  linkTemplate: string;
}

interface Ambassador {
  id: string;
  name: string;
  email: string;
  referralCode: string;
  status: "ACTIVE" | "SUSPENDED";
  linkEnabled: boolean;
  registrationRateNaira: string;
  activationRateNaira: string;
  registrations: number;
  activatedUsers: number;
  pendingCommissionNaira: string;
  approvedCommissionNaira: string;
  createdAt: string;
  updatedAt: string;
}

interface AmbassadorReferral {
  id: string;
  referralCode: string;
  createdAt: string;
  activatedAt: string | null;
  suspicious: boolean;
  riskReasons: string[];
  riskCleared: boolean;
  riskReviewedAt: string | null;
  referredUser: {
    id: string;
    name: string;
    email: string;
    emailVerifiedAt: string | null;
    createdAt: string;
  };
  commissions: Array<{ type: string; amountNaira: string; status: string }>;
}

interface AmbassadorPayout {
  id: string;
  ambassadorId: string;
  amountNaira: string;
  status: "PENDING" | "APPROVED" | "PAID" | "REJECTED";
  transactionReference: string | null;
  createdAt: string;
  ambassador: { id: string; name: string; email: string; referralCode: string };
}

interface AmbassadorApplication {
  id: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  message: string | null;
  submittedAt: string;
  applicant: { id: string; name: string; email: string; emailVerifiedAt: string | null };
}

interface PageResult<T> {
  items: T[];
  page: { page: number; pageSize: number; totalItems: number; totalPages: number };
}

interface ProfileForm {
  name: string;
  email: string;
  registrationRateNaira: string;
  activationRateNaira: string;
}

const blankProfile: ProfileForm = {
  name: "",
  email: "",
  registrationRateNaira: "0",
  activationRateNaira: "0",
};

function naira(value: string) {
  if (!/^-?\d+$/.test(value)) return `₦${value}`;
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(BigInt(value));
}

function toProfile(ambassador: Ambassador): ProfileForm {
  return {
    name: ambassador.name,
    email: ambassador.email,
    registrationRateNaira: ambassador.registrationRateNaira,
    activationRateNaira: ambassador.activationRateNaira,
  };
}

export function AmbassadorProgramPage() {
  const queryClient = useQueryClient();
  const [programValues, setProgramValues] = useState<AmbassadorProgram>({
    active: false,
    registrationRateNaira: "0",
    activationRateNaira: "0",
    linkTemplate: "https://www.useimara.space/register?ref={code}",
    updatedAt: "",
  });
  const [profileValues, setProfileValues] = useState<ProfileForm>(blankProfile);
  const [editing, setEditing] = useState<Ambassador | null>(null);
  const [creating, setCreating] = useState(false);
  const [adjusting, setAdjusting] = useState<Ambassador | null>(null);
  const [adjustmentAmount, setAdjustmentAmount] = useState("");
  const [adjustmentReason, setAdjustmentReason] = useState("");
  const [selectedHistory, setSelectedHistory] = useState<Ambassador | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [page, setPage] = useState(1);
  const [applicationPage, setApplicationPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [transactionReferences, setTransactionReferences] = useState<Record<string, string>>({});
  const [transferConfirmations, setTransferConfirmations] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timeout);
  }, [search]);

  const programQuery = useQuery({
    queryKey: ["admin-ambassador-program"],
    queryFn: () => apiRequest<AmbassadorProgram>("/admin/ambassador-program"),
  });
  const summaryQuery = useQuery({
    queryKey: ["admin-ambassador-summary"],
    queryFn: () => apiRequest<ProgramSummary>("/admin/ambassador-program/summary"),
  });
  const ambassadorsQuery = useQuery({
    queryKey: ["admin-ambassadors", page, debouncedSearch],
    queryFn: () => apiRequest<PageResult<Ambassador>>(
      `/admin/ambassadors?page=${page}&pageSize=20&q=${encodeURIComponent(debouncedSearch)}`,
    ),
  });
  const applicationsQuery = useQuery({
    queryKey: ["admin-ambassador-applications", applicationPage],
    queryFn: () => apiRequest<PageResult<AmbassadorApplication>>(
      `/admin/ambassador-applications?page=${applicationPage}&pageSize=10&q=PENDING`,
    ),
  });
  const historyQuery = useQuery({
    queryKey: ["admin-ambassador-history", selectedHistory?.id, historyPage],
    queryFn: () => apiRequest<PageResult<AmbassadorReferral>>(
      `/admin/ambassadors/${selectedHistory!.id}/referrals?page=${historyPage}&pageSize=10`,
    ),
    enabled: Boolean(selectedHistory),
  });

  useEffect(() => {
    if (programQuery.data) setProgramValues(programQuery.data);
  }, [programQuery.data]);

  async function refreshProgramData() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin-ambassador-program"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-ambassador-summary"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-ambassadors"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-ambassador-applications"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-ambassador-history"] }),
    ]);
  }

  const programMutation = useMutation({
    mutationFn: (body: UpdateProgramPayload) =>
      apiRequest<AmbassadorProgram>("/admin/ambassador-program", {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    onSuccess: async (program) => {
      setProgramValues(program);
      setNotice("Ambassador programme settings saved.");
      await refreshProgramData();
    },
  });
  const programVisibilityMutation = useMutation({
    mutationFn: (active: boolean) =>
      apiRequest<AmbassadorProgram>("/admin/ambassador-program", {
        method: "PATCH",
        body: JSON.stringify({ active }),
      }),
    onSuccess: async (program) => {
      setProgramValues((current) => ({
        ...current,
        active: program.active,
        updatedAt: program.updatedAt,
      }));
      setNotice(`Affiliate signup pop-up ${program.active ? "published" : "taken down"}.`);
      await queryClient.invalidateQueries({ queryKey: ["ambassador-promotion"] });
    },
  });
  const profileMutation = useMutation({
    mutationFn: async () => {
      const body = {
        name: profileValues.name.trim(),
        email: profileValues.email.trim(),
        registrationRateNaira: Number(profileValues.registrationRateNaira),
        activationRateNaira: Number(profileValues.activationRateNaira),
      };
      return editing
        ? apiRequest<Ambassador>(`/admin/ambassadors/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        })
        : apiRequest<Ambassador>("/admin/ambassadors", {
          method: "POST",
          body: JSON.stringify(body),
        });
    },
    onSuccess: async (ambassador) => {
      setEditing(null);
      setCreating(false);
      setNotice(`${ambassador.name}’s profile saved.`);
      await refreshProgramData();
    },
  });
  const actionMutation = useMutation({
    mutationFn: ({ path, method = "POST", body }: {
      path: string;
      method?: "POST" | "PATCH";
      body?: Record<string, unknown>;
    }) => apiRequest<{ notificationEmailSent?: boolean }>(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
    onSuccess: async (result, variables) => {
      const approvalReview = variables.path.startsWith("/admin/ambassador-applications/")
        && variables.body?.decision === "APPROVED";
      const resendApprovalEmail = variables.path.endsWith('/resend-approval-email');
      setNotice(resendApprovalEmail
        ? "Affiliate approval email resent with referral link and instructions."
        : approvalReview
          ? result.notificationEmailSent === false
            ? "Application approved, but the congratulations email could not be sent."
            : "Application approved and congratulations email sent."
          : "The ambassador programme was updated.");
      await refreshProgramData();
    },
  });
  const adjustmentMutation = useMutation({
    mutationFn: (ambassador: Ambassador) => apiRequest(
      `/admin/ambassadors/${ambassador.id}/commissions/adjust`,
      {
        method: "POST",
        body: JSON.stringify({
          amountNaira: Number(adjustmentAmount),
          reason: adjustmentReason.trim(),
        }),
      },
    ),
    onSuccess: async () => {
      setAdjusting(null);
      setAdjustmentAmount("");
      setAdjustmentReason("");
      setNotice("Manual commission adjustment added to the pending ledger.");
      await refreshProgramData();
    },
  });

  if (programQuery.isPending || summaryQuery.isPending || ambassadorsQuery.isPending) {
    return <AdminManagementLoading label="Loading ambassador programme…" />;
  }
  if (programQuery.isError) {
    return <AdminManagementError title="Ambassador programme could not load" error={programQuery.error} retry={() => void programQuery.refetch()} />;
  }
  if (summaryQuery.isError) {
    return <AdminManagementError title="Ambassador totals could not load" error={summaryQuery.error} retry={() => void summaryQuery.refetch()} />;
  }
  if (ambassadorsQuery.isError) {
    return <AdminManagementError title="Influencer directory could not load" error={ambassadorsQuery.error} retry={() => void ambassadorsQuery.refetch()} />;
  }
  const summary = summaryQuery.data;
  const directory = ambassadorsQuery.data;
  const history = historyQuery.data;
  const applications = applicationsQuery.data;
  const mutationError = profileMutation.error ?? actionMutation.error ?? adjustmentMutation.error ?? programMutation.error;

  function startCreate() {
    setEditing(null);
    setProfileValues({
      ...blankProfile,
      registrationRateNaira: programValues.registrationRateNaira,
      activationRateNaira: programValues.activationRateNaira,
    });
    setCreating(true);
  }

  function startEdit(ambassador: Ambassador) {
    setEditing(ambassador);
    setProfileValues(toProfile(ambassador));
    setCreating(false);
  }

  function submitProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    profileMutation.mutate();
  }

  function submitProgram(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice("");
    programMutation.mutate({
      active: programValues.active,
      registrationRateNaira: Number(programValues.registrationRateNaira),
      activationRateNaira: Number(programValues.activationRateNaira),
      linkTemplate: programValues.linkTemplate.trim(),
    });
  }

  function submitAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (adjusting) adjustmentMutation.mutate(adjusting);
  }

  return (
    <div className="admin-page-content ambassador-page">
      <AdminManagementHeader
        eyebrow="GROWTH & FINANCE"
        title="Ambassador programme"
        description="Manage influencer referrals, verified activations, commission approvals and confirmed payouts."
      />

      <section className="ambassador-hero">
        <div className="ambassador-hero-copy">
          <span className="admin-eyebrow">REFERRAL NETWORK</span>
          <h2>Turn trusted voices into measurable growth.</h2>
          <p>Registrations are attributed once at signup. An activation is recorded only after the API finalises a successful file upload.</p>
        </div>
        <div className="ambassador-hero-actions">
          <div className={`ambassador-live-state ${programValues.active ? "is-live" : ""}`}>
            <span />
            {programValues.active ? "Signup pop-up live" : "Signup pop-up hidden"}
          </div>
          <button
            className={`admin-button ${programValues.active ? "admin-button-secondary" : "admin-button-primary"}`}
            type="button"
            disabled={programVisibilityMutation.isPending || programQuery.isPending}
            onClick={() => programVisibilityMutation.mutate(!programValues.active)}
          >
            {programVisibilityMutation.isPending
              ? "Updating…"
              : programValues.active ? "Take down pop-up" : "Publish signup pop-up"}
          </button>
          {programVisibilityMutation.isError && (
            <p className="admin-form-error" role="alert">
              {programVisibilityMutation.error instanceof Error
                ? programVisibilityMutation.error.message
                : "The pop-up visibility could not be updated."}
            </p>
          )}
        </div>
      </section>

      <section className="ambassador-metrics" aria-label="Ambassador programme totals">
        <Metric icon={Users} label="Total influencers" value={summary.totalInfluencers.toLocaleString()} />
        <Metric icon={ClipboardList} label="Referral registrations" value={summary.totalReferralRegistrations.toLocaleString()} />
        <Metric icon={BadgeCheck} label="Activated users" value={summary.activatedUsers.toLocaleString()} />
        <Metric icon={Wallet} label="Pending commissions" value={naira(summary.pendingCommissionsNaira)} accent="amber" />
        <Metric icon={Banknote} label="Approved commissions" value={naira(summary.approvedCommissionsNaira)} />
        <Metric icon={Banknote} label="Total payouts" value={naira(summary.totalPayoutsNaira)} />
        <Metric icon={ExternalLink} label="Referral conversion" value={`${summary.conversionRate.toFixed(1)}%`} accent="blue" />
      </section>

      <form className="admin-panel ambassador-config" onSubmit={submitProgram}>
        <div className="admin-panel-heading">
          <div><span className="admin-eyebrow">AFFILIATE SIGNUP</span><h2>Publish the application pop-up</h2></div>
          <label className="ambassador-switch">
            <input
              type="checkbox"
              checked={programValues.active}
              onChange={(event) => setProgramValues((current) => ({ ...current, active: event.target.checked }))}
            />
            <span>{programValues.active ? "Published" : "Taken down"}</span>
          </label>
        </div>
        <p className="ambassador-config-intro">Control whether signed-in members see the affiliate signup invitation. Save your changes to publish it or take it down.</p>
        <div className="ambassador-config-grid">
          <label className="referral-admin-field">
            <span>Registration reward (₦)</span>
            <input
              type="number"
              min="0"
              max="10000000"
              step="1"
              required
              value={programValues.registrationRateNaira}
              onChange={(event) => setProgramValues((current) => ({ ...current, registrationRateNaira: event.target.value }))}
            />
            <small>Earned once the referred account is registered; approval waits for email verification.</small>
          </label>
          <label className="referral-admin-field">
            <span>First upload reward (₦)</span>
            <input
              type="number"
              min="0"
              max="10000000"
              step="1"
              required
              value={programValues.activationRateNaira}
              onChange={(event) => setProgramValues((current) => ({ ...current, activationRateNaira: event.target.value }))}
            />
            <small>Triggered once by the first completed personal file upload.</small>
          </label>
          <label className="referral-admin-field ambassador-link-template">
            <span>Referral link template</span>
            <input
              value={programValues.linkTemplate}
              maxLength={500}
              required
              spellCheck={false}
              onChange={(event) => setProgramValues((current) => ({ ...current, linkTemplate: event.target.value }))}
            />
            <small>Use {"{code}"} where the ambassador’s unique code belongs.</small>
          </label>
        </div>
        <div className="ambassador-config-footer">
          <span>Taking the invitation down also pauses new affiliate referral attribution. Existing rewards are preserved.</span>
          <button className="admin-button admin-button-primary" type="submit" disabled={programMutation.isPending}>
            <Save size={14} />{programMutation.isPending ? "Saving…" : programValues.active ? "Save & publish" : "Save & take down"}
          </button>
        </div>
      </form>

      <section className="admin-panel ambassador-promo-preview">
        <div className="admin-panel-heading">
          <div><span className="admin-eyebrow">MEMBER POP-UP PREVIEW</span><h2>Affiliate signup invitation</h2></div>
          <span className={`ambassador-live-state ${programValues.active ? "is-live" : ""}`}>
            <span />{programValues.active ? "Visible to members" : "Not published"}
          </span>
        </div>
        <div className="ambassador-preview-stage">
          <article className="ambassador-preview-card">
            <span className="ambassador-preview-close" aria-hidden="true"><X size={14} /></span>
            <span className="ambassador-preview-mark"><BriefcaseBusiness size={19} /></span>
            <span className="admin-eyebrow">IMARA AFFILIATE PROGRAMME</span>
            <h3>Grow with us. Earn for every introduction.</h3>
            <p>Share IMARA with your community. Approved partners receive a personal referral link and earn configurable rewards for qualified signups and activations.</p>
            <div className="ambassador-preview-perks">
              <span><i>01</i>Your own trackable referral link</span>
              <span><i>02</i>Rewards for eligible registrations and first uploads</span>
              <span><i>03</i>Applications reviewed by the IMARA team</span>
            </div>
            <span className="ambassador-preview-cta">Apply to become a partner <ExternalLink size={13} /></span>
          </article>
        </div>
        <p className="ambassador-preview-note">Preview only. The invitation appears to eligible signed-in members while the programme is published.</p>
      </section>

      <section className="admin-panel ambassador-applications">
        <div className="admin-panel-heading">
          <div><span className="admin-eyebrow">APPLICATION REVIEW</span><h2>Brand ambassador applications</h2></div>
          <span className="admin-readonly-chip"><ClipboardList size={13} /> {applications?.page.totalItems ?? 0} pending</span>
        </div>
        {applicationsQuery.isPending ? (
          <AdminManagementLoading label="Loading ambassador applications…" />
        ) : applicationsQuery.isError ? (
          <AdminManagementError title="Applications could not load" error={applicationsQuery.error} retry={() => void applicationsQuery.refetch()} />
        ) : !applications ? (
          <AdminManagementLoading label="Loading ambassador applications…" />
        ) : applications.items.length === 0 ? (
          <div className="admin-empty-state"><Users size={20} /><strong>No pending applications</strong><span>New brand ambassador applications will appear here.</span></div>
        ) : (
          <>
            <div className="admin-table-wrap">
              <table className="admin-table ambassador-applications-table">
                <thead><tr><th>Applicant</th><th>Submitted</th><th>About their audience</th><th>Action</th></tr></thead>
                <tbody>
                  {applications.items.map((application) => (
                    <tr key={application.id}>
                      <td>
                        <strong>{application.applicant.name}</strong>
                        <small>{application.applicant.email}</small>
                        <small>{application.applicant.emailVerifiedAt ? "Email verified" : "Email not verified"}</small>
                      </td>
                      <td>{adminDate(application.submittedAt)}</td>
                      <td className="ambassador-application-message">{application.message || "No note provided."}</td>
                      <td>
                        <div className="ambassador-row-actions">
                          <button
                            type="button"
                            disabled={actionMutation.isPending || !application.applicant.emailVerifiedAt}
                            title={!application.applicant.emailVerifiedAt ? "Applicant must verify their email before approval" : "Approve application and create an ambassador profile"}
                            onClick={() => actionMutation.mutate({
                              path: `/admin/ambassador-applications/${application.id}/review`,
                              body: { decision: "APPROVED" },
                            })}
                          >
                            <Check size={14} /> Approve
                          </button>
                          <button
                            type="button"
                            disabled={actionMutation.isPending}
                            onClick={() => actionMutation.mutate({
                              path: `/admin/ambassador-applications/${application.id}/review`,
                              body: { decision: "REJECTED" },
                            })}
                          >
                            <X size={14} /> Reject
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <AdminManagementPagination page={applications.page} onChange={setApplicationPage} />
          </>
        )}
      </section>

      <section className="admin-panel ambassador-directory">
        <div className="admin-panel-heading">
          <div><span className="admin-eyebrow">INFLUENCERS</span><h2>Ambassador directory</h2></div>
          <button className="admin-button admin-button-primary" type="button" onClick={startCreate}><Plus size={14} /> Create influencer</button>
        </div>
        <div className="ambassador-directory-tools">
          <label>
            <span className="sr-only">Search influencers</span>
            <input
              value={search}
              placeholder="Search name, email or referral code"
              onChange={(event) => { setSearch(event.target.value); setPage(1); }}
            />
          </label>
          <span>{directory.page.totalItems} total</span>
        </div>
        {directory.items.length === 0 ? (
          <div className="admin-empty-state"><Users size={20} /><strong>No influencers yet</strong><span>Create an influencer to issue a unique referral link.</span></div>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table ambassador-table">
              <thead><tr><th>Influencer</th><th>Referral code</th><th>Registrations</th><th>Activated</th><th>Pending</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {directory.items.map((ambassador) => (
                  <tr key={ambassador.id}>
                    <td><strong>{ambassador.name}</strong><small>{ambassador.email}</small></td>
                    <td>
                      <code>{ambassador.referralCode}</code>
                      <small className="ambassador-table-link">
                        <a
                          href={programValues.linkTemplate.replace("{code}", ambassador.referralCode)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {programValues.linkTemplate.replace("{code}", ambassador.referralCode)}
                        </a>
                      </small>
                    </td>
                    <td>{ambassador.registrations.toLocaleString()}</td>
                    <td>{ambassador.activatedUsers.toLocaleString()}</td>
                    <td>{naira(ambassador.pendingCommissionNaira)}</td>
                    <td><span className={`ambassador-status ${ambassador.status === "ACTIVE" ? "is-active" : "is-suspended"}`}>{ambassador.status === "ACTIVE" ? "Active" : "Suspended"}</span></td>
                    <td>
                      <div className="ambassador-row-actions">
                        <button type="button" onClick={() => startEdit(ambassador)}>Edit</button>
                        <button
                          type="button"
                          disabled={actionMutation.isPending}
                          onClick={() => actionMutation.mutate({
                            path: `/admin/ambassadors/${ambassador.id}/resend-approval-email`,
                          })}
                        >
                          <Mail size={14} /> Resend approval email
                        </button>
                        <button type="button" onClick={() => { setSelectedHistory(ambassador); setHistoryPage(1); }}>History</button>
                        <button
                          type="button"
                          title={ambassador.linkEnabled ? "Disable referral link" : "Enable referral link"}
                          onClick={() => actionMutation.mutate({
                            path: `/admin/ambassadors/${ambassador.id}`,
                            method: "PATCH",
                            body: { linkEnabled: !ambassador.linkEnabled },
                          })}
                        >
                          {ambassador.linkEnabled ? <Link2Off size={14} /> : <ExternalLink size={14} />}
                          {ambassador.linkEnabled ? "Disable link" : "Enable link"}
                        </button>
                        <button
                          type="button"
                          onClick={() => actionMutation.mutate({
                            path: `/admin/ambassadors/${ambassador.id}`,
                            method: "PATCH",
                            body: { status: ambassador.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE" },
                          })}
                        >
                          {ambassador.status === "ACTIVE" ? "Suspend" : "Reactivate"}
                        </button>
                        <button type="button" onClick={() => { setAdjusting(ambassador); setAdjustmentAmount(""); setAdjustmentReason(""); }}>Adjust</button>
                        <button
                          type="button"
                          disabled={actionMutation.isPending || BigInt(ambassador.pendingCommissionNaira) === 0n}
                          onClick={() => actionMutation.mutate({ path: `/admin/ambassadors/${ambassador.id}/commissions/approve` })}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={actionMutation.isPending || BigInt(ambassador.approvedCommissionNaira) <= 0n}
                          onClick={() => actionMutation.mutate({ path: `/admin/ambassadors/${ambassador.id}/payouts` })}
                        >
                          Create payout
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <AdminManagementPagination page={directory.page} onChange={setPage} />
      </section>

      <section className="admin-panel ambassador-payouts">
        <div className="admin-panel-heading">
          <div><span className="admin-eyebrow">SETTLEMENTS</span><h2>Recent payouts</h2></div>
          <span className="admin-readonly-chip"><ShieldAlert size={13} /> Confirm only after transfer</span>
        </div>
        {summary.payouts.length === 0 ? (
          <p className="ambassador-payout-empty">No payouts have been created yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Influencer</th><th>Amount</th><th>Created</th><th>Reference</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {summary.payouts.map((payout) => (
                  <tr key={payout.id}>
                    <td><strong>{payout.ambassador.name}</strong><small>{payout.ambassador.email}</small></td>
                    <td>{naira(payout.amountNaira)}</td>
                    <td>{adminDate(payout.createdAt)}</td>
                    <td>{payout.transactionReference || "—"}</td>
                    <td><span className={`ambassador-status is-${payout.status.toLowerCase()}`}>{payout.status}</span></td>
                    <td>
                      {payout.status === "PENDING" && (
                        <button className="ambassador-text-action" type="button" onClick={() => actionMutation.mutate({ path: `/admin/ambassador-payouts/${payout.id}/approve` })}>Approve payout</button>
                      )}
                      {payout.status === "APPROVED" && (
                        <form className="ambassador-confirm-form" onSubmit={(event) => {
                          event.preventDefault();
                          const transactionReference = transactionReferences[payout.id]?.trim();
                          if (transactionReference) actionMutation.mutate({
                            path: `/admin/ambassador-payouts/${payout.id}/confirm`,
                            body: { transactionReference, confirmed: true },
                          });
                        }}>
                          <input
                            aria-label="Confirmed bank transfer reference"
                            placeholder="Transfer reference"
                            value={transactionReferences[payout.id] ?? ""}
                            onChange={(event) => setTransactionReferences((current) => ({ ...current, [payout.id]: event.target.value }))}
                            required
                            maxLength={160}
                          />
                          <label className="ambassador-confirm-check">
                            <input
                              type="checkbox"
                              checked={transferConfirmations[payout.id] ?? false}
                              onChange={(event) => setTransferConfirmations((current) => ({ ...current, [payout.id]: event.target.checked }))}
                              required
                            />
                            Transfer completed
                          </label>
                          <button type="submit" disabled={actionMutation.isPending}>Confirm transfer</button>
                        </form>
                      )}
                      {payout.status === "PAID" && <span className="ambassador-paid-note"><Check size={13} /> Paid</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {(notice || mutationError || historyQuery.isError) && (
        <p className={mutationError || historyQuery.isError ? "admin-form-error" : "admin-form-success"} role={mutationError || historyQuery.isError ? "alert" : "status"}>
          {mutationError
            ? mutationError instanceof Error ? mutationError.message : "The change could not be saved."
            : historyQuery.isError
              ? historyQuery.error instanceof Error ? historyQuery.error.message : "Referral history could not be loaded."
              : <><Check size={14} />{notice}</>}
        </p>
      )}

      {(creating || editing) && (
        <div className="ambassador-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) { setCreating(false); setEditing(null); }
        }}>
          <form className="admin-panel ambassador-modal" role="dialog" aria-modal="true" aria-labelledby="ambassador-profile-title" onSubmit={submitProfile}>
            <div className="admin-panel-heading">
              <div><span className="admin-eyebrow">{editing ? "PROFILE SETTINGS" : "NEW PARTNER"}</span><h2 id="ambassador-profile-title">{editing ? "Edit influencer" : "Create influencer"}</h2></div>
              <button type="button" className="ambassador-icon-button" onClick={() => { setCreating(false); setEditing(null); }} aria-label="Close dialog"><X size={17} /></button>
            </div>
            <label className="referral-admin-field"><span>Name</span><input value={profileValues.name} maxLength={120} required onChange={(event) => setProfileValues((current) => ({ ...current, name: event.target.value }))} /></label>
            <label className="referral-admin-field"><span>Email</span><input type="email" value={profileValues.email} maxLength={320} required onChange={(event) => setProfileValues((current) => ({ ...current, email: event.target.value }))} /></label>
            <div className="ambassador-config-grid">
              <label className="referral-admin-field"><span>Registration reward (₦)</span><input type="number" min="0" max="10000000" step="1" required value={profileValues.registrationRateNaira} onChange={(event) => setProfileValues((current) => ({ ...current, registrationRateNaira: event.target.value }))} /></label>
              <label className="referral-admin-field"><span>First upload reward (₦)</span><input type="number" min="0" max="10000000" step="1" required value={profileValues.activationRateNaira} onChange={(event) => setProfileValues((current) => ({ ...current, activationRateNaira: event.target.value }))} /></label>
            </div>
            <p className="ambassador-modal-footnote">Changing rates affects referrals created from this point forward.</p>
            <div className="admin-form-actions">
              <button className="admin-button admin-button-secondary" type="button" onClick={() => { setCreating(false); setEditing(null); }}>Cancel</button>
              <button className="admin-button admin-button-primary" type="submit" disabled={profileMutation.isPending}><Save size={14} />{profileMutation.isPending ? "Saving…" : editing ? "Save profile" : "Create influencer"}</button>
            </div>
          </form>
        </div>
      )}

      {adjusting && (
        <div className="ambassador-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setAdjusting(null);
        }}>
          <form className="admin-panel ambassador-modal" role="dialog" aria-modal="true" aria-labelledby="ambassador-adjust-title" onSubmit={submitAdjustment}>
            <div className="admin-panel-heading">
              <div><span className="admin-eyebrow">LEDGER ADJUSTMENT</span><h2 id="ambassador-adjust-title">Adjust {adjusting.name}</h2></div>
              <button type="button" className="ambassador-icon-button" onClick={() => setAdjusting(null)} aria-label="Close dialog"><X size={17} /></button>
            </div>
            <label className="referral-admin-field"><span>Amount in naira (negative to deduct)</span><input type="number" min="-10000000" max="10000000" step="1" required value={adjustmentAmount} onChange={(event) => setAdjustmentAmount(event.target.value)} /></label>
            <label className="referral-admin-field"><span>Reason (required for audit)</span><textarea rows={3} maxLength={1000} required value={adjustmentReason} onChange={(event) => setAdjustmentReason(event.target.value)} /></label>
            <p className="ambassador-modal-footnote">The adjustment is recorded as pending and needs normal approval before payout.</p>
            <div className="admin-form-actions">
              <button className="admin-button admin-button-secondary" type="button" onClick={() => setAdjusting(null)}>Cancel</button>
              <button className="admin-button admin-button-primary" type="submit" disabled={adjustmentMutation.isPending}><Save size={14} />{adjustmentMutation.isPending ? "Adding…" : "Add adjustment"}</button>
            </div>
          </form>
        </div>
      )}

      {selectedHistory && (
        <div className="ambassador-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSelectedHistory(null);
        }}>
          <section className="admin-panel ambassador-modal ambassador-history-modal" role="dialog" aria-modal="true" aria-labelledby="ambassador-history-title">
            <div className="admin-panel-heading">
              <div><span className="admin-eyebrow">REFERRAL ATTRIBUTION</span><h2 id="ambassador-history-title">{selectedHistory.name} · History</h2></div>
              <button type="button" className="ambassador-icon-button" onClick={() => setSelectedHistory(null)} aria-label="Close dialog"><X size={17} /></button>
            </div>
            {historyQuery.isPending ? <AdminManagementLoading label="Loading referral history…" /> : historyQuery.isError ? (
              <AdminManagementError title="Referral history could not load" error={historyQuery.error} retry={() => void historyQuery.refetch()} />
            ) : history?.items.length ? (
              <>
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead><tr><th>Referred user</th><th>Registered</th><th>Activation</th><th>Risk review</th><th>Commission</th></tr></thead>
                    <tbody>{history.items.map((referral) => (
                      <tr key={referral.id}>
                        <td><strong>{referral.referredUser.name}</strong><small>{referral.referredUser.email}</small></td>
                        <td>{adminDate(referral.createdAt)}<small>{referral.referredUser.emailVerifiedAt ? "Email verified" : "Unverified"}</small></td>
                        <td>{referral.activatedAt ? adminDate(referral.activatedAt) : "Not activated"}</td>
                        <td>
                          {referral.suspicious ? (
                            <span className={`ambassador-risk ${referral.riskCleared ? "is-cleared" : ""}`} title={referral.riskReasons.join(", ")}>
                              <CircleAlert size={13} />{referral.riskCleared ? "Cleared" : "Flagged"}
                            </span>
                          ) : <span className="ambassador-paid-note"><Check size={13} /> Clear</span>}
                          {referral.suspicious && !referral.riskCleared && (
                            <button
                              className="ambassador-text-action"
                              type="button"
                              onClick={() => actionMutation.mutate({
                                path: `/admin/ambassador-referrals/${referral.id}/review`,
                                method: "PATCH",
                                body: { riskCleared: true },
                              })}
                            >Mark reviewed &amp; clear</button>
                          )}
                        </td>
                        <td>{referral.commissions.map((commission) => (
                          <small key={commission.type}>{commission.type.toLowerCase()}: {naira(commission.amountNaira)} · {commission.status.toLowerCase()}</small>
                        ))}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <AdminManagementPagination page={history.page} onChange={setHistoryPage} />
              </>
            ) : <div className="admin-empty-state"><ClipboardList size={20} /><strong>No referrals recorded</strong><span>Users who sign up with this referral code will appear here.</span></div>}
          </section>
        </div>
      )}
    </div>
  );
}

function Metric({
  icon: Icon,
  label,
  value,
  accent = "green",
}: {
  icon: typeof Users;
  label: string;
  value: string;
  accent?: "green" | "amber" | "blue";
}) {
  return (
    <article className={`ambassador-metric is-${accent}`}>
      <span className="ambassador-metric-icon"><Icon size={16} /></span>
      <span className="ambassador-metric-label">{label}</span>
      <strong>{value}</strong>
      <ChevronDown className="ambassador-metric-mark" size={14} />
    </article>
  );
}
