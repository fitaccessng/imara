# IMARA Web — Page & Feature Guide

**Reviewed:** 2026-12-01

**Scope:** The browser application in `apps/web`, based on its React Router
configuration and the page components currently wired to those routes.

> **A guide to the whole experience:** IMARA brings document storage, everyday
> work, and team collaboration into one web app. Use this map to see what each
> area is for, how the pages connect, and which actions are available from each
> surface.

This is a code-based product guide, not a guarantee that every account has
access to every feature or that external providers are configured. Access,
subscription entitlements, workspace membership, and administrator role can
change which data or actions are available. The API remains authoritative for
permissions and saves.

## At a glance

| Area | Purpose | Typical pages |
| --- | --- | --- |
| 🌐 Public website | Explain IMARA, help visitors compare plans, and provide policies and support information | Home, features, pricing, help, legal pages |
| 🔐 Account access | Register and securely access a personal account | Login, register, verification, password recovery |
| 📁 Personal workspace | Store, organize, search, preview, and share files | Dashboard, files, favorites, recycle bin, search |
| ✍️ Work tools | Create and manage personal records and day-to-day work | Documents, notes, tasks, meetings, calendar |
| 🧰 Document desk | Convert common document and image formats in the browser | Document tools |
| 🏢 Business workspace | Work with shared files, calendars, tasks, forms, and teammates | Shared files, team, chat, approvals |
| 🛡️ Platform administration | Operate the service according to an administrator’s assigned role | Users, billing, events, storage, health |
| 🔗 Shared links | Let invited signers, form respondents, guests, or uploaders complete a specific task | Share, respond, capture, gallery, request links |

```mermaid
flowchart TD
    Visitor[Visitor] --> Public[Public website]
    Public --> Account[Account access]
    Account --> Personal[Personal workspace]
    Personal --> Library[Files and documents]
    Personal --> Work[Notes, tasks, meetings, calendar]
    Personal --> Desk[Document tools]
    Personal --> Business[Business workspace]
    Personal --> Links[Share and collection links]
    Business --> Team[Shared files and team workflows]
    Admin[Platform administrator] --> Control[Role-gated control room]

    classDef public fill:#eaf5fc,stroke:#3992c6,color:#102b46
    classDef personal fill:#eaf7ed,stroke:#20ad43,color:#102b46
    classDef team fill:#fff1e8,stroke:#e78a4b,color:#593b2d
    classDef admin fill:#eef3ff,stroke:#5278d9,color:#102b46
    class Public,Account public
    class Personal,Library,Work,Desk personal
    class Business,Team,Links team
    class Admin,Control admin
```

## How to read the route map

- **Public** means the route is declared outside the signed-in application shell.
- **Personal** means it uses the authenticated app and the current user's scope.
- **Business** means it uses workspace data and requires an eligible workspace
  and permissions.
- **Admin** means it is part of the separate platform control room; server-side
  role checks still apply.
- Routes marked **alias** intentionally show the same page as another route.
- `:id` and `:token` are route parameters, not literal path text.

## 🌐 Public website

These pages introduce the service or provide public information. They use the
public website experience rather than the signed-in sidebar.

| Route | Page | What it contains |
| --- | --- | --- |
| `/` | Landing page | Main public entry point and calls to explore or create an account. |
| `/home` | Home | Public home-page content. Kept distinct from the `/` landing route. |
| `/about` | About | Background and overview of IMARA. |
| `/features` | Features | Product capabilities and feature overview. |
| `/docs` | Documentation | Public product/help documentation page. |
| `/how-it-works` | How it works | Explains the product workflow and how its main areas fit together. |
| `/pricing` | Pricing | Public plan and pricing information with plan-selection calls to action. |
| `/contact` | Contact | Public contact information and contact actions. |
| `/help` | Help centre | Help and self-service information. |
| `/faq` | Frequently asked questions | Common product and account questions. |
| `/terms` | Terms | Terms of service. |
| `/privacy` | Privacy | Privacy information. |
| `/security` | Security | Security information. |
| `/accessibility` | Accessibility | Accessibility information. |

## 🔐 Account access and recovery

| Route | Page | What the visitor can do |
| --- | --- | --- |
| `/login` | Sign in | Sign in to an existing account. Protected-route redirects can preserve the requested destination so the user can return after login. |
| `/register` | Create account | Register a new account and continue through the account setup and verification flow. |
| `/verify-email` | Verify email | Complete email verification using the verification flow. |
| `/forgot-password` | Recover account | Start password recovery. |
| `/reset-password` | Reset password | Complete the password reset flow using its recovery credential/code. |
| `/workspace/invitations/accept` | Accept workspace invitation | Review and accept a workspace invitation. The route is separately declared from the signed-in route tree; the invitation flow handles its own access context. |
| `/admin/login` | Administrator sign-in | Enter the separate platform-administration experience. |

When authentication bootstrap is still running, protected routes show a session
check. If the account cannot be loaded, the app offers a retry; when offline, it
can direct the user to saved local files. Expired sessions produce a sign-in
prompt.

## 🧭 Signed-in app shell

Personal pages share a responsive application shell:

- **Personal navigation:** Overview, Your files, Forms & documents, Document
  tools, Calendar, Events, Notes, Tasks, Meetings, Favourites, Announcements,
  Pricing, Account settings, Recycle Bin, and Help & support.
- **Business navigation:** Shared files, shared calendar, notes, tasks, meetings,
  forms, private files, signatures, approvals, reminders, and team chat when a
  workspace is available.
- **Workspace administration links:** Team & access, Invitations, Workspace
  activity, and Workspace roles appear for workspace owners and administrators.
- **Search:** The top bar searches the file library and opens search results.
- **Announcements and notifications:** The shell exposes notification controls
  and unread indicators; the Announcements page contains the full announcement
  feed.
- **Account controls:** Profile access and sign-out are available from the shell.
- **Mobile navigation:** Navigation collapses for small screens. The mobile
  top bar provides a back action with browser-history/dashboard fallback.

The app's product tour can highlight personal-space, business-space, and quick
access destinations for users who open it.

## 📁 Personal workspace pages

### Overview — `/dashboard`

The dashboard is the personal workspace launchpad. It brings together:

- A greeting and account/workspace context.
- Storage overview and usage information.
- Recent files and folders with direct open/preview navigation.
- Weekly organisation insights, such as recent file activity and file-request
  activity where the API supplies those details.
- Quick-access cards for Files, Notes, Tasks, Meetings, File requests, Document
  tools, Forms & documents, Events, and Calendar.
- Business-workspace shortcuts when the user has a workspace.

`/dashboard/storage` reuses the dashboard page; it is not a separate storage
screen.

### File library — `/files`

The personal file browser is the main place to organize stored files and
folders. It supports:

- Browse the library and open folders; a folder can be selected through the
  `folder` query parameter.
- Upload files, including batch-upload controls and plan-aware upload-limit
  messaging.
- Create folders and subfolders, rename folders, move folders, and remove
  folders.
- Preview or print files, download files, create share links, mark files or
  folders as favourites, and move files to the Recycle Bin.
- Use folder archive/ZIP tools where applicable.
- Open a file viewer with a back control; the viewer's close action respects
  its unsaved-change guard.
- Use format-aware previews and editors where supported: PDF preview and page
  notes, spreadsheet editing for CSV/XLSX, and lightweight text editing for
  supported DOCX/PPTX files. Images and audio/video use their relevant viewers.
  Complex or unsupported document structures may be read-only to protect
  content that cannot be safely round-tripped.

The folder routes `/my-files`, `/all-files`, and `/folders` are aliases for the
same file-browser page. `/folders/:folderId` redirects into `/files` with that
folder selected. Folder and file actions may differ based on item type and
server permissions.

### Document studio — `/documents`

Create and manage personal forms, agreements, and invoices:

- Start a **Form**, **Agreement**, or **Invoice** from a template-style editor.
- Review a history list with draft/published state and update information.
- Edit titles, descriptions, and document-specific content.
- Build questions and answer options for forms.
- Add agreement terms and capture a respondent's acceptance/signature through a
  shareable response page.
- Add invoice parties and line items; choose a currency from the available
  currency selector.
- Save, publish/share, copy or open a response link, revoke sharing, and delete
  documents where available.
- On narrow screens, open the editor as a full-screen panel with a close
  control.

Public responses are handled at `/respond/:token`.

### Document tools — `/document-tools`

The Document Desk converts selected files **locally in the browser**; its UI
states that input files are not uploaded or stored by the conversion workflow.
Available directions are:

- Images to PDF.
- PDF pages to PNG or JPEG images.
- Word (`.docx`) to PDF.
- PDF to Word (`.docx`).

Users can choose files by browsing or drag-and-drop, remove selections, monitor
conversion progress, and download the result. The tool applies file-count,
file-size, and rendered-page limits. PDF/Word conversions preserve page
appearance by using page images, so converted text may not be directly
selectable/editable.

### Notes — `/notes`

The notes page provides a searchable history and an editor for personal notes.
Users can create, edit, save, and delete notes; voice dictation is available
where supported by the browser. Shared notes use the same screen in workspace
scope at `/workspace/notes`.

### Tasks — `/tasks`

The task workspace helps track work and deadlines:

- Create and edit tasks with titles, context, due dates, status, and other task
  details supported by the task form.
- View task totals and counts for active, blocked, and completed work.
- Filter the task list and update status.
- Show task progress using distinct status colors, including a neutral
  not-started state; due-date styling calls attention to urgency.
- Shared tasks use the same page in workspace scope at `/workspace/tasks`.

Tasks may also be created from meeting action items.

### Meetings — `/meetings`

The meeting room keeps a meeting record and its follow-up work together:

- Create, edit, and delete meeting records, with optional calendar linkage.
- Upload an existing audio file or record from the browser.
- Transcribe audio with the locally loaded Whisper model in the browser.
- Keep the recording attached to the meeting in account/workspace storage; local
  transcription does not mean the uploaded recording stays only on the device.
- Generate editable, extractive draft suggestions for the transcript summary,
  decisions, and action items on the device.
- Review and change the transcript and suggested notes before saving.
- Create tasks from action items.
- Distinguish not-started, in-progress, and completed meeting states.

Local draft suggestions are not an AI-generated meeting verdict. Users should
review and edit them. Shared meetings use `/workspace/meetings`.

### Calendar — `/calendar`

The calendar shows a month grid and a selected-day agenda. Users can move
between months, jump to Today, and add or edit calendar entries with date/time,
all-day, details, reminder, and related-item information. Entries can display
tagged participants and linked files, tasks, or meetings. Users can delete
entries they are allowed to manage. `/workspace/calendar` presents the shared
calendar and applies workspace permissions.

### Events and shared galleries — `/events`

The event area lets an organizer collect guest photos and videos:

- Create an event with its date, description, and gallery access mode (private,
  link access, or passcode).
- Open an event to manage media, guest access, and event details.
- Generate/share a guest capture link and QR code; QR themes include Classic,
  Sage, and Terracotta.
- Upload event photos/videos and review per-file upload failures.
- Monitor storage used and available for the event.
- Let guests upload media from `/capture/:token`; gallery visitors use
  `/gallery/:token`.

The organizer's account plan and the server determine event storage and upload
limits.

### File requests — `/file-requests`

Create secure upload links for other people, optionally choosing a destination
folder. The page lists requests and their status, supports copying the newly
created link, and lets the owner revoke a link. A visitor uploads files from
`/request/:token` without needing to create an IMARA account. Upload limits and
link state are checked by the API.

### Smart files — `/smart-files`

The file organization view provides library and exact-duplicate tabs, category
filters, and file tagging/category editing. It helps users inspect and organize
their files; it is distinct from the basic folder browser.

### Search, favourites, and recycle bin

| Route | Page | Main capabilities |
| --- | --- | --- |
| `/search` | Search results | Show matching files and available actions such as download; the shell search opens this page. |
| `/favorites` | Favourites | Review files and folders marked for quick access. |
| `/starred` | Favourites alias | Same page and data as `/favorites`. |
| `/trash` | Recycle Bin | Review deleted items and use the available restore/permanent-delete actions. |

The shell can perform browser-side text extraction for supported search-indexing
formats and send extracted text to the API's search index. This is separate
from local Document Desk conversions.

### Scanner and offline access

| Route | Page | Main capabilities |
| --- | --- | --- |
| `/scanner` | Document scanner | Capture pages with a camera, manage multiple pages, reorder/rotate/crop or enhance scans, run OCR, preview the resulting PDF, and choose a save destination. Available camera/scanning actions depend on browser/device support. |
| `/offline-files` | Offline access | Browse and open document copies explicitly saved in this browser/device library, including saved copies that are no longer in the online library. This is device-local access, not a promise that every cloud file is cached. |

### Announcements and support

| Route | Page | Main capabilities |
| --- | --- | --- |
| `/notifications` | Announcements | View the editorial-style announcement feed, see unread counts, and mark announcements as read. |
| `/support` | Help & support | Submit categorized support requests, review their status, open a conversation, and reply until resolved. |

## 💳 Account, subscription, and payments

| Route | Page | Main capabilities |
| --- | --- | --- |
| `/settings/profile` | Account settings | Shared profile/settings page. |
| `/settings/account` | Settings alias | Same page as `/settings/profile`. |
| `/settings/security` | Settings alias | Same page as `/settings/profile`; the page includes a Security section. |
| `/settings/sessions` | Active sessions | Review active account sessions and revoke sessions using the available actions. |
| `/settings/subscription` | Subscription overview | Review the current subscription and related account plan information. |
| `/billing/subscription` | Subscription alias | Same subscription overview screen. |
| `/billing/plans` | Plan selection | Reuses the public pricing/plan comparison page for signed-in users. |
| `/billing/checkout` | Checkout | Continue an available plan checkout. |
| `/billing/payment-status` | Payment status | Check whether a checkout is pending, confirmed, or expired. |

The Account settings page contains sections for Personal details, Security,
Referrals, and Privacy. The exact actions and billing state depend on the
authenticated account and configured payment provider.

## 🏢 Business workspace

Business pages are the team-scoped counterpart to personal tools. The selected
workspace can be carried through the `workspace` query parameter. A workspace
selector appears where multiple workspaces are available. Workspace routes do
not bypass membership, file visibility, role, or item-ownership checks.

| Route | Page | Main capabilities |
| --- | --- | --- |
| `/workspace` | Shared files | Browse workspace files and folders; available folder/file actions depend on membership and permissions. |
| `/workspace/shared-folders` | Shared files alias | Same shared-storage page as `/workspace`. |
| `/workspace/calendar` | Shared calendar | Team agenda with creator/role-aware editing. |
| `/workspace/notes` | Shared notes | Create, search, and manage notes in workspace scope. |
| `/workspace/tasks` | Shared tasks | Manage team tasks and their status in workspace scope. |
| `/workspace/meetings` | Shared meetings | Record and review team meetings, linked calendar events, notes, decisions, action items, and task creation. |
| `/workspace/forms` | Workspace forms | Build shareable forms, manage questions, copy a public form link, and collect responses. |
| `/workspace/file-deliveries` | Private files | Review files privately delivered by workspace teammates; the page separates sent and received delivery views. |
| `/workspace/chat` | Team chat | Open the workspace conversation and private teammate conversations, search teammates, compose messages, and attach/tag a file where supported. This is not a claim of realtime transport. |
| `/workspace/signatures` | Signatures | Create signature requests from available files, choose signers, set an optional due date, track signer states, sign or decline when eligible, and download completed copies. |
| `/workspace/approvals` | Approvals | Design reusable workflows, submit approval requests, inspect request details, comment, approve, request changes, or cancel where permitted. |
| `/workspace/reminders` | Reminders | View reminders in a calendar, create reminders with an assignee and due time, and mark reminders done. |
| `/workspace/team` | Team & access | Review workspace members and manage the team according to workspace role. |
| `/workspace/members` | Team alias | Same page as `/workspace/team`. |
| `/workspace/team/invite` | Invite a teammate | Invite members and choose an available role/permission preset. |
| `/workspace/invite` | Invite alias | Same invite flow. |
| `/workspace/team/:memberId` | Member detail | Review a selected workspace member. |
| `/workspace/team/:memberId/permissions` | Member permissions | Review or edit available permission settings for a member. |
| `/workspace/invitations` | Invitations | Review sent workspace invitations and their state. |
| `/workspace/activity` | Workspace activity | Review recorded workspace activity. |
| `/workspace/roles` | Workspace roles | Review workspace role and permission presets. |

When no workspace is available, workspace pages may show a setup/join prompt
instead of the team feature. Management links in the shell are shown to owners
and administrators; the API still makes the final authorization decision.

### Workspace setup and acceptance

- `/workspace` is also the shared-files route when a workspace is selected.
  Workspace setup prompts are used by pages that need an eligible workspace.
- `/workspace/invitations/accept` handles an invitation acceptance flow.
- `/workspace/team`, `/workspace/invitations`, `/workspace/activity`, and
  `/workspace/roles` are management pages, with role-based access.

## 🛡️ Platform administration

The admin portal has its own sign-in entry, shell, navigation, and role-aware
page gates. It is separate from the normal user settings area. These pages are
not visible or actionable to every account.

| Route | Admin page | Focus |
| --- | --- | --- |
| `/admin/login` | Admin login | Separate platform administrator sign-in. |
| `/admin` | Overview | Platform summary and role-permitted overview metrics/links. |
| `/admin/users` | All users | Search and manage the user directory. |
| `/admin/users/:id` | User detail | Inspect an account and related account/payment information; actions depend on role. |
| `/admin/businesses` | Businesses | Browse business workspaces. |
| `/admin/businesses/:id` | Business detail | Inspect an individual business workspace. |
| `/admin/storage` | Storage | Inspect platform storage inventory and usage. |
| `/admin/uploads` | Uploads | Monitor recent uploads and upload activity. |
| `/admin/system-health` | System health | Read provider/system checks such as database, object storage, and email connectivity. |
| `/admin/events` | Events | Review platform event records. |
| `/admin/announcements` | Announcements | Manage platform announcements shown to users. |
| `/admin/email` | Email studio | Compose and manage platform email campaigns. |
| `/admin/referrals` | Referral programme | Review/manage referral programme operations. |
| `/admin/support-tickets` | Support tickets | Triage tickets, assign support, and track status/priority. |
| `/admin/support-tickets/:id` | Ticket detail | Open a support conversation and manage its resolution. |
| `/admin/analytics` | Analytics | Review platform analytics and available exports. |
| `/admin/audit-logs` | Audit log | Inspect recorded administrative/system activity. |
| `/admin/plans` | Plan catalogue | Manage subscription plan definitions. |
| `/admin/subscriptions` | Subscriptions | Inspect and manage subscription records. |
| `/admin/payments` | Payments & revenue | Inspect payments; payment verification is limited to eligible administrator roles. |
| `/admin/settings` | Settings & access | Manage platform settings and administrator access when allowed. |
| `/admin/roles` | Admin roles | Review/manage platform administrator roles when allowed. |

The admin navigation hides links that the current role cannot view. Route-level
UI checks are not a security boundary: the API also authorizes privileged
requests.

## 🔗 Public and token-based task pages

These routes are designed for a specific shared task. A valid invitation or
link token can be required; some pages also have their own passcode or
authorization step.

| Route | Page | What it is for |
| --- | --- | --- |
| `/share/:token` | Shared file preview | Open a file through its share link, subject to link validity and any configured protection. |
| `/respond/:token` | Public document response | Fill a shared form or review/sign the applicable agreement and submit a response. |
| `/form/:token` | Public workspace form | Submit a response to a shareable workspace form. |
| `/request/:token` | Public file request | Upload requested files without a full IMARA account, subject to request and upload limits. |
| `/capture/:token` | Event capture | Upload guest photos/videos to an event. |
| `/gallery/:token` | Event gallery | View an event gallery according to its configured private/link/passcode access. |

Token-based links are not regular account pages. Keep them private when they
grant access to files, forms, event uploads, or signing actions.

## Route aliases, redirects, and fallback

| Route(s) | Result |
| --- | --- |
| `/dashboard/storage` | Dashboard page. |
| `/my-files`, `/all-files`, `/folders` | Personal file browser. |
| `/folders/:folderId` | Redirect to `/files?folder=:folderId`. |
| `/favorites`, `/starred` | Same favourites page. |
| `/settings/account`, `/settings/security` | Shared account settings page (the sections are inside that page). |
| `/billing/subscription`, `/settings/subscription` | Subscription overview. |
| `/workspace/shared-folders` | Shared workspace storage page. |
| `/workspace/members` | Workspace team page. |
| `/workspace/invite` | Workspace invite page. |
| Unknown protected route | Redirects to `/dashboard`. |
| Unknown admin route | Displays the admin route-blocked state. |

## Common journeys

### Store, organize, and find a document

`Dashboard → Your files → upload or create folders → preview/download/share`

Files can then be favourited, searched, or moved to the Recycle Bin. Browser
offline copies are managed separately in Offline access.

### Build and collect paperwork

`Forms & documents → choose Form, Agreement, or Invoice → edit/save → share`

The respondent opens the generated `/respond/:token` route. Form responses and
agreement actions return through the public response flow.

### Run a meeting through follow-up

`Meetings → create meeting → record or upload audio → review local transcript
and suggested outcomes → save → create tasks from action items`

The meeting may optionally link to a calendar item. For on-device outcome
drafting, users should check the transcription and suggestions before sharing
or saving.

### Collect files from someone outside IMARA

`Request files → choose a title and optional destination folder → copy link →
recipient uploads at /request/:token`

### Coordinate work with a team

`Business workspace → shared files/calendar/notes/tasks/meetings/forms → assign
approvals, reminders, signatures, and team conversations`

Workspace owners/admins also have member, invitation, activity, and role
management pages.

## Shared design and interaction patterns

- **Responsive shell:** Desktop sidebar navigation collapses on narrow screens;
  page layouts adapt for mobile use.
- **Clear states:** Data pages distinguish loading, empty, error, and populated
  states and offer retry actions where implemented.
- **Confirmation and unsaved work:** Destructive actions use confirmations or
  dialogs where appropriate; editors can protect unsaved changes.
- **Status color:** Tasks, meetings, requests, and workflow pages use distinct
  status treatments to help users identify progress or urgency.
- **Accessible controls:** Pages use named forms, buttons, dialogs, status
  messages, and keyboard-operable controls where implemented.
- **Browser-local work:** Document conversion and meeting audio transcription
  happen in the browser. These local operations are different from uploading
  files to the user's account library.

## Important boundaries

1. **A route in the client does not prove a feature is enabled for every user.**
   Subscription entitlements, current account state, workspace membership,
   resource ownership, and administrator role matter.
2. **The API is authoritative.** The browser client does not grant itself access
   by hiding or showing a button.
3. **Provider-dependent behavior needs provider configuration.** Production
   email, payments, object storage, and health checks depend on server-side
   environment and provider availability.
4. **Local processing has browser limits.** Device memory, model download/cache,
   codecs, camera/microphone permissions, and browser support affect local tools.
5. **This is a guide to the current source, not a deployment-health report.**
   Production behavior should be confirmed with the deployed app and the user's
   own account permissions.

## Source map

The route-to-page map is wired in
[`apps/web/src/App.tsx`](../apps/web/src/App.tsx); nested administrator routes
are in
[`apps/web/src/pages/admin/AdminDashboard.tsx`](../apps/web/src/pages/admin/AdminDashboard.tsx).
The authenticated navigation and shell are in
[`apps/web/src/components/AppShell.tsx`](../apps/web/src/components/AppShell.tsx).

For platform architecture, implementation boundaries, and broader API/data
coverage, see the
[IMARA Current System Audit](./IMARA_CURRENT_SYSTEM_AUDIT.md). For exact API
contract details, refer to the API controllers and
[`apps/api/README.md`](../apps/api/README.md).
