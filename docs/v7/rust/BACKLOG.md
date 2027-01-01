# Rust delivery backlog

All items block 7.0 through [#2605](https://github.com/BradGroux/veritas-kanban/issues/2605). Each prerequisite is a GitHub blocking link. Existing issues are sources of behavior. The [review](REVIEW.md) also maps requirements that span multiple items. Record the tested revision, environment, expected and observed results, failures and outstanding checks for each row.

## RS00 [#2607](https://github.com/BradGroux/veritas-kanban/issues/2607) · Freeze the behavior and release contracts

A port can silently drop behavior that lives only in a closed issue or an adapter.

**Requires** the integrated reference checkout.

**Keep** [#1952](https://github.com/BradGroux/veritas-kanban/issues/1952), [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211), [#2498](https://github.com/BradGroux/veritas-kanban/issues/2498), [#2572](https://github.com/BradGroux/veritas-kanban/issues/2572).

- **RS00.1** Capture the integrated source, all membership changes and every original clause, exception and dependency. Map each to an owner, fixture, interface and result slot.
- **RS00.2** Record sanitized reference traces for success, denial, boundary values, interruption and retries across every supported surface. Normalize only declared clocks and generated IDs.
- **RS00.3** Run the comparison harness against the reference twice. A deliberately missing criterion, reordered event or changed status must fail with its source ID.

## RS01 [#2608](https://github.com/BradGroux/veritas-kanban/issues/2608) · Build the Rust workspace and a native service skeleton

Operators need the same service on supported hosts without installing Node.

**Requires** RS00 [#2607](https://github.com/BradGroux/veritas-kanban/issues/2607).

**Keep** [#2130](https://github.com/BradGroux/veritas-kanban/issues/2130), [#1948](https://github.com/BradGroux/veritas-kanban/issues/1948).

- **RS01.1** Pin the Rust toolchain and lockfile. Separate domain, storage, transport and executable code. Document build targets, licenses, configuration precedence and upgrade ownership.
- **RS01.2** Build the locked workspace locally on supported Mac and Linux targets. Run version, startup, health and graceful shutdown with Node absent.
- **RS01.3** Reject invalid configuration before opening user data. Verify bounded shutdown, no orphan processes and redacted diagnostics in a disposable install.

## RS02 [#2609](https://github.com/BradGroux/veritas-kanban/issues/2609) · Prove one task edit across the complete stack

An early vertical test must expose language and storage integration costs before broad conversion.

**Requires** RS01 [#2608](https://github.com/BradGroux/veritas-kanban/issues/2608).

**Keep** [#1889](https://github.com/BradGroux/veritas-kanban/issues/1889), [#1891](https://github.com/BradGroux/veritas-kanban/issues/1891), [#1908](https://github.com/BradGroux/veritas-kanban/issues/1908).

- **RS02.1** Use an isolated copy and the unchanged browser to create, read and edit one task through Rust and SQLite. Compare response, revision, history and live event with the reference.
- **RS02.2** Race two edits, interrupt after commit and replay the same request. Show one winner, one recoverable draft and no second effect after restart.
- **RS02.3** Record time spent, memory, latency and remaining gaps. Update the work estimate and document any contract change before expanding the port.

## RS03 [#2610](https://github.com/BradGroux/veritas-kanban/issues/2610) · Make workspace updates transactional and recoverable

Independent edits and retries must survive restart without overwriting unrelated work.

**Requires** RS02 [#2609](https://github.com/BradGroux/veritas-kanban/issues/2609).

**Keep** [#1891](https://github.com/BradGroux/veritas-kanban/issues/1891), [#1892](https://github.com/BradGroux/veritas-kanban/issues/1892), [#1908](https://github.com/BradGroux/veritas-kanban/issues/1908), [#1939](https://github.com/BradGroux/veritas-kanban/issues/1939).

- **RS03.1** First read existing snapshots through a storage interface. Introduce versioned records for mutable entities, indexes by workspace and revision, and immutable journal entries. Preserve visible revision semantics.
- **RS03.2** Commit entity, history, idempotency receipt and pending event together. Inject failures on both sides of commit and compare complete state after restart.
- **RS03.3** Race separate and competing edits. Preserve required conflicts, field merges, cursor ordering and pagination with concurrent inserts. Bound lock waits and report exhaustion without partial saves.

## RS04 [#2611](https://github.com/BradGroux/veritas-kanban/issues/2611) · Preserve identity and workspace authority in Rust

A change of runtime must preserve who can enroll, read, act and recover.

**Requires** RS03 [#2610](https://github.com/BradGroux/veritas-kanban/issues/2610).

**Keep** [#1765](https://github.com/BradGroux/veritas-kanban/issues/1765), [#1864](https://github.com/BradGroux/veritas-kanban/issues/1864), [#1865](https://github.com/BradGroux/veritas-kanban/issues/1865), [#1866](https://github.com/BradGroux/veritas-kanban/issues/1866), [#1867](https://github.com/BradGroux/veritas-kanban/issues/1867), [#1877](https://github.com/BradGroux/veritas-kanban/issues/1877), [#1880](https://github.com/BradGroux/veritas-kanban/issues/1880), [#1901](https://github.com/BradGroux/veritas-kanban/issues/1901), [#1902](https://github.com/BradGroux/veritas-kanban/issues/1902), [#1903](https://github.com/BradGroux/veritas-kanban/issues/1903), [#1922](https://github.com/BradGroux/veritas-kanban/issues/1922), [#1951](https://github.com/BradGroux/veritas-kanban/issues/1951).

- **RS04.1** Match enrollment, invitations, private team routing, session expiry, account recovery and role limits across HTTP, live connections, CLI and workers.
- **RS04.2** Repeat the existing role matrix across two workspaces. A demotion closes affected subscriptions and rejects queued privileged work before execution.
- **RS04.3** Interrupt enrollment and recovery, then restore an older backup. Check one owner, durable audit outcomes and no renewed access for revoked identities.

## RS05 [#2612](https://github.com/BradGroux/veritas-kanban/issues/2612) · Port board, project and collaboration commands

Everyday work must remain simple on personal boards and private teams.

**Requires** RS03 [#2610](https://github.com/BradGroux/veritas-kanban/issues/2610), RS04 [#2611](https://github.com/BradGroux/veritas-kanban/issues/2611).

**Keep** [#1886](https://github.com/BradGroux/veritas-kanban/issues/1886), [#1889](https://github.com/BradGroux/veritas-kanban/issues/1889), [#1898](https://github.com/BradGroux/veritas-kanban/issues/1898), [#1904](https://github.com/BradGroux/veritas-kanban/issues/1904), [#1909](https://github.com/BradGroux/veritas-kanban/issues/1909), [#1923](https://github.com/BradGroux/veritas-kanban/issues/1923), [#1924](https://github.com/BradGroux/veritas-kanban/issues/1924), [#1925](https://github.com/BradGroux/veritas-kanban/issues/1925), [#1927](https://github.com/BradGroux/veritas-kanban/issues/1927), [#1929](https://github.com/BradGroux/veritas-kanban/issues/1929), [#1954](https://github.com/BradGroux/veritas-kanban/issues/1954), [#1955](https://github.com/BradGroux/veritas-kanban/issues/1955).

- **RS05.1** Match quick add, views, dependencies, fields, assignments, dates, filters, archive, history and notifications. Preserve settings scope, links and ownership separately from execution.
- **RS05.2** Compare reports, activity, mentions, rooms, task threads and exports against the same data under each role. Retain deleted and inaccessible target behavior.
- **RS05.3** Exercise undo, stale edits, retries and cross-project moves with offline drafts. Reopen each workspace and compare saved values and visible actions.

## RS06 [#2613](https://github.com/BradGroux/veritas-kanban/issues/2613) · Port planning, Library and delivery rules

People need reproducible work from saved editions, including older versions.

**Requires** RS05 [#2612](https://github.com/BradGroux/veritas-kanban/issues/2612).

**Keep** [#2391](https://github.com/BradGroux/veritas-kanban/issues/2391), [#1956](https://github.com/BradGroux/veritas-kanban/issues/1956), [#1957](https://github.com/BradGroux/veritas-kanban/issues/1957), [#1958](https://github.com/BradGroux/veritas-kanban/issues/1958), [#1960](https://github.com/BradGroux/veritas-kanban/issues/1960), [#1961](https://github.com/BradGroux/veritas-kanban/issues/1961), [#1962](https://github.com/BradGroux/veritas-kanban/issues/1962), [#1967](https://github.com/BradGroux/veritas-kanban/issues/1967), [#1969](https://github.com/BradGroux/veritas-kanban/issues/1969), [#1970](https://github.com/BradGroux/veritas-kanban/issues/1970), [#2570](https://github.com/BradGroux/veritas-kanban/issues/2570), [#2571](https://github.com/BradGroux/veritas-kanban/issues/2571).

- **RS06.1** Preserve briefs, goals, planning previews, apply and undo, SOPs, skills, templates, references, workflows, exceptions and delivery records. Keep quick tasks free of setup.
- **RS06.2** Replay all six planning journeys and 44 skill cases. Test restoration in either order, import limits and use of every Library type from its destination.
- **RS06.3** Edit a source after use. Prove the run keeps its edition, expired exceptions stop applying and changed evidence invalidates affected sign-off.

## RS07 [#2614](https://github.com/BradGroux/veritas-kanban/issues/2614) · Enforce review decisions and independent quorum rules

Users must know which revision was reviewed and who may decide.

**Requires** RS06 [#2613](https://github.com/BradGroux/veritas-kanban/issues/2613).

**Keep** [#1906](https://github.com/BradGroux/veritas-kanban/issues/1906), [#2413](https://github.com/BradGroux/veritas-kanban/issues/2413), [#2417](https://github.com/BradGroux/veritas-kanban/issues/2417), [#2420](https://github.com/BradGroux/veritas-kanban/issues/2420), [#2484](https://github.com/BradGroux/veritas-kanban/issues/2484), [#2485](https://github.com/BradGroux/veritas-kanban/issues/2485), [#2486](https://github.com/BradGroux/veritas-kanban/issues/2486), [#2487](https://github.com/BradGroux/veritas-kanban/issues/2487).

- **RS07.1** Bind rounds, independent responses, dissent, exceptions and final decisions to immutable evidence and eligible identities. Keep human and agent seats separate.
- **RS07.2** Exercise duplicate identities, an absent response, late replies, revision change, role loss and competing decisions. Preserve history and reject stale approval.
- **RS07.3** Restart midway through each round type and compare the resulting decision and audit trail with the original. Keep disabled provider routes disabled.

## RS08 [#2615](https://github.com/BradGroux/veritas-kanban/issues/2615) · Serve existing clients and resume live updates

Existing web, Mac and integration clients depend on stable replies and ordering.

**Requires** RS05 [#2612](https://github.com/BradGroux/veritas-kanban/issues/2612).

**Keep** [#1881](https://github.com/BradGroux/veritas-kanban/issues/1881), [#1882](https://github.com/BradGroux/veritas-kanban/issues/1882), [#1907](https://github.com/BradGroux/veritas-kanban/issues/1907), [#1908](https://github.com/BradGroux/veritas-kanban/issues/1908), [#1939](https://github.com/BradGroux/veritas-kanban/issues/1939), [#1940](https://github.com/BradGroux/veritas-kanban/issues/1940), [#2444](https://github.com/BradGroux/veritas-kanban/issues/2444).

- **RS08.1** Cover every route, method, status, error, payload limit, cookie, static asset and protocol version in the route inventory. Publish compatibility fixtures for older clients.
- **RS08.2** Reconnect multiple clients across restart, cursor expiry, slow readers and demotion. Recover missing updates in order or require an explicit refresh while preserving drafts.
- **RS08.3** Run existing client and API cases against both servers. Compare authorized content, conflict details and presence cleanup. Block any unexplained difference.

## RS09 [#2616](https://github.com/BradGroux/veritas-kanban/issues/2616) · Migrate and recover personal and team data

Users need a reversible transition from 6.4 and pre-release 7.0.

**Requires** RS05 [#2612](https://github.com/BradGroux/veritas-kanban/issues/2612), RS06 [#2613](https://github.com/BradGroux/veritas-kanban/issues/2613), RS07 [#2614](https://github.com/BradGroux/veritas-kanban/issues/2614), RS08 [#2615](https://github.com/BradGroux/veritas-kanban/issues/2615).

**Keep** [#1941](https://github.com/BradGroux/veritas-kanban/issues/1941), [#1942](https://github.com/BradGroux/veritas-kanban/issues/1942), [#1943](https://github.com/BradGroux/veritas-kanban/issues/1943), [#1944](https://github.com/BradGroux/veritas-kanban/issues/1944), [#1947](https://github.com/BradGroux/veritas-kanban/issues/1947), [#1987](https://github.com/BradGroux/veritas-kanban/issues/1987), [#2159](https://github.com/BradGroux/veritas-kanban/issues/2159), [#2160](https://github.com/BradGroux/veritas-kanban/issues/2160), [#2167](https://github.com/BradGroux/veritas-kanban/issues/2167), [#2168](https://github.com/BradGroux/veritas-kanban/issues/2168), [#2170](https://github.com/BradGroux/veritas-kanban/issues/2170), [#2371](https://github.com/BradGroux/veritas-kanban/issues/2371), [#2380](https://github.com/BradGroux/veritas-kanban/issues/2380), [#2442](https://github.com/BradGroux/veritas-kanban/issues/2442), [#2443](https://github.com/BradGroux/veritas-kanban/issues/2443), [#2566](https://github.com/BradGroux/veritas-kanban/issues/2566).

- **RS09.1** Rehearse all supported imports, personal backups, transfers and server restore on isolated copies. Reconcile every ID, relation, file digest, edition and original-only item in a private report.
- **RS09.2** Test damaged input, low disk, interruption, lost confirmation and repeat import. Preserve the source, prevent duplicate changes and keep restored dispatch paused.
- **RS09.3** Restore independently to a clean destination and rehearse rollback including post-cutover writes. Block switching on any unexplained loss, revived grant or unsafe replay.

## RS10 [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617) · Persist and supervise bounded worker jobs

A stopped worker must not cause duplicate execution or a misleading success.

**Requires** RS03 [#2610](https://github.com/BradGroux/veritas-kanban/issues/2610), RS04 [#2611](https://github.com/BradGroux/veritas-kanban/issues/2611).

**Keep** [#1835](https://github.com/BradGroux/veritas-kanban/issues/1835), [#1836](https://github.com/BradGroux/veritas-kanban/issues/1836), [#1911](https://github.com/BradGroux/veritas-kanban/issues/1911), [#1912](https://github.com/BradGroux/veritas-kanban/issues/1912), [#2377](https://github.com/BradGroux/veritas-kanban/issues/2377), [#2378](https://github.com/BradGroux/veritas-kanban/issues/2378), [#2439](https://github.com/BradGroux/veritas-kanban/issues/2439), [#2467](https://github.com/BradGroux/veritas-kanban/issues/2467), [#2482](https://github.com/BradGroux/veritas-kanban/issues/2482).

- **RS10.1** Persist consent, attempt, receipt, limits and lease before dispatch. Expose a versioned capability protocol for local and explicitly enrolled remote workers. Never let a request choose an arbitrary program.
- **RS10.2** Limit queue depth, parallelism, output, elapsed time and budget. Cancel child processes and reject late output from a superseded lease or revoked grant.
- **RS10.3** Kill the host before launch, during work and after the effect. Reconcile unknown outcomes before retry. Test unavailable workers, duplicate messages, bounded backoff and paused restore.

## RS11 [#2618](https://github.com/BradGroux/veritas-kanban/issues/2618) · Run isolated coding assignments and preserve evidence

A coding assignment must never change the selected checkout without review.

**Requires** RS10 [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617), RS05 [#2612](https://github.com/BradGroux/veritas-kanban/issues/2612).

**Keep** [#1893](https://github.com/BradGroux/veritas-kanban/issues/1893), [#1914](https://github.com/BradGroux/veritas-kanban/issues/1914), [#1934](https://github.com/BradGroux/veritas-kanban/issues/1934), [#1945](https://github.com/BradGroux/veritas-kanban/issues/1945), [#2207](https://github.com/BradGroux/veritas-kanban/issues/2207), [#2370](https://github.com/BradGroux/veritas-kanban/issues/2370), [#2373](https://github.com/BradGroux/veritas-kanban/issues/2373), [#2374](https://github.com/BradGroux/veritas-kanban/issues/2374), [#2377](https://github.com/BradGroux/veritas-kanban/issues/2377), [#2385](https://github.com/BradGroux/veritas-kanban/issues/2385).

- **RS11.1** Preflight a clean repository or linked worktree, client and test tool. Bind the authorized revision and command to an isolated checkout and explicit attempt.
- **RS11.2** Capture patch, verified commit, test log, limits and outcome. Require explicit review before applying against the still-matching destination.
- **RS11.3** Exercise cancellation, failed tests, dirty input, moved branch, missing tools and interrupted cleanup. Confirm original files are intact and recovery is actionable.

## RS12 [#2619](https://github.com/BradGroux/veritas-kanban/issues/2619) · Connect Chat, provider adapters, Pi and Rex

A personal model, team endpoint, reviewer and coding tool have different permissions and costs.

**Requires** RS10 [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617), RS11 [#2618](https://github.com/BradGroux/veritas-kanban/issues/2618), RS07 [#2614](https://github.com/BradGroux/veritas-kanban/issues/2614), RS08 [#2615](https://github.com/BradGroux/veritas-kanban/issues/2615).

**Keep** [#1913](https://github.com/BradGroux/veritas-kanban/issues/1913), [#1915](https://github.com/BradGroux/veritas-kanban/issues/1915), [#1916](https://github.com/BradGroux/veritas-kanban/issues/1916), [#1917](https://github.com/BradGroux/veritas-kanban/issues/1917), [#1918](https://github.com/BradGroux/veritas-kanban/issues/1918), [#1919](https://github.com/BradGroux/veritas-kanban/issues/1919), [#1920](https://github.com/BradGroux/veritas-kanban/issues/1920), [#2205](https://github.com/BradGroux/veritas-kanban/issues/2205), [#2209](https://github.com/BradGroux/veritas-kanban/issues/2209), [#2441](https://github.com/BradGroux/veritas-kanban/issues/2441), [#2483](https://github.com/BradGroux/veritas-kanban/issues/2483), [#2487](https://github.com/BradGroux/veritas-kanban/issues/2487), [#2568](https://github.com/BradGroux/veritas-kanban/issues/2568), [#2569](https://github.com/BradGroux/veritas-kanban/issues/2569).

- **RS12.1** Preserve each provider and role in the picker, including local models, Apple support and separately approved cloud calls. Isolate SDK runtimes and verify service startup without them.
- **RS12.2** Run Chat to task to result with each supported role. Enforce model scope, request limits, preview and consent. Keep provider secrets and private conversation data out of shared evidence.
- **RS12.3** Test Pi cancellation and resume, Rex read-only reconnect, provider timeout, unavailable model and quota refusal. Record synthetic and authorized live outcomes separately per client and channel.

## RS13 [#2620](https://github.com/BradGroux/veritas-kanban/issues/2620) · Port connection contracts and reliable delivery

Callers and subscribers need one reliable receipt even after a network failure.

**Requires** RS08 [#2615](https://github.com/BradGroux/veritas-kanban/issues/2615), RS10 [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617).

**Keep** [#1972](https://github.com/BradGroux/veritas-kanban/issues/1972), [#1973](https://github.com/BradGroux/veritas-kanban/issues/1973), [#2379](https://github.com/BradGroux/veritas-kanban/issues/2379), [#2464](https://github.com/BradGroux/veritas-kanban/issues/2464), [#2465](https://github.com/BradGroux/veritas-kanban/issues/2465), [#2466](https://github.com/BradGroux/veritas-kanban/issues/2466), [#2467](https://github.com/BradGroux/veritas-kanban/issues/2467), [#2468](https://github.com/BradGroux/veritas-kanban/issues/2468), [#2469](https://github.com/BradGroux/veritas-kanban/issues/2469), [#2470](https://github.com/BradGroux/veritas-kanban/issues/2470), [#2471](https://github.com/BradGroux/veritas-kanban/issues/2471), [#2472](https://github.com/BradGroux/veritas-kanban/issues/2472), [#2473](https://github.com/BradGroux/veritas-kanban/issues/2473), [#2479](https://github.com/BradGroux/veritas-kanban/issues/2479), [#2480](https://github.com/BradGroux/veritas-kanban/issues/2480), [#2481](https://github.com/BradGroux/veritas-kanban/issues/2481), [#2482](https://github.com/BradGroux/veritas-kanban/issues/2482).

- **RS13.1** Preserve versioned API documents, independent grants, webhooks, polling, event subscriptions, offline queues, budgets, consent and operator-installed adapters.
- **RS13.2** Use an independent client and the published examples. Repeat requests and deliver out of order, expire permissions and lose an acknowledgement. Compare receipts and effects after restart.
- **RS13.3** Verify local connector, reader, caller and reviewer cases separately. Keep live integrations deferred under #2537 disabled until individually qualified. Retain external worker interoperability.

## RS14 [#2621](https://github.com/BradGroux/veritas-kanban/issues/2621) · Schedule and resume approved workflows

A saved recipe must execute the approved version once even if a scheduler restarts.

**Requires** RS06 [#2613](https://github.com/BradGroux/veritas-kanban/issues/2613), RS07 [#2614](https://github.com/BradGroux/veritas-kanban/issues/2614), RS10 [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617), RS13 [#2620](https://github.com/BradGroux/veritas-kanban/issues/2620).

**Keep** [#1931](https://github.com/BradGroux/veritas-kanban/issues/1931), [#1958](https://github.com/BradGroux/veritas-kanban/issues/1958), [#2465](https://github.com/BradGroux/veritas-kanban/issues/2465), [#2474](https://github.com/BradGroux/veritas-kanban/issues/2474), [#2475](https://github.com/BradGroux/veritas-kanban/issues/2475), [#2476](https://github.com/BradGroux/veritas-kanban/issues/2476), [#2477](https://github.com/BradGroux/veritas-kanban/issues/2477), [#2478](https://github.com/BradGroux/veritas-kanban/issues/2478), [#2497](https://github.com/BradGroux/veritas-kanban/issues/2497), [#2571](https://github.com/BradGroux/veritas-kanban/issues/2571).

- **RS14.1** Use one versioned definition for keyboard and visual editing, Library reuse and execution. Simulation must explain all branches without performing effects.
- **RS14.2** Cover timers, recurrence, time zones, missed ticks, concurrent schedulers, pauses, budget exhaustion and expired approvals. Pin the edition and recheck authority before each effect.
- **RS14.3** Interrupt every step type. Resume only confirmed safe work, reconcile ambiguous results and compare the complete run history and delivery receipts.

## RS15 [#2622](https://github.com/BradGroux/veritas-kanban/issues/2622) · Preserve guides, recordings and assisted work products

Generated material must preserve human edits, sources and access boundaries.

**Requires** RS06 [#2613](https://github.com/BradGroux/veritas-kanban/issues/2613), RS10 [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617), RS14 [#2621](https://github.com/BradGroux/veritas-kanban/issues/2621).

**Keep** [#2449](https://github.com/BradGroux/veritas-kanban/issues/2449), [#2450](https://github.com/BradGroux/veritas-kanban/issues/2450), [#2455](https://github.com/BradGroux/veritas-kanban/issues/2455), [#2458](https://github.com/BradGroux/veritas-kanban/issues/2458), [#2460](https://github.com/BradGroux/veritas-kanban/issues/2460), [#2463](https://github.com/BradGroux/veritas-kanban/issues/2463), [#2488](https://github.com/BradGroux/veritas-kanban/issues/2488), [#2489](https://github.com/BradGroux/veritas-kanban/issues/2489), [#2490](https://github.com/BradGroux/veritas-kanban/issues/2490), [#2491](https://github.com/BradGroux/veritas-kanban/issues/2491), [#2492](https://github.com/BradGroux/veritas-kanban/issues/2492), [#2493](https://github.com/BradGroux/veritas-kanban/issues/2493), [#2494](https://github.com/BradGroux/veritas-kanban/issues/2494), [#2495](https://github.com/BradGroux/veritas-kanban/issues/2495), [#2496](https://github.com/BradGroux/veritas-kanban/issues/2496).

- **RS15.1** Reproduce all guide and recording cases, including rehearsal, separate media storage, recovery, captions, exports, issue attachments and gallery approvals.
- **RS15.2** Exercise every P01–P09 scenario with approved fixtures. Compare references, consent, editable outputs and side effects. Deny unsupported actions and preserve author changes.
- **RS15.3** Interrupt generation, upload and restore. Verify retained editions, cleanup, private file access and fresh playback on a second client.

## RS16 [#2623](https://github.com/BradGroux/veritas-kanban/issues/2623) · Deliver the native CLI and operator commands

Operators must be able to run and recover the workspace without a Node installation.

**Requires** RS08 [#2615](https://github.com/BradGroux/veritas-kanban/issues/2615), RS09 [#2616](https://github.com/BradGroux/veritas-kanban/issues/2616), RS13 [#2620](https://github.com/BradGroux/veritas-kanban/issues/2620), RS14 [#2621](https://github.com/BradGroux/veritas-kanban/issues/2621).

**Keep** [#1880](https://github.com/BradGroux/veritas-kanban/issues/1880), [#1947](https://github.com/BradGroux/veritas-kanban/issues/1947), [#1951](https://github.com/BradGroux/veritas-kanban/issues/1951), [#2372](https://github.com/BradGroux/veritas-kanban/issues/2372), [#2444](https://github.com/BradGroux/veritas-kanban/issues/2444).

- **RS16.1** Map all current vk, workspace and server commands, options, machine outputs, exit codes and environment settings. Provide explicit migration guidance for replaced invocations.
- **RS16.2** On a clean host without Node run serve, worker, status, run, backup, verify, restore, migrate and diagnostics. Check configuration precedence and stable help.
- **RS16.3** Compare automation scripts on success and failure. Verify invalid inputs, wrong workspace and interrupted restore leave no partial changes or sensitive output.

## RS17 [#2624](https://github.com/BradGroux/veritas-kanban/issues/2624) · Share Rust behavior with the offline browser

Personal boards must work without an account or always-on service.

**Requires** RS06 [#2613](https://github.com/BradGroux/veritas-kanban/issues/2613), RS07 [#2614](https://github.com/BradGroux/veritas-kanban/issues/2614), RS08 [#2615](https://github.com/BradGroux/veritas-kanban/issues/2615), RS09 [#2616](https://github.com/BradGroux/veritas-kanban/issues/2616), RS14 [#2621](https://github.com/BradGroux/veritas-kanban/issues/2621), RS15 [#2622](https://github.com/BradGroux/veritas-kanban/issues/2622).

**Keep** [#1884](https://github.com/BradGroux/veritas-kanban/issues/1884), [#1895](https://github.com/BradGroux/veritas-kanban/issues/1895), [#1900](https://github.com/BradGroux/veritas-kanban/issues/1900), [#1946](https://github.com/BradGroux/veritas-kanban/issues/1946), [#2167](https://github.com/BradGroux/veritas-kanban/issues/2167), [#2170](https://github.com/BradGroux/veritas-kanban/issues/2170), [#2375](https://github.com/BradGroux/veritas-kanban/issues/2375), [#2566](https://github.com/BradGroux/veritas-kanban/issues/2566), [#2570](https://github.com/BradGroux/veritas-kanban/issues/2570).

- **RS17.1** Keep HTML, keyboard controls, themes, service worker and IndexedDB. Bind shared domain rules through local WebAssembly where needed. Keep DOM and storage access in the client.
- **RS17.2** Load once, disconnect, restart, edit, export and recover with no server. Exercise cache upgrade, storage eviction, quota failure and separate profiles. Preserve unsent drafts.
- **RS17.3** Compare personal and team outcomes on desktop and phone in both themes. Verify focus, accessible feedback, screen reader paths and absence of unauthorized transfers.

## RS18 [#2625](https://github.com/BradGroux/veritas-kanban/issues/2625) · Embed the Rust core in both Mac distributions

Mac users need offline work and native menus without launching a server.

**Requires** RS11 [#2618](https://github.com/BradGroux/veritas-kanban/issues/2618), RS12 [#2619](https://github.com/BradGroux/veritas-kanban/issues/2619), RS16 [#2623](https://github.com/BradGroux/veritas-kanban/issues/2623), RS17 [#2624](https://github.com/BradGroux/veritas-kanban/issues/2624).

**Keep** [#1948](https://github.com/BradGroux/veritas-kanban/issues/1948), [#2130](https://github.com/BradGroux/veritas-kanban/issues/2130), [#2175](https://github.com/BradGroux/veritas-kanban/issues/2175), [#2190](https://github.com/BradGroux/veritas-kanban/issues/2190), [#2194](https://github.com/BradGroux/veritas-kanban/issues/2194), [#2196](https://github.com/BradGroux/veritas-kanban/issues/2196), [#2205](https://github.com/BradGroux/veritas-kanban/issues/2205), [#2207](https://github.com/BradGroux/veritas-kanban/issues/2207), [#2385](https://github.com/BradGroux/veritas-kanban/issues/2385).

- **RS18.1** Keep SwiftUI, AppKit, WebKit, sandbox, Keychain and OS integration. Define a versioned bridge with explicit ownership, cancellation and error handling. Preserve app identity and update continuity.
- **RS18.2** Run a personal task offline without Node or a listening service. Test direct and Store installs separately, including team switching, offline Chat options and external action consent.
- **RS18.3** Verify launch, signed helper boundaries, task links, keyboard, accessibility, upgrade and rollback. Record distribution-specific failures and verify web fallback behavior.

## RS19 [#2626](https://github.com/BradGroux/veritas-kanban/issues/2626) · Package the native server and worker for supported hosts

Installers and containers must ship the same reviewed runtime with clear optional dependencies.

**Requires** RS16 [#2623](https://github.com/BradGroux/veritas-kanban/issues/2623), RS12 [#2619](https://github.com/BradGroux/veritas-kanban/issues/2619), RS15 [#2622](https://github.com/BradGroux/veritas-kanban/issues/2622).

**Keep** [#1951](https://github.com/BradGroux/veritas-kanban/issues/1951), [#2156](https://github.com/BradGroux/veritas-kanban/issues/2156), [#2372](https://github.com/BradGroux/veritas-kanban/issues/2372), [#2381](https://github.com/BradGroux/veritas-kanban/issues/2381).

- **RS19.1** Produce reproducible native builds for supported hosts, including Linux ARM64. Package assets, license notices, checksums and separate provider prerequisites. Pin runtime inputs.
- **RS19.2** Replace Node-based container entry, health, recovery and operator commands. Test non-root startup, volume persistence, shutdown and restore with Node absent.
- **RS19.3** Rehearse clean install and update on supported architectures including a constrained ARM host. Match artifact identity to the revision and preserve separate packaging gates for Mac.

## RS20 [#2627](https://github.com/BradGroux/veritas-kanban/issues/2627) · Measure capacity and interrupted operation recovery

An implementation change alone cannot establish performance or recovery claims.

**Requires** RS17 [#2624](https://github.com/BradGroux/veritas-kanban/issues/2624), RS18 [#2625](https://github.com/BradGroux/veritas-kanban/issues/2625), RS19 [#2626](https://github.com/BradGroux/veritas-kanban/issues/2626).

**Keep** [#1910](https://github.com/BradGroux/veritas-kanban/issues/1910), [#2445](https://github.com/BradGroux/veritas-kanban/issues/2445), [#2497](https://github.com/BradGroux/veritas-kanban/issues/2497).

- **RS20.1** Repeat every existing capacity tier and budget on comparable hosts. Record raw observations, build, data size, CPU, memory, disk and tail latency for both engines.
- **RS20.2** Run expanded load and worker scenarios from the plan. Exercise contention, queue saturation, disconnection and restart. Record each limit and unsupported workload.
- **RS20.3** Reconcile every acknowledged write, approval, event and attempt. Block release for missed required budgets, lost state, unauthorized effects or unexplained duplicates.

## RS21 [#2628](https://github.com/BradGroux/veritas-kanban/issues/2628) · Replace transition instructions with tested Rust guidance

Users need instructions that match the candidate they can actually install.

**Requires** RS17 [#2624](https://github.com/BradGroux/veritas-kanban/issues/2624), RS18 [#2625](https://github.com/BradGroux/veritas-kanban/issues/2625), RS19 [#2626](https://github.com/BradGroux/veritas-kanban/issues/2626).

**Keep** [#1949](https://github.com/BradGroux/veritas-kanban/issues/1949), [#2141](https://github.com/BradGroux/veritas-kanban/issues/2141), [#2142](https://github.com/BradGroux/veritas-kanban/issues/2142), [#2156](https://github.com/BradGroux/veritas-kanban/issues/2156), [#2372](https://github.com/BradGroux/veritas-kanban/issues/2372), [#2446](https://github.com/BradGroux/veritas-kanban/issues/2446), [#2463](https://github.com/BradGroux/veritas-kanban/issues/2463).

- **RS21.1** Reconcile every documentation register row and every new or moved page. Cover source setup, operator CLI, containers, provider exceptions, API examples, backup, rollback and troubleshooting.
- **RS21.2** Follow each supported path from clean installs. Check links, examples, generated reference, site, release notes and accessible media on the same candidate. Preserve historical editions.
- **RS21.3** Attach file-level outcomes, transcript and package evidence to the existing documentation and delivery issues. Reject obsolete Node prerequisites for core commands and unsupported availability claims.

## RS22 [#2629](https://github.com/BradGroux/veritas-kanban/issues/2629) · Require Rust evidence in the release validator

Existing frozen inventories cannot certify a new implementation.

**Requires** RS00 [#2607](https://github.com/BradGroux/veritas-kanban/issues/2607), RS01 [#2608](https://github.com/BradGroux/veritas-kanban/issues/2608).

**Keep** [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950), [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211), [#2448](https://github.com/BradGroux/veritas-kanban/issues/2448), [#2497](https://github.com/BradGroux/veritas-kanban/issues/2497).

- **RS22.1** Add a separate Rust register and local release checks without changing historical criteria or enabling CI. Compare live milestone, parent links, blocker sets, checklist text and scope exceptions.
- **RS22.2** Bind each result to the candidate, artifact and environment. Fail missing, changed, duplicated, unchecked, stale or disconnected evidence. Keep offline preflight distinct from live sign-off.
- **RS22.3** Demonstrate rejection with a fixture for each failure and acceptance of a complete fixture. Require a human decision even when all automated checks pass.

## RS23 [#2630](https://github.com/BradGroux/veritas-kanban/issues/2630) · Reconcile the integrated Rust candidate before release

The release decision must cover both the original product and the new engine.

**Requires** RS20 [#2627](https://github.com/BradGroux/veritas-kanban/issues/2627), RS21 [#2628](https://github.com/BradGroux/veritas-kanban/issues/2628), RS22 [#2629](https://github.com/BradGroux/veritas-kanban/issues/2629).

**Keep** [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950), [#1952](https://github.com/BradGroux/veritas-kanban/issues/1952), [#2130](https://github.com/BradGroux/veritas-kanban/issues/2130), [#2160](https://github.com/BradGroux/veritas-kanban/issues/2160), [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211), [#2372](https://github.com/BradGroux/veritas-kanban/issues/2372), [#2448](https://github.com/BradGroux/veritas-kanban/issues/2448), [#2463](https://github.com/BradGroux/veritas-kanban/issues/2463), [#2497](https://github.com/BradGroux/veritas-kanban/issues/2497).

- **RS23.1** Compare the complete milestone and documentation inventories with the frozen baseline and subsequent changes. Resolve every outstanding gap, including original open requirements, without counting historical passes as new evidence.
- **RS23.2** Run integrated local qualification on the final revision. Verify migration and reversal, all clients, provider boundaries, public examples and both signed Mac channels. Attach separate source, installed, media and distribution records.
- **RS23.3** Record the Rust technical verdict and unresolved external approvals on #2211 and #1950. Keep publication blocked until the full release review, Apple approval and explicit maintainer decision.
