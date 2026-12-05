"""
Runs one scheduled job on GitHub Actions between pulling and pushing
the run state.

The run state - data/ plus the text files in reports/ that later runs read
back (report_data.json, executive_sv.json) - lives in its own git repo,
.state.git, whose work tree is this project folder. The code repo ignores
those paths and the state repo tracks only them, so neither sees the
other's files and no code path changes. The .pptx decks (and the .m4a
files of the old spoken briefing) are left out: they are mailed and
uploaded, and nothing reads them back.

    python3 schedule/run_job.py --at 4 daily
    python3 schedule/run_job.py invites

Each run: pull the state, run the job with Stockholm time, then commit and
push what changed. With no remote configured the state is only committed
locally. If the pull fails the job does not run: running on stale state
could fork it or send a report twice.

GitHub's schedule is in UTC and can start late, so Actions fires each job
at both UTC hours that can be its Stockholm hour, and passes --at with the
Stockholm hours the job is due. The run goes ahead only once a due hour
has come and no run has been started since it (data/last_run.json); the
other firing finds it done and skips.

"invites" (mail the app invitations queued in the Worker) runs every five
minutes and
quietly: it is not recorded in last_run.json or on the status page, and
it commits only when someone was mailed.

--test runs the job without touching the shared state: it keeps nothing
and only checks that the push would be accepted.
The workflow pairs it with mail to the sender only, no app upload and a
reply check that leaves the mail unread.

Every real run is reported to the app (PUT /api/ingest/runs/<id>) when it
starts and when it ends, with the job's "!" warning lines, for the status
page's green/yellow/red lights. A run that exits 0 but whose warnings show
that part of it fell (401, 429, 503, "failed") is reported "partial", not
"ok": on 4 Nov a run with 401 on every upload looked green.
"""
import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, time as clock
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATE_GIT = ROOT / ".state.git"
LAST_RUN_PATH = ROOT / "data" / "last_run.json"

sys.path.insert(0, str(ROOT / "src"))
BRANCH = "main"
TIMEZONE = "Europe/Stockholm"

JOBS = {
    "daily": ["src/daily_report.py"],
    "hourly": ["src/hourly_monitor.py"],
    "invites": ["src/app_mail.py", "send-invites"],
    "trends": ["src/trends.py"],
    "authorities": ["src/authorities.py"],
    "forces": ["src/forces.py"],
    "forces_survey": ["src/forces.py", "survey", "--batches", "18"],
    "strikes": ["src/strikes.py", "--with-today"],   # by hand, in the day: this morning's night too
    "forces_images": ["src/forces_db_images.py", "job"],
    "repush": ["src/app_sync.py", "repush"],
    "firms_check": ["src/forces_firms.py", "check"],
    "forces_places": ["src/forces.py", "places", "--debug"],
    "precision_sample": ["src/precision.py", "sample"],
    "og_image": ["src/og_image.py"],
    "telegram": ["src/telegram_log.py"],                 # hourly (telegram.yml): the channel log
    "telegram_stats": ["src/telegram_log.py", "stats"],  # the per-channel figures now
    "telegram_check": ["src/telegram_log.py", "check"],  # which channels answer, saving nothing
    "models_check": ["src/model_providers.py", "check"],
    "guest_check": ["src/guest_check.py"],
    "restore_reports": ["src/app_sync.py", "restore"],
    "incidents": ["src/incidents.py", "run"],  # the incident log from a fresh news search (one light call)
    "acled": ["src/acled.py", "run"],  # ACLED's last 60 days into the incident log (no model call)
    "acled_backfill": ["src/acled.py", "backfill"],  # ACLED from 2022 into the incident log, once
    "acled_check": ["src/acled.py", "check"],  # sign-in and tier only
    "feeds_check": ["src/feed_prefilter.py", "--check-feeds"],  # every feed once, configured and candidates; saves nothing
    "entities_backfill": ["src/entities.py", "backfill"],  # actors in all incidents and events not yet read (Version 3.66)
    "night": ["src/forces_osint.py", "nightly"],  # 01:30: the bases' open sources and Oryx (Version 3.65; no model calls)
    "forces_osint_full": ["src/forces_osint.py", "full"],  # every base, all open sources, once
    "forces_osint_check": ["src/forces_osint.py", "check"],  # one base, every source, saving nothing
    "incidents_backfill": ["src/incidents.py", "backfill"],  # the incident log from all saved reports  # reports the app has but the state lacks  # read the app as a guest: do guests reach it, are they counted  # the reserve models outside Gemini, one tiny call each
}
QUIET_JOBS = {"invites", "forces", "forces_survey", "strikes", "forces_images", "repush", "firms_check", "forces_places", "precision_sample", "og_image", "telegram", "telegram_stats", "telegram_check", "models_check", "guest_check", "restore_reports", "incidents", "incidents_backfill", "acled", "acled_backfill", "acled_check", "feeds_check", "forces_osint_full", "forces_osint_check", "entities_backfill"}   # forces: a manual extra run; the nightly one runs inside daily
HOST = "cloud"

# Jobs whose output belongs in the code repo, not the state repo: the weekly
# image job adds photos and their entries to the foundation database, which
# the app serves as static files. They are committed to the checked-out code
# repo and pushed with the workflow's own token (contents: write).
CODE_JOBS = {
    "forces_images": ["config/forces_db/bases.json", "config/forces_db/systems.json",
                      "webapp/public/forces/systems.json", "webapp/public/forces/units.json",
                      "webapp/public/forces/img"],
    "og_image": ["webapp/public/og"],
}

# What the state repo tracks, as git pathspecs. Named at every add rather
# than kept in an exclude file: the code repo's .gitignore sits in the same
# work tree and ignores data/ and reports/, and it would win over one.
STATE_PATHS = [
    "data", "reports",
    ":(exclude)reports/*.pptx", ":(exclude)reports/*.m4a",
    ":(exclude)reports/superseded", ":(exclude,glob)**/.DS_Store",
    ":(exclude,glob)**/__pycache__",
]

def log(msg: str):
    print(f"[run_job {datetime.now():%Y-%m-%dT%H:%M}] {msg}", flush=True)


def git(*args, check=True) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", f"--git-dir={STATE_GIT}", f"--work-tree={ROOT}", *args],
        cwd=ROOT, check=check, capture_output=True, text=True)


@contextmanager
def state_lock():
    """Serialises git operations on the state repo between jobs that
    overlap on one machine. Held only around git, never around a job."""
    with open(STATE_GIT / "run_job.lock", "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def ensure_state_repo():
    if not STATE_GIT.exists():
        subprocess.run(["git", "init", "--quiet", "--bare", f"--initial-branch={BRANCH}",
                        str(STATE_GIT)], check=True, capture_output=True)
        git("config", "core.bare", "false")
        log("Created the state repo .state.git")
    # Keep git status to the tracked files instead of the whole project.
    git("config", "status.showUntrackedFiles", "no")


def has_remote() -> bool:
    return bool(git("remote", check=False).stdout.strip())


def pull() -> bool:
    if not has_remote():
        return True
    r = git("pull", "--quiet", "--rebase", "--autostash", "origin", BRANCH, check=False)
    if r.returncode != 0:
        log(f"! Could not pull the state from GitHub: {(r.stderr or r.stdout).strip()[:300]}")
        return False
    return True


def commit_and_push(message: str):
    # A pathspec that matches nothing is an error; a fresh machine may not
    # have every folder yet.
    paths = [p for p in STATE_PATHS if p.startswith(":") or (ROOT / p).exists()]
    git("add", "--all", "--force", "--", *paths)
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        return
    git("commit", "--quiet", "-m", message)
    if not has_remote():
        return
    for _ in range(3):
        if git("push", "--quiet", "origin", f"HEAD:{BRANCH}", check=False).returncode == 0:
            return
        # An overlapping run pushed meanwhile: replay this commit on top
        # and try again.
        git("pull", "--quiet", "--rebase", "--autostash", "origin", BRANCH, check=False)
    log("! Could not push the state to GitHub - it is committed locally "
        "and goes up with the next run")


def commit_code(job: str, message: str):
    """Commits a CODE_JOBS job's files to the code repo and pushes them."""
    paths = CODE_JOBS[job]
    code = lambda *a: subprocess.run(["git", *a], cwd=ROOT, capture_output=True, text=True)  # noqa: E731
    code("add", "--", *paths)
    if code("diff", "--cached", "--quiet").returncode == 0:
        log(f"{job}: nothing new for the code repo")
        return
    code("commit", "--quiet", "-m", message)
    for _ in range(3):
        if code("push", "--quiet", "origin", "HEAD").returncode == 0:
            log(f"{job}: pushed to the code repo")
            return
        code("pull", "--quiet", "--rebase", "origin", BRANCH)
    log(f"! {job}: could not push to the code repo")


def check_push_access():
    """A test run tries both pushes without sending anything: the state repo
    (deploy key) and, on Actions, the code repo (checkout's token, which the
    morning run uses for its images)."""
    if has_remote():
        r = git("push", "--dry-run", "origin", f"HEAD:{BRANCH}", check=False)
        log("Push access to the state repo: "
            + ("OK" if r.returncode == 0 else f"FAILED - {r.stderr.strip()[:300]}"))
    if os.environ.get("GITHUB_ACTIONS"):
        r = subprocess.run(["git", "push", "--dry-run", "origin", "HEAD"], cwd=ROOT,
                           capture_output=True, text=True)
        log("Push access to the code repo: "
            + ("OK" if r.returncode == 0 else f"FAILED - {r.stderr.strip()[:300]}"))


def load_last_run() -> dict:
    try:
        return json.loads(LAST_RUN_PATH.read_text())
    except (FileNotFoundError, ValueError):
        return {}


def record_start(job: str, host: str, now: datetime):
    """Written when a job starts, whatever its outcome: a job that fails
    after mailing the report must not be run again by the next firing."""
    runs = load_last_run()
    runs[job] = {"started": now.isoformat(timespec="seconds"), "host": host}
    LAST_RUN_PATH.write_text(json.dumps(runs, indent=2, sort_keys=True) + "\n")


def due_reason(job: str, hours: list, now: datetime):
    """None if the job is due now, else why it is not."""
    passed = [datetime.combine(now.date(), clock(h)) for h in hours if h <= now.hour]
    if not passed:
        return f"not due before {min(hours):02d}:00"
    slot = max(passed)
    last = load_last_run().get(job, {}).get("started")
    if last and datetime.fromisoformat(last) >= slot:
        return f"the {slot:%H:%M} run already started at {last[11:16]}"
    return None


def run_and_watch(script: list) -> tuple:
    """Runs the job with its output passed straight through, and returns
    (exit code, the job's warning lines - those starting with "!")."""
    proc = subprocess.Popen([sys.executable, *script], cwd=ROOT, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            env=dict(os.environ, PYTHONUNBUFFERED="1"))
    warnings = []
    for line in proc.stdout:
        sys.stdout.write(line)
        sys.stdout.flush()
        if line.lstrip().startswith("!") and len(warnings) < 50:
            warnings.append(line.strip()[:500])
    return proc.wait(), warnings


# Warning lines that mean part of the run fell: refused access (401), a
# spent quota (429), an overloaded service (503), or a step that failed.
PARTIAL_MARKERS = re.compile(r"\b(401|429|503)\b|failed|reducerad rapport", re.IGNORECASE)


RECOVERED = re.compile(r"retrying|trying again|again in \d+ minutes", re.I)


def partial_reasons(warnings: list) -> list:
    """The markers (401, 429, 503, failed) found in the job's warning
    lines, each once, in order of first appearance."""
    found = []
    for w in warnings:
        # A warning about a retry is not a failure: the step went on ("JSON
        # parse failed ...; retrying", "503 ...; retrying in 30s"). A switch to
        # the reserve model still counts: it lowers the quality.
        if RECOVERED.search(w):
            continue
        for m in PARTIAL_MARKERS.finditer(w):
            k = m.group(0).lower()
            if k not in found:
                found.append(k)
    return found


def run_status(code: int, warnings: list) -> str:
    """'failed' on a non-zero exit, 'partial' when it exited 0 but the
    warnings show part of it fell, else 'ok'."""
    if code != 0:
        return "failed"
    return "partial" if partial_reasons(warnings) else "ok"


def report_finished(run: dict, push=None):
    """report_run for the final status. An app that does not yet know
    "partial" refuses it (HTTP 400): the run is then sent as "ok" with
    partial: true, so it is not left "running" on the status page."""
    if push is None:
        from app_sync import push_run as push
        CURRENT_RUN.unlink(missing_ok=True)
    try:
        push(run)
        return
    except Exception as e:
        if run.get("status") != "partial" or "400" not in str(e):
            log(f"! Run status upload failed: {e}")
            return
    try:
        push(dict(run, status="ok"))
        log("! The app does not accept status 'partial' yet - sent as ok with partial: true")
    except Exception as e:
        log(f"! Run status upload failed: {e}")


# Version 3.65: the run under way, for a step that runs when GitHub stops
# the job (time limit or cancelled): it reports the run as failed, so it is
# not left "running" on the status page. Outside both repos' trees.
CURRENT_RUN = Path(os.environ.get("RUNNER_TEMP") or "/tmp") / "hm_current_run.json"


def report_cancelled() -> int:
    """`run_job.py --cancelled`: the workflow's `if: cancelled()` step."""
    try:
        run = json.loads(CURRENT_RUN.read_text())
    except (FileNotFoundError, ValueError):
        log("No run under way to report")
        return 0
    final = dict(run, status="failed", exit_code=None,
                 warnings=(run.get("warnings") or []) + ["! Körningen stoppades av GitHub (tidsgräns eller avbruten) innan den var klar"],
                 finished_at=datetime.now().astimezone().isoformat(timespec="seconds"))
    report_finished(final)
    CURRENT_RUN.unlink(missing_ok=True)
    log(f"{run.get('job')} reported as stopped")
    return 0


def report_run(run: dict):
    try:
        CURRENT_RUN.write_text(json.dumps(run))
    except OSError:
        pass
    try:
        from app_sync import push_run
        push_run(run)
    except Exception as e:  # the status page must never stop a run
        log(f"! Run status upload failed: {e}")


def main() -> int:
    # `run_job.py --checkpoint MSG`: a job saving the state mid-run
    # (daily_report.checkpoint), under the same lock as the end of a run.
    if sys.argv[1:] == ["--cancelled"]:
        return report_cancelled()
    if len(sys.argv) == 3 and sys.argv[1] == "--checkpoint":
        if has_remote() or (STATE_GIT / ".git").exists():
            with state_lock():
                commit_and_push(sys.argv[2])
        return 0
    ap = argparse.ArgumentParser()
    ap.add_argument("--at", help="Stockholm hours the job is due, e.g. 1,16")
    ap.add_argument("--test", action="store_true",
                    help="keep no state")
    ap.add_argument("job", choices=sorted(JOBS))
    args = ap.parse_args()
    os.environ["TZ"] = TIMEZONE
    time.tzset()
    if not args.test:
        os.environ["RUN_JOB_CHECKPOINT"] = "1"

    ensure_state_repo()
    with state_lock():
        if not pull():
            return 1
    now = datetime.now()
    if args.job in QUIET_JOBS:
        # Version 3.63: the quiet jobs report their runs too (the app counts
        # how often each job works); they still skip the due check and the
        # start commit.
        qrun = {"id": uuid.uuid4().hex, "job": args.job, "host": HOST,
                "started_at": now.astimezone().isoformat(timespec="seconds"), "status": "running"}
        gh = [os.environ.get(k) for k in ("GITHUB_SERVER_URL", "GITHUB_REPOSITORY", "GITHUB_RUN_ID")]
        if all(gh):
            qrun["log_url"] = "{}/{}/actions/runs/{}".format(*gh)
        if not args.test:
            report_run(qrun)
        code, qwarn = run_and_watch(JOBS[args.job])
        if not args.test:
            report_finished(dict(qrun, status=run_status(code, qwarn), exit_code=code, warnings=qwarn,
                                 finished_at=datetime.now().astimezone().isoformat(timespec="seconds")))
        if not args.test:
            with state_lock():
                commit_and_push(f"{args.job} {now:%Y-%m-%d %H:%M}")
            if args.job in CODE_JOBS and code == 0:
                commit_code(args.job, f"Forces database: weekly images {now:%Y-%m-%d} (to be looked at; see the job's log)")
        else:
            check_push_access()
        return code
    if not args.test:
        if args.at:
            reason = due_reason(args.job, [int(h) for h in args.at.split(",")], now)
            if reason:
                log(f"{args.job} skipped - {reason}")
                return 0
        record_start(args.job, HOST, now)
        # Saved before the job runs, so a run that is killed outright
        # still counts as started.
        with state_lock():
            commit_and_push(f"{args.job} on {HOST} {now:%Y-%m-%d %H:%M} started")
    else:
        log(f"TEST run of {args.job} - nothing is saved")

    run = {"id": uuid.uuid4().hex, "job": args.job, "host": HOST,
           "started_at": now.astimezone().isoformat(timespec="seconds"), "status": "running"}
    gh = [os.environ.get(k) for k in ("GITHUB_SERVER_URL", "GITHUB_REPOSITORY", "GITHUB_RUN_ID")]
    if all(gh):
        run["log_url"] = "{}/{}/actions/runs/{}".format(*gh)
    if not args.test:
        report_run(run)

    code, warnings = run_and_watch(JOBS[args.job])
    if args.job == "hourly":
        # Reports the app has but the state lacks (a morning run stopped
        # after its upload, 17-18 Nov 2026): fetched back, no model calls.
        _, more = run_and_watch(["src/app_sync.py", "restore"])
        warnings = warnings + more
        # The forces night failed this morning (Gemini overloaded): try it
        # again now; `forces.py retry` does nothing when it did not.
        _, more = run_and_watch(["src/forces.py", "retry"])
        warnings = warnings + more
        # The strike map's nights still missing (Google News refused this
        # morning, or the Air Force had not reported yet): fill them now.
        _, more = run_and_watch(["src/strikes.py", "retry"])
        warnings = warnings + more
        # Today's index held as preliminary (the reserve model wrote the
        # morning sweep): scored again on the main model if it answers now.
        _, more = run_and_watch(["src/daily_report.py", "--rescore"])
        warnings = warnings + more
    if args.job == "daily" and code == 0 and not args.test:
        # The day's shareable image (src/og_image.py), into the code repo so
        # the next deploy (deploy.yml runs after this workflow) serves it.
        og, _ = run_and_watch(JOBS["og_image"])
        if og == 0:
            commit_code("og_image", f"Shareable image for {now:%Y-%m-%d}")
    if code != 0:
        log(f"! {args.job} exited with code {code}")
    if not args.test:
        status = run_status(code, warnings)
        final = dict(run, status=status, exit_code=code, warnings=warnings,
                     finished_at=datetime.now().astimezone().isoformat(timespec="seconds"))
        if status == "partial":
            final["partial"] = True
            final["partial_reasons"] = partial_reasons(warnings)
            log(f"! {args.job} finished, but part of it fell ({', '.join(final['partial_reasons'])}) - reported as partial")
        report_finished(final)

    if args.test:
        check_push_access()
        return code

    with state_lock():
        commit_and_push(f"{args.job} on {HOST} {now:%Y-%m-%d %H:%M}"
                        + ("" if code == 0 else f" (exit {code})"))
    return code


if __name__ == "__main__":
    sys.exit(main())
