# Private evidence for 7.0

Use Native qualification on main only while BradGroux/veritas-kanban is public.
Check the [standard runner list](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
and the reviewed tip of feature/2605-rust-core before dispatch. Only BradGroux can start or repeat these jobs.
The workflow has read access and no publishing step. A pass leaves the release on hold.

Run these commands from a private directory outside the checkout. Set GH_REPO to
BradGroux/veritas-kanban and REVISION to the reviewed full commit ID.
Keep the private key here. Only the public certificate goes to GitHub.

```sh
umask 077
export GH_REPO=BradGroux/veritas-kanban
test "$(gh api repos/{owner}/{repo} --jq .visibility)" = public || exit 1
openssl req -newkey rsa:3072 -nodes -x509 -days 30 -subj /CN=qualification \
  -keyout private.pem -out public.pem
gh workflow run native-qualification.yml --ref main -f scope=all -f revision="$REVISION" \
  -f certificate="$(openssl x509 -in public.pem -outform DER | openssl base64 -A)"
```

Retrieve each job's encrypted artifact within one day, including failed jobs.
Set RUN to the run ID and NAME to the exact artifact name. Use OpenSSL 3 or newer.

```sh
gh run download "$RUN" -n "$NAME" -D "$RUN/$NAME"
cd "$RUN/$NAME" || exit 1
openssl cms -decrypt -binary -inform DER -in evidence.cms -inkey ../../private.pem \
  -recip ../../public.pem -out reports.tar.gz && tar -tzf reports.tar.gz
```

Verify the run, attempt, control commit and candidate in machine.json. Require
complete.json and successful job status. Retain the raw reports privately.
Recompute load and connection results using the candidate's
standalone/CAPACITY.md instructions. Review host.json against both archives
and Linux receipt.json against the saved OCI layout. Record gaps separately.

## Decisions

- Use manual dispatch for #2626 and #2627. Automatic PR runs would repeat long
  measurements and could execute unreviewed changes. Select capacity, packages,
  intel-mac, linux-x64 or linux-arm64 for narrower checks.
- Use one dedicated Apple silicon job for timing. Require at least 80% idle
  CPU before each trial and keep the samples. Separate machines would make
  comparisons harder to interpret. Use the packaged executable for service
  tests and the storage test binary for connection and recovery measurements.
- Build the parent separately for upgrade and rollback. An identical binary
  cannot prove replacement. Linux uses a temporary context on the runner's
  local daemon. No images go to a registry.
- Encrypt reports because artifact access follows repository visibility.
  Use disposable synthetic data only. Never supply production configuration,
  signing keys or provider credentials. Keep raw logs out of public issues.
