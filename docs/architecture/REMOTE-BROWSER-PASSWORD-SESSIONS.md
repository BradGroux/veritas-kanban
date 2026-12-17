# Remote browser password sessions

This document defines the planned browser-password authentication contract for [#1765](https://github.com/BradGroux/veritas-kanban/issues/1765). It is an architecture and acceptance contract, not a statement that the feature is implemented or available for activation. Configuration keys and routes below describe the planned interface.

**Status:** Design under PR review. The maintainer [confirmed the architecture, bootstrap boundary, lifetimes, cookie policy and staged delivery](https://github.com/BradGroux/veritas-kanban/issues/1765#issuecomment-7802794191); dependency ownership and the strict audit interface still need coordination. No implementation is included in this document. **Code baseline:** v6.4.0 at `206b89fa5ca35675a117c2de03b879c5774bd080`, with documentation-only changes through main `15e0a5dee31d7f0c594445a8592cbd37ed9ded56`. **Integration target:** v7.0, without a delivery-date commitment.

## Security prerequisites and ownership

The current authority boundary is not sufficient to expose a new workspace-bound principal. In particular, one configured workspace is not a substitute for HTTP data isolation, and a scoped cookie does not repair alternative delegation paths. The findings below are open prerequisites, not security properties already established by this design.

The proposed ownership split is **maintainer-owned baseline corrections first**, followed by this feature stack rebased onto their reviewed interfaces. The session contributor does not take the general #1864/#1865 route sweep or global delegation redesign into PR 4. This avoids concurrent changes to the same authority paths. Ownership of the #1866/#1867 integration interfaces and strict audit API must also be confirmed before implementation reaches those files.

| Finding | Baseline work proposed for the maintainer | Browser-session contribution and gate |
| --- | --- | --- |
| [#1864: workspace authority and HTTP isolation](https://github.com/BradGroux/veritas-kanban/issues/1864) | Separate installation authority from explicit workspace permissions; close execution/installation-route shortcuts; partition data access or explicitly reject unsupported workspace principals; remove implicit owner/profile recovery and unsafe invitation binding. | PR 4 consumes the corrected authority interface. It must not be enabled while a workspace owner/admin can inherit global authority. If the baseline supports only `local`, configuration and login reject every other workspace until partitioning is implemented. |
| [#1865: pairing/share delegation](https://github.com/BradGroux/veritas-kanban/issues/1865) | Cap paired capabilities by the creating actor and prevent task-write/run-share paths from deciding actions beyond their authority. | PRs 4-6 verify that a browser principal cannot escape its ceiling by changing device mode, pairing another credential or delegating a run share. No duplicate capability predicate is added inside the cookie code. |
| [#1866: revocation and client authentication lifecycle](https://github.com/BradGroux/veritas-kanban/issues/1866) | Establish revalidation/checked delivery across existing auth methods and a common client path for authentication failure, cache clearing and terminal auth-related socket closure. | PR 5 registers the new session identifiers, revocation hooks and timers; PR 6 uses the common login transition. Ordinary permission-denied 403 responses must not be treated as session expiry. |
| [#1867: export, full restore and credential revival](https://github.com/BradGroux/veritas-kanban/issues/1867) | Establish an explicit export-completeness contract, a tested full-restore path and pre-migration protection for existing data and credentials. | PR 2 classifies the new credential tables explicitly; restore tests verify the policy below. Browser authentication cannot be accepted on an unprotected restore path. |
| [#1874: security-audit failure behavior](https://github.com/BradGroux/veritas-kanban/issues/1874) | Agree a strict durable audit interface for security mutations; broader audit-chain, approval and token-lifecycle corrections remain maintainer-owned. | PRs 2-3 implement or consume the agreed strict transactional contract for new credentials. Merely awaiting the existing fail-open `auditLog()` does not satisfy this contract. |

PR 1 may merge as documentation while these findings remain open. Repository-only session primitives can be reviewed without exposing authentication. HTTP/authority integration must follow the agreed #1864/#1865 interfaces; final activation requires the relevant acceptance gates for all five findings. Issue closure alone is not evidence that the required behavior passed.

## 1. Scope and existing components

Support an explicitly enabled, browser-only password login for human users of one configured SQLite workspace, served through one HTTPS origin. Normal enrollment targets an existing user; a separate, explicit first-owner bootstrap covers installations that do not yet have a persisted owner identity. Users can use the board according to their current workspace permissions. Existing local-owner login, device pairing, API tokens and ChatGPT sign-in retain their separate authentication paths.

For the first implementation, enrollment, first-owner bootstrap and forgotten-password reset are server-operator commands. Self-service password change and session revocation are included. Public registration, email delivery, invitation redesign, workspace switching and an additional identity-provider integration are separate follow-ups. The deployment contract is one server process owning the local SQLite workspace; multi-process socket invalidation needs a separate design before it can be supported.

The reviewed code already provides:

- User, workspace and membership repositories, plus password hashing with bcrypt.
- Membership-aware federated authentication and a WebSocket `revalidateAuth` callback.
- Per-event WebSocket permission checks and a helper that closes sockets for revoked API/device credentials.

Two details affect the implementation: `resolveFederatedSession()` requires an external `authSubject`, so extract a provider-neutral active-membership resolver while retaining that condition in the OIDC caller. Also, the legacy `AuthRole=admin` shortcuts must not turn a workspace-bound browser session into installation-wide authority. This is an integration requirement, not just a login-form change.

Relevant code: [authentication middleware](https://github.com/BradGroux/veritas-kanban/blob/206b89fa5ca35675a117c2de03b879c5774bd080/server/src/middleware/auth.ts), [identity service](https://github.com/BradGroux/veritas-kanban/blob/206b89fa5ca35675a117c2de03b879c5774bd080/server/src/services/identity-service.ts), [WebSocket permissions](https://github.com/BradGroux/veritas-kanban/blob/206b89fa5ca35675a117c2de03b879c5774bd080/server/src/services/websocket-permissions.ts).

## 2. Credentials and persisted sessions

Use an opaque browser cookie backed by a SQLite session record. A JWT with a persisted session ID is possible, but would still require database checks for individual revocation. An opaque secret follows the existing hashed-secret approach without adding another framework or database adapter.

Add two tables through the next available additive migration:

| Table | Proposed fields and constraints |
| --- | --- |
| `user_password_credentials` | `user_id` primary key/foreign key, unique `login_normalized`, `password_hash`, monotonic `credential_version`, `password_changed_at` |
| `browser_sessions` | Non-secret `id`, unique `token_hash`, user/workspace foreign keys, captured `credential_version`, `authenticated_at`, `created_at`, `last_activity_at`, `idle_expires_at`, `absolute_expires_at`, `revoked_at`, `revocation_reason` |

Generate a fresh 32-byte cryptographically random session secret after each successful login and store only its SHA-256 digest. The session record identifies the user and workspace; it does not grant a stored role or permission snapshot. Index token lookup and revocation by user/workspace. Enforce referential integrity and bounded cleanup of expired records.

Normal enrollment requires an explicit existing user ID, an active membership in the configured workspace and a unique normalized login name. It does not create accounts, grant membership, change roles, bind external identities or automatically import the installation password. Normalize login names under one documented, unique rule; never normalize or silently truncate passwords. Proposed password policy: at least 15 characters and at most 72 UTF-8 bytes for the existing bcrypt implementation, with length checked before hashing. The operator command reads a password interactively or from protected stdin, never a process argument or log. Reset increments the credential version and revokes that user's browser sessions in one transaction.

An explicit `--create-owner` bootstrap mode covers the missing-identity case. It runs server-side against the selected, existing SQLite workspace, with writers stopped and a backup retained. A dry-run identifies the target, existing identity state and intended inserts. After explicit operator confirmation, one write transaction rechecks eligibility and creates the new user, owner membership, personal credential and required durable bootstrap audit record. The generated browser authority still has the browser capability ceiling and never becomes installation-owner authority.

Bootstrap is insert-only first-owner initialization. Eligibility requires all of: an active existing target workspace; an explicitly chosen user ID absent from `users`; an unused normalized login; no current or retained historical membership rows for that workspace; no conflicting invitation or prior bootstrap/owner-grant/revocation record; and passing integrity/foreign-key checks. The predicates are rechecked under the write transaction, including uniqueness constraints. Data that cannot establish these conditions is ambiguous and is refused. The command never uses an upsert that could promote or reactivate an identity.

| Bootstrap fixture | Required outcome |
| --- | --- |
| Populated legacy board, active workspace, no persisted identity/membership/ownership history, new user ID and login | Explicit operator-confirmed bootstrap inserts the user, membership, credential and audit record atomically; board records are untouched. |
| Existing active owner with active membership | Use ordinary enrollment against that exact user; bootstrap creates nothing. |
| Existing user ID, conflicting login/invitation, disabled identity, removed/demoted membership or prior ownership history | Refuse bootstrap; require explicit recovery instead of reconstructing authority. |
| Missing/archived workspace, inconsistent references, concurrent attempt or audit-transaction failure | Refuse or roll back all bootstrap inserts; no partial identity or credential. |
| Repeated command after successful bootstrap | Report the existing bootstrap or refuse; never replace the password or issue another ownership grant. |

Task-author strings or matching display names/emails neither confer ownership nor substitute for the persisted-history checks. No HTTP login, status or profile path invokes bootstrap or owner recovery. Repository changes under #1864 must preserve this separation; this command must not call the current broad owner-recovery helper as its eligibility test.

Immediately before creating a session, recheck the credential version verified by bcrypt, user status and membership inside the write transaction. This prevents a concurrent password reset from being bypassed by an already-running password comparison. Unknown users use a dummy password verification and the same public failure response; bound attempts by client and login without a permanent remotely triggerable account lock.

## 3. Configuration and HTTP contract

Proposed settings are `VERITAS_BROWSER_PASSWORD_ENABLED=false`, `VERITAS_PUBLIC_ORIGIN=https://kanban.example.com`, and an explicit `VERITAS_BROWSER_WORKSPACE_ID`. Enabling this mode requires SQLite, a configured signing key, a valid HTTPS origin and bounded proxy trust. The backend listener must only be reachable through the intended proxy/private boundary. Reject incompatible enabled configuration at startup. Never derive the trusted public origin from arbitrary request headers.

Document and test two supported proxy topologies. For a host-local proxy with a genuinely loopback-only backend, use `HOST=127.0.0.1` and `TRUST_PROXY=loopback`. For a containerized or remote proxy, bind/publish the backend only on the protected interface and allow only the explicitly configured proxy IPs/CIDRs. `TRUST_PROXY=1` is acceptable only for a verified single-hop path with direct backend access blocked. Reject wildcard trust. At the public edge, strip or overwrite client-supplied forwarding metadata; each supported chain must have an explicit forwarding policy. Use Express `req.ip` from that trusted chain for the limiter, not a hand-parsed leftmost forwarded value. Verify spoofed headers, untrusted direct connections, IPv4/IPv6 clients and two distinct real clients, along with HTTPS detection after TLS termination. The documentation must state the exact binding, proxy trust and firewall assumptions for each example.

Use a separate `__Host-veritas_browser_session` cookie with `Secure`, `HttpOnly`, explicit `SameSite=Lax`, `Path=/`, and no `Domain`. This permits ordinary top-level navigation from external links while the exact-origin, session-bound CSRF and WebSocket checks below protect state changes and upgrades. No state-changing GET routes are permitted.

Revised proposed server defaults are a 24-hour idle lifetime and a 14-day absolute lifetime. Both are configurable, positive and finite; idle must not exceed absolute, and the proposed absolute hard maximum is 30 days. The cookie is persistent, with Max-Age bounded by the session's remaining absolute lifetime. There is no separate remember-me toggle in the initial UI. Cookie renewal must never move the absolute deadline. Heartbeats, authentication-status polling and passive event delivery do not extend idle expiry; expiry is checked server-side even if the browser holds a cookie. A copied active bearer cookie can therefore remain usable until revocation, idle expiry or the absolute deadline. That longer exposure is the explicit usability/security tradeoff, documented alongside logout, session revocation and shorter operator-configurable limits.

| Endpoint | Behavior |
| --- | --- |
| `POST /api/auth/browser/login` | Accept normalized login and password, validate access to the configured workspace, create a new session and set the cookie. Return no reusable session secret in JSON. |
| `GET /api/auth/status` | Preserve the existing contract and add browser-mode capability/session information. Resolve the new cookie through the same authority service used by protected requests. Return authenticated user/workspace, expiry and a CSRF token only after successful validation. |
| `POST /api/auth/browser/logout` | Revoke the current session, close its sockets and clear its cookie. |
| `GET /api/auth/browser/sessions` | List the current user's sessions for this workspace with safe metadata, never secret hashes. |
| `DELETE /api/auth/browser/sessions/:id` | Revoke a session belonging to the authenticated user; a supplied ID cannot select another user's session. |
| `POST /api/auth/browser/password` | Require the current personal password, change it and revoke all of this user's browser sessions transactionally; clear the cookie and require login again. |

These routes also follow the existing `/api/v1` mounting convention. Return `Cache-Control: no-store` for authentication/session responses. An unauthenticated status response exposes only the capability needed to select the login form. Authenticated shared API requests use the existing client helper; it supplies the CSRF header when browser-cookie authentication is active.

The presence of the new cookie selects browser-session validation independently of the legacy installation-password gate. An invalid, expired or revoked browser session cannot fall back to the local-owner JWT or another credential. Reject ambiguous mixed browser/service credentials instead of silently increasing privilege. API-token and device clients that do not send this cookie retain their existing paths. A remote browser session never receives `installationOwner` or `local-agent:run`. Disabling the feature rejects existing browser sessions as well as new logins. The UI hides workspace switching and the separate remember-me control in this initial mode, and explains the effective session lifetime.

## 4. Authority and request protection

For every protected HTTP request, load the session, check expiry/revocation and credential version, then resolve the current enabled user, active workspace and active membership. Derive permissions from the current workspace role intersected with the established browser-client capability ceiling. Initially retain the existing browser restrictions on `agent:write`, `backup:write` and `admin:manage`; expose ordinary session/password self-service through ownership checks rather than granting an administrator scope.

All resource access remains bounded to the session's workspace, including users whose workspace role is owner/admin. Audit the affected legacy administrator shortcuts and test the actual routes and broadcasts, not only the resolver. Authentication/profile reads must never restore removed membership or a demoted owner. Do not reuse identity-recovery helpers during browser session resolution.

State-changing cookie-authenticated requests require the exact configured `Origin`, JSON where applicable, and a valid session-bound CSRF token in a custom header. Reject missing, `null`, sibling-origin and foreign origins on these requests. Login has no authenticated session yet: require the exact origin, JSON and a browser-request custom header, together with the login limiter. Reject cross-origin credentialed access to the browser-auth endpoints, including `/api/auth/status` when returning browser-session information, even if a different origin is allowed for scoped API-token clients. Ordinary same-origin GET status calls remain usable without an Origin header; use the configured endpoint/CORS policy and available Fetch Metadata or Referer evidence without treating same-site as same-origin.

Issue a signed, session-bound CSRF header token through authenticated status responses, using a reviewed HMAC construction with an unambiguous session/nonce encoding, domain-separated server signing material and constant-time comparison. Validate against supported rotated keys; a CSRF token cannot outlive its session. Keep authentication secrets and CSRF tokens out of URLs, localStorage and logs. Cookie attributes complement these checks; SameSite and CORS alone are insufficient.

## 5. WebSockets and immediate revocation

Authenticate WSS upgrades with the same browser cookie and authority resolver. Require an exact matching `Origin` for browser-cookie connections, including rejection when it is missing. Header-authenticated non-browser clients retain their separate origin policy. No session secret is added to the WebSocket URL.

Attach the non-secret session/user/workspace identifiers and `revalidateAuth` callback to the socket. Revalidate before processing protected messages and before sending protected events, including direct replies. Extend the existing socket-close helper to select browser sessions and user/workspace pairs. After a committed logout, reset, disable, membership removal or role change, close affected sockets through that helper before acknowledging the control-plane change. Reconnection must obtain current authority. Schedule idle/absolute expiry closure for otherwise quiet sockets; waiting for the next event is insufficient.

Persist invalidation before notifying connections. Use the shared service path for every supported identity/credential mutation, retain database checks as the authority, and fail closed if state cannot be read. A crash after commit is safe because restart requires a new authority lookup. Direct out-of-band database edits are outside the supported live mutation API.

"Immediate" means no new operation or protected event is authorized from stale session state after the revocation commit. Recheck authority at state-changing admission boundaries and test concurrent interleavings. Already committed work or bytes already transmitted cannot be recalled; existing governed execution controls continue to apply to admitted background work.

## 6. Verification and delivery

The implementation needs acceptance tests for:

1. Successful login and board use through a real HTTPS reverse proxy, plus disabled mode, invalid credentials, spoofed forwarding metadata and correct distinct client-IP handling in both supported proxy topologies.
2. Session fixation prevention, cookie flags, restart behavior, idle/absolute expiry and rejection of a copied cookie after server-side logout, reset or expiry. A valid bearer cookie can otherwise be replayed; this design does not claim device binding.
3. Password change/reset racing with login, user disable, workspace archival, membership removal and role downgrade during both HTTP and established WebSocket activity.
4. Cross-workspace HTTP access and event delivery for every human role, including owner/admin; personal session endpoints must reject another user's IDs.
5. Missing/forged CSRF tokens, login CSRF, sibling origins, missing browser WebSocket origins, mixed credentials and local-owner fallback attempts.
6. Socket closure with no subsequent business events, denial of queued messages after revocation, and permission changes between an awaited operation and its response.
7. Regression coverage for local-owner recovery, device/API authentication and existing OIDC account linking, including preservation of revoked or demoted membership.
8. Additive migration, stopped-writer backup/restore and isolated cutover. Recovery must invalidate restored browser sessions before re-exposure so restoring an older database cannot revive a previously revoked session.
9. First-owner bootstrap with no persisted owner, ordinary existing-user enrollment, dry-run/no-write behavior, duplicate/concurrent attempts and refusal to revive disabled, removed or demoted identities. Assert audit events and that failed transactions leave no partial owner or credential.
10. Top-level arrival from an external link with an existing Lax cookie, followed by a valid same-origin status/read; cross-site POST, sibling-origin mutation and foreign-origin WebSocket attempts remain denied.

### Acceptance-to-prerequisite matrix

Every row below is planned verification, not a passing result. Baseline coverage is supplied by the prerequisite change; the session stack adds the new browser principal to the same boundary tests.

| Acceptance rows above | Required boundary evidence | Prerequisite / ownership |
| --- | --- | --- |
| 1, 4, 7 | Deny workspace owner/admin and agent principals on installation and execution routes; enforce workspace scope on actual HTTP reads/writes and WebSocket events; never restore removed authority through profile or invitation paths. | #1864, maintainer baseline; session PR 4 integration. |
| 4, 5, 7 | Browser principal cannot obtain local execution via caller-selected pairing modes/capabilities or create/escalate a share that approves actions beyond its authority. | #1865, maintainer baseline; session PRs 4-6 denial regression cases. |
| 2, 3, 6, 7, 10 | Expiry, password/role/member changes and credential revocation close established sockets, including quiet ones; all protected sends revalidate; authentication failure returns to login, clears protected caches and stops auth-rejection reconnect loops. | #1866, maintainer baseline lifecycle; session PR 5 registers browser sessions, PR 6 consumes the client hooks. |
| 8 | Complete backup/restore contract, pre-migration snapshot, explicit credential exclusions, supported restore sanitation and refusal to become ready before reconciliation. | #1867, maintainer restore mechanism; session PR 2 classification and restore fixtures. |
| 2, 3, 9 | Required security-audit failure prevents new credential/session issuance; reset failure is explicit; a revocation is never undone to hide an audit failure. Assert operation outcome and redaction under injected failures. | #1874 strict security-audit contract, coordinated with maintainer; session PRs 2-3 implement the feature-specific policy below. |
| 1, 5, 9, 10 | Bootstrap predicate, exact-origin/CSRF behavior, verified proxy chain and external-link cookie behavior for the new login path. | Session stack coverage, with #1864 authority and #1866 client interfaces available. |

Cross-route isolation, capability delegation and existing-auth-method lifecycle tests cannot be replaced with mocked resolver-only tests. If the prerequisite implementation chooses to reject unsupported workspace principals rather than partition all data, the acceptance tests must prove that rejection and absence of data exposure explicitly.

### Credential export and restore decision

Exclude `user_password_credentials` and `browser_sessions` entirely from portable exports. The manifest must name these security-state exclusions and must not describe such a bundle as a complete recoverable installation. Import refuses bundles that attempt to inject these excluded tables rather than silently trusting their hashes. Profile/board imports never grant browser-password access by matching user IDs or names.

For a raw stopped-writer full backup, the private archive necessarily contains the original workspace security state. The supported #1867 restore procedure must keep writers/listeners stopped and browser mode unavailable, discard all restored browser sessions and personal password-credential rows on the restored destination, and require explicit fresh enrollment of reconciled identities before re-exposure. This intentionally sacrifices password/session portability so a historical snapshot cannot silently reinstate a revoked personal password or bearer cookie. The original archive remains intact for recovery evidence. Reconciliation must also preserve the #1867 guarantees for legacy passwords/secrets, invitations and disabled membership; clearing only the two new tables is insufficient for overall recovery safety.

The restore procedure must record completion of security reconciliation and refuse readiness if it fails or is interrupted. Whether a protected recovery marker or equivalent mechanism supplies that gate belongs to the #1867 interface review. Tests restore an older snapshot into a destination with newer revocations and exercise both new-browser and existing credential types. A raw database replacement followed by an unguarded server start is not a supported full-restore procedure. Until the prerequisite supplies the guarded path, this feature's recovery/activation acceptance remains blocked.

### Audit and deployment risk

Use the existing audit service with explicit coverage for successful/failed login, enrollment, first-owner bootstrap, password change/reset, session creation, logout and revocation. Record timestamp, outcome/reason, operator or user identity, target user/workspace, a non-secret session record ID where available and request correlation. Never record passwords, cookie secrets, token hashes, CSRF values or complete credential headers. Tests verify both expected records and excluded secret fields.

The existing `auditLog()` catches write errors and resolves its promise. Awaiting it therefore does not prove durable audit recording. The feature requires a strict security-audit API with an error-propagating, transaction-aware contract agreed under #1874. Its current fail-open behavior is not inherited as a successful result for credential issuance.

| Operation | Audit failure policy |
| --- | --- |
| Bootstrap or enrollment | Required security audit and identity/credential inserts commit together, or the operation rolls back and fails. No new credential or owner grant is usable. |
| Login/session issuance | A required audit failure denies issuance: no usable new session or Set-Cookie success is returned. |
| Password change/reset | Required security audit, new hash/version and associated session revocations commit atomically, or the requested mutation fails without reporting reset success. A failed transaction can leave the previous credential state in place; the response/operator output must say the reset did not complete. |
| Logout/revocation | Deny access even when the audit sink fails. Preserve a committed revocation, or persist the deny state through the agreed failure path, and close the affected sockets. Report the audit failure and alert the operator; never restore credential validity to obtain an apparently atomic audit outcome. Full audited-success acknowledgement requires a durable security record or agreed durable audit intent with retry. |

The strict API must distinguish a failed credential-state commit from delayed audit delivery. If the database itself cannot persist the deny state, do not claim durable revocation: fail the operation, close affected connections, stop accepting the affected authority in the current process and require operator containment before reopening or restart. This fallback is not a substitute for durable revocation. A durable retry/intent mechanism, if needed, must be agreed with the #1874 owner; this feature does not independently redesign the repository-wide audit chain. Tests inject audit and credential-store failures separately and assert the exact result above.

This mode has no MFA challenge in v1. Password theft, reuse, credential stuffing and replay of an active stolen cookie remain explicit deployment risks despite the limiter and CSRF protections. For internet-facing use, recommend an available OIDC deployment with MFA enforced by the identity provider, or restrict access through a VPN. OIDC alone must not be described as proof of MFA, and adding a general-purpose OIDC provider is outside this feature. The deployment documentation must state that choosing to enable password-only exposure accepts these residual risks. No additional login popup or MFA claim is introduced.

### Stacked PR plan

Replace the single implementation PR with the following sequence. Each PR builds on the reviewed predecessor and carries the focused coverage for its own behavior.

| PR | Reviewable scope |
| --- | --- |
| 1 | Design document with bootstrap predicates, lifetime/cookie contract, proxy examples, risk acknowledgement and acceptance matrix. |
| 2 | Additive schema, repositories and session/credential service, including transactional version checks, expiry, revocation primitives, strict audit integration and export/restore classification. |
| 3 | Operator enrollment, insert-only first-owner bootstrap, reset/revoke commands and their audit coverage. |
| 4 | HTTP authentication/status, cookies, CSRF and rate-limit/client-IP policy, rebased on maintainer-owned #1864/#1865 authority/delegation corrections. |
| 5 | Browser WebSocket handshake authority, immediate socket invalidation and quiet-socket expiry, consuming the #1866 revalidation/delivery interface. |
| 6 | Frontend integration with #1866 authentication-failure handling, complete prerequisite/proxy/browser acceptance, operator documentation and the final enablement gate. |

The feature remains disabled by default. Intermediate PRs must not expose a partially secured login: public browser-password routes remain unavailable and an attempt to enable the unfinished path must fail explicitly. Default-false alone is not an adequate staging gate. Only the final integrated change permits activation after all HTTP and WebSocket controls are present. Run verification according to the repository's current local/milestone policy; no hosted CI is implied by this plan.

Reuse existing repositories, bcrypt, Node crypto and WebSocket mechanisms; no additional authentication dependency is proposed. Defer registration, email recovery and multi-workspace UX rather than adding partially working paths. A production rollout remains a separate operation after review and acceptance.

Security references: [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html), [WebSocket security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html), [MDN cookie semantics](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie), and [Express proxy trust](https://expressjs.com/en/guide/behind-proxies/).

## Review and implementation handoff

The maintainer confirmed the insert-only bootstrap direction, 24-hour idle/14-day absolute lifetimes, Lax cookie with CSRF/origin checks, browser capability ceiling and six-PR sequence in [the design-PR go-ahead](https://github.com/BradGroux/veritas-kanban/issues/1765#issuecomment-7802794191).

This design PR proposes maintainer ownership of the general #1864/#1865 corrections, with the session stack consuming those interfaces rather than duplicating the fixes in PR 4. Before implementation, confirm owners and interfaces for #1866/#1867 and the strict security-audit behavior under #1874. Track evidence against the acceptance-to-prerequisite matrix as each stack change lands. Implementation, merge and production activation are subsequent steps; the v7.0 target does not establish a delivery deadline.
