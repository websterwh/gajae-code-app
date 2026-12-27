# Embedded GJC SDK upgrades

The standalone CLI and embedded SDK are distinct. The immutable Docker image
contains the app's exact, tested SDK and its reviewed lifecycle patch. Never
replace these packages in a running container.

The SDK upgrade workflow checks the upstream stable GitHub release hourly,
on manual dispatch, or on a repository_dispatch event named gjc-sdk-release
(an upstream integration must explicitly send that event). All three npm
packages must publish the same exact stable version. It replays every existing
patch edit against pristine npm files, recomputes hashes, checks the original
and patched content via the existing applier, compares SDK event declarations,
regenerates runtime and command manifests and dependency notices, and runs
the application verification suite. It commits to main only after verification
and only if the tested base has not changed. It explicitly dispatches the Docker
publisher because a push by GITHUB_TOKEN does not trigger other push workflows.
An image is not published unless its Docker build succeeds.

The event comparison automatically accepts only the exact reviewed addition
or removal of `auto_compaction_end.publicationError?: unknown`, regardless
of version. The runtime handles that legacy diagnostic when present and still
checks the normal failure fields. Tests cover both directions and reject
unrelated changes. Pull requests that edit the adapter or these compatibility
checks also verify the actual upstream candidate before merging.

When a scheduled run finds that a release does not replay, it lists the
conflicting files in the Actions run summary with a warning and passes. The app
stays on its current SDK, and each scheduled run tries again. Pushes, pull requests
and manual runs fail visibly instead. Network, npm and application test failures
always fail the run.

A changed or missing patch anchor, unreviewed SDK event shape, manual command override,
test failure, or permission error stops the upgrade. Review the failing run;
do not weaken the hash contract or infer new event semantics from a rename.
The existing app version remains usable on candidate failure. A failed Docker
build after a verified commit leaves the previous image published. Branch
protection or repository Actions permissions may require configuration before
automated commits or dispatches can work.

Reviewed migration files under `patches/gjc-sdk-lifecycle/ports/` bind the
replacement edits to both exact SDK versions and the previous patch hashes.
For 0.20.0 to 0.22.3, the seven conflicting files were re-anchored against the
upstream tag. The port preserves the new asynchronous transcript publication,
stream consumer-close and credential attribution paths, secure-local frame
admission, gate-drain semantics, and snapshot unlink tracking. The candidate
must still pass the pristine npm replay and full compatibility checks.

For 0.23.4 to 0.24.0, six files were re-anchored. Provider definitions can now
install and be removed asynchronously, and upstream drops those promises on
disconnect and lease expiry, so the host owner retains them. The preset registry
keeps upstream's parsed-state hold until its owned refresh finishes, and the
filesystem-confined discovery paths are preserved.

For 0.24.0 to 0.24.1, one edit in `agent-session.ts` was re-anchored because
upstream reformatted the import it follows to add `normalizeTools`. The other
twelve edits in that file are unchanged. Upstream's new transcript persistence
observer is synchronous and is detached after the session manager closes, which
follows the patch's join of physical session work, so it needs no new owner.

Manual porting remains necessary for genuinely changed lifecycle behavior.
Run the rebase script on a pristine npm ci --ignore-scripts candidate, examine
the reported conflicts, then use the existing exact-hash patch tests and the
SDK event contract tests before accepting an adapted patch. The workflow does
not automatically remove a patch merely because an upstream snippet changed.

For Claude OAuth, keep the `anthropic.ts` admission edit until upstream
decodes both submitted `proxy_` names and named tool choices exactly once.
To retire it, use a reviewed port retaining the other Anthropic edits and run
`bun test server/gjc-sdk-anthropic-admission.bun.test.ts` on that candidate.
Keep this test in the upgrade gate even after retirement.
