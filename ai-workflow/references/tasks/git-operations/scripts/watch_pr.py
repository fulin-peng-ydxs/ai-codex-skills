#!/usr/bin/env python3
"""Bounded PR monitoring with separate merge/validation outcomes and resumable checkpoints."""

import argparse
import json
import subprocess
import time
from collections import Counter
from copy import deepcopy
from pathlib import Path

from github_pr import (
    PR_FIELDS,
    SHA_PATTERN,
    QueryFailure,
    checks_snapshot,
    outcome,
    parse_pr_url,
    query_json,
    workflow_run,
)
from pr_state import (
    checkpoint_wait,
    choose_budget,
    private_path,
    save_state,
    seconds,
    start_wait,
)

DEFAULT_TIMEOUT_SECONDS = 1800
DEFAULT_INTERVAL_SECONDS = 60
MAX_SLEEP_SECONDS = 60


def verified_outcome(checks, expected_head):
    """Retain observed failures, but require source identity before claiming success."""
    status = outcome(checks)
    if status == "passed" and any(
        row.get("head_sha") != expected_head or row.get("identity_note") or row.get("diagnostic_error")
        for row in checks
    ):
        return "unverified"
    return status


def replaces_failure(old, row):
    """Only accept a fresh result for the same check or a verified successor."""
    if old["name"] != row["name"] or not row.get("head_sha"):
        return False
    if any(old.get(k) is not None and old[k] != row.get(k)
           for k in ("head_sha", "app_id", "event", "head_branch", "workflow_id")):
        return False
    if old.get("run_id") and old["run_id"] == row.get("run_id"):
        attempt = row.get("current_attempt") or row.get("attempt") or 0
        previous = old.get("current_attempt") or old.get("attempt") or 0
        if attempt != previous:
            return attempt > previous and bool(previous or old.get("link") == row.get("link"))
        if old.get("current_job_id"):
            return (row.get("current_job_id") == old["current_job_id"] or
                    (row.get("link") or "").endswith(f"/job/{old['current_job_id']}"))
        return old.get("link") == row.get("link")
    if old.get("run_id"):
        return bool(old.get("workflow_id") and old.get("event") and old.get("head_branch")
                    and old.get("run_number") and (row.get("run_number") or 0) > old["run_number"])
    if old.get("check_id"):
        return old["check_id"] == row.get("check_id")
    return bool(old.get("link") and old["link"] == row.get("link") and not old.get("identity_note"))


def retain_failures(checks, previous, head):
    for old in previous:
        candidates = [row for row in checks["checks"] if replaces_failure(old, row)]
        if len(candidates) == 1 and verified_outcome(candidates, head) == "passed":
            continue
        same = next((row for row in checks["checks"] if row["bucket"] in {"fail", "cancel"}
                     and row["name"] == old["name"] and row.get("link") == old.get("link")
                     and row["required"] == old["required"]), None)
        if same is not None:
            if not replaces_failure(old, same):
                # An older or incomplete repeat must not overwrite the checkpoint's evidence.
                same.clear()
                same.update(old, retained=True)
            continue
        retained = dict(old, retained=True)
        checks["checks"].append(retained)
        checks["required" if old["required"] else "additional"].append(retained)


def track_unfinished(previous, selected, head):
    """Carry unresolved identities across polls even when the PR rollup omits them."""
    missing = []
    for old in previous:
        candidates = [row for row in selected if (not old["required"] or row["required"])
                      and replaces_failure(old, row)]
        if len(candidates) != 1:
            missing.append(old)
    unfinished = [row for row in selected if row["bucket"] not in {"fail", "cancel"}
                  and verified_outcome([row], head) != "passed"]
    for old in missing:
        if old not in unfinished:
            unfinished.append(old)
    previous[:] = unfinished
    return missing


def tracked_results(runs, failures, errors):
    """Explicitly tracked runs may have no corresponding PR check row."""
    results = []
    for run in runs:
        key = str(run["id"])
        old = failures.get(key)
        bucket = ("pending" if run["status"] != "completed" else
                  "pass" if run["conclusion"] == "success" else
                  "skipping" if run["conclusion"] == "skipped" else "fail")
        if bucket == "fail":
            if not old or run["run_attempt"] > old["run_attempt"]:
                failures[key] = run
        elif old and bucket == "pass":
            if run["run_attempt"] >= old["run_attempt"] and run["id"] not in errors:
                del failures[key]
            else:
                bucket = "fail"
        results.append({"head_sha": run["head_sha"], "bucket": bucket})
    return results


def auto_merge_status(pr):
    """Closed PRs can retain historical requests. Only explicit null means off on an open PR."""
    if pr["state"] != "OPEN":
        return "not_applicable"
    if "autoMergeRequest" not in pr:
        return "unknown"
    request = pr["autoMergeRequest"]
    if request is None:
        return "disabled"
    enabled_at = request.get("enabledAt") if isinstance(request, dict) else None
    if isinstance(enabled_at, str) and enabled_at.strip():
        return "enabled"
    return "unknown"


def unverified_snapshot():
    return {"auto_merge_status": "unknown", "validation_status": "unverified",
            "acceptance_complete": False, "cleanup_allowed": False}


def inspect_pr(pr_url, expected_head, query, *, expected_base=None, scope="required",
               run_ids=(), wait_for_review=False, previous_failures=(), required_names=None,
               unfinished=None, run_failures=None):
    """A platform merge, successful checks and local cleanup are independent facts."""
    pr = query(["pr", "view", pr_url, "--json", PR_FIELDS])
    if not isinstance(pr, dict) or pr.get("state") not in {"OPEN", "CLOSED", "MERGED"}:
        raise QueryFailure("invalid_pr_state")
    head = pr.get("headRefOid")
    if not isinstance(head, str) or not SHA_PATTERN.fullmatch(head):
        raise QueryFailure("missing_pr_head")
    if not isinstance(pr.get("url"), str) or pr["url"].rstrip("/") != pr_url.rstrip("/"):
        raise QueryFailure("pr_identity_mismatch")
    details = {
        **unverified_snapshot(),
        "head_sha": head, "base_branch": pr.get("baseRefName"),
        "head_branch": pr.get("headRefName"), "merge_status": pr["state"].lower(),
        "review_decision": pr.get("reviewDecision"),
    }
    if head.lower() != expected_head.lower():
        return "head_changed", details
    if expected_base and pr.get("baseRefName") != expected_base:
        return "target_changed", details
    details["auto_merge_status"] = auto_merge_status(pr)
    if pr["state"] == "MERGED":
        commit = pr.get("mergeCommit")
        sha = commit.get("oid") if isinstance(commit, dict) else None
        if not isinstance(sha, str) or not SHA_PATTERN.fullmatch(sha) or not pr.get("mergedAt"):
            raise QueryFailure("incomplete_merge_evidence")
        details.update(merge_sha=sha, merged_at=pr["mergedAt"], cleanup_allowed=True)
    elif pr["state"] == "CLOSED":
        return "closed_unmerged", details
    elif not isinstance(pr.get("isDraft"), bool):
        raise QueryFailure("missing_draft_state")
    elif pr["isDraft"]:
        return "draft", details
    elif pr.get("mergeable") == "CONFLICTING":
        return "conflict", details
    elif pr.get("reviewDecision") == "CHANGES_REQUESTED":
        return "changes_requested", details
    elif pr.get("reviewDecision") == "REVIEW_REQUIRED" and not wait_for_review:
        return "review_required", details
    try:
        checks = checks_snapshot(pr_url, expected_head, query, run_ids=run_ids)
    except (QueryFailure, OSError) as error:
        details["diagnostic_error"] = "gh_not_installed" if isinstance(error, FileNotFoundError) else str(error)
        return ("merged" if details["cleanup_allowed"] else "pending"), details
    errors = checks.get("check_errors", [])
    if errors:
        details["check_errors"] = errors
        for error in errors:
            if scope == "all" or error["required"] or error["run_id"] in run_ids or not error["checks"]:
                details["diagnostic_error"] = error["error"]
                break
    elif "diagnostic_error" in checks:
        details["diagnostic_error"] = checks["diagnostic_error"]
    # Names only detect omissions. Passing still requires verified individual checks.
    reported = Counter(item["name"] for item in checks["required"])
    missing = Counter(required_names or {}) - reported
    selected = checks["checks"] if scope == "all" else checks["required"]
    absent = track_unfinished(unfinished, selected, expected_head) if unfinished is not None else []
    missing |= Counter(item["name"] for item in absent if item["required"])
    missing_extra = [item["name"] for item in absent if not item["required"]]
    if missing_extra:
        details["missing_additional_checks"] = sorted(missing_extra)
    if missing:
        details["missing_required_checks"] = sorted(missing.elements())
    if required_names is not None:
        required_names |= reported
    retain_failures(checks, previous_failures, expected_head)
    required_status = verified_outcome(checks["required"], expected_head)
    if missing and required_status in {"passed", "not_reported"}:
        required_status = "unverified"
    additional_status = verified_outcome(checks["additional"], expected_head)
    if missing_extra and additional_status in {"passed", "not_reported"}:
        additional_status = "unverified"
    tracked = [run for run in checks["runs"] if run["id"] in run_ids]
    if run_failures is None:
        run_failures = {}
    run_checks = tracked_results(tracked, run_failures, {error["run_id"] for error in errors})
    if run_failures:
        details["unresolved_runs"] = list(run_failures.values())
    selected_status = verified_outcome([*selected, *run_checks], expected_head)
    if selected_status != "failed":
        if missing or absent or "diagnostic_error" in details or len(tracked) != len(set(run_ids)):
            selected_status = "unverified"
        elif not selected:
            selected_status = "not_reported"
    details.update(
        required_checks_status=required_status, validation_status=selected_status,
        additional_checks_status=additional_status,
        check_counts={bucket: sum(row["bucket"] == bucket for row in checks["checks"])
                      for bucket in ("pass", "pending", "fail", "cancel", "skipping")},
        failed_checks=[row for row in checks["checks"] if row["bucket"] in {"fail", "cancel"}],
        pending_checks=[row for row in checks["checks"] if row["bucket"] == "pending"],
        runs=checks["runs"], ambiguous_check_names=checks["ambiguous_check_names"],
        rerun_guidance=checks["rerun_guidance"],
    )
    if details["cleanup_allowed"]:
        return "merged", details
    if required_status == "failed" or selected_status == "failed":
        return "checks_failed", details
    return "pending", details


def verify_run_replacements(query, pr_url, previous, head, expected_base, old_ids, new_ids):
    """Match distinct runs across commits, including checkpoints without workflow metadata."""
    host, repository, number = parse_pr_url(pr_url)
    pr = query(["pr", "view", pr_url, "--json", PR_FIELDS])
    if (not isinstance(pr, dict) or str(pr.get("url")).rstrip("/") != pr_url.rstrip("/")
            or pr.get("headRefOid") != head
            or (expected_base and pr.get("baseRefName") != expected_base)):
        raise ValueError("cannot verify repair PR identity")

    def targets(ids, sha):
        result = Counter()
        for run_id in ids:
            run = workflow_run(query, host, repository, run_id, sha)
            links = run.get("pull_requests")
            if links and not any(isinstance(link, dict) and link.get("number") == number for link in links):
                raise ValueError("run belongs to a different PR")
            source = run.get("head_repository")
            source_id = source.get("id") if isinstance(source, dict) else None
            workflow, event, branch = run.get("workflow_id"), run.get("event"), run.get("head_branch")
            if (type(source_id) is not int or source_id <= 0 or type(workflow) is not int or workflow <= 0
                    or not isinstance(event, str) or not event or not isinstance(branch, str)
                    or not branch or branch != pr.get("headRefName")):
                raise ValueError("unverified workflow run identity")
            result[source_id, workflow, event, branch] += 1
        return result

    if targets(old_ids, previous["identity"]["head"]) - targets(new_ids, head):
        raise ValueError("narrowing verification requires an explicit user goal change")


def watch_pr(pr_url, expected_head, timeout_seconds=None, interval_seconds=DEFAULT_INTERVAL_SECONDS, *,
             query=query_json, now=time.monotonic, sleep=time.sleep, wall=time.time,
             state=None, state_path=None, ci_timeout=None, ceiling=3600, new_round=False,
             extend=0, expected_base=None, scope="required", run_ids=(), completion="merge",
             wait_for_review=False, emit=None, allow_goal_change=False):
    """Retries and process restarts consume one budget; user limits are never auto-extended."""
    parse_pr_url(pr_url)
    if not SHA_PATTERN.fullmatch(expected_head):
        raise ValueError("expected-head must be a full commit SHA")
    expected_head = expected_head.lower()
    if scope not in {"required", "all"} or completion not in {"merge", "validation"}:
        raise ValueError("invalid monitoring goal")
    if any(isinstance(run, bool) or not isinstance(run, int) or run <= 0 for run in run_ids):
        raise ValueError("run IDs must be positive integers")
    interval_seconds = seconds(interval_seconds)
    state = {} if state is None else state
    if not isinstance(state, dict):
        raise TypeError("invalid state document")
    if state.get("version", 1) != 1:
        raise ValueError("invalid state version")
    previous = state.get("watch", {})
    if not isinstance(previous, dict):
        raise TypeError("invalid watch checkpoint")
    if not isinstance(previous.get("latest", {}), dict):
        raise ValueError("invalid saved PR snapshot")
    old_scope = previous.get("scope")
    selected_scope = {"checks": scope, "run_ids": list(run_ids), "completion": completion}
    goal_change = None
    replacing_runs = False
    if old_scope is not None:
        if (not isinstance(old_scope, dict) or old_scope.get("checks") not in {"required", "all"}
                or old_scope.get("completion") not in {"merge", "validation"}
                or not isinstance(old_scope.get("run_ids"), list)
                or any(type(run) is not int or run <= 0 for run in old_scope["run_ids"])):
            raise ValueError("invalid saved verification scope")
        old_ids, new_ids = set(old_scope["run_ids"]), set(run_ids)
        if new_round and old_ids & new_ids:
            raise ValueError("previous run IDs cannot belong to a new source SHA")
        replacing_runs = new_round and bool(old_ids) and len(new_ids) >= len(old_ids) and not allow_goal_change
        narrowing = (old_scope.get("checks") == "all" and scope != "all") or (
            old_scope.get("completion") == "validation" and completion != "validation"
        ) or (not old_ids.issubset(new_ids) and not replacing_runs)
        if narrowing and not allow_goal_change:
            raise ValueError("narrowing verification requires an explicit user goal change")
        if narrowing:
            if not isinstance(state.get("goal_changes", []), list):
                raise ValueError("invalid goal-change history")
            # A removed run may disappear entirely from the next snapshot. Keep
            # the old conclusion and its SHA/run/attempt before replacing latest.
            goal_change = deepcopy({
                "previous": old_scope, "current": selected_scope,
                "identity": previous.get("identity"),
                "last_status": previous.get("last_status"),
                "latest": previous.get("latest"),
            })
            # An outage leaves the only CI evidence in a rotating checkpoint.
            # Archive it under its own scope without changing the latest status.
            if "runs" not in previous.get("latest", {}) and "last_checks" in previous:
                goal_change["last_checks"] = deepcopy(previous["last_checks"])
    original_base = previous.get("base_branch")
    if expected_base and original_base and expected_base != original_base:
        raise ValueError("target branch changed in the saved watch")
    # Stage the new budget and source until the replacement is proven.
    if replacing_runs:
        original_state = state
        state = deepcopy(state)
    context = state.setdefault("context", {"pr_url": pr_url, "source_sha": expected_head})
    if not isinstance(context, dict) or context.get("pr_url") != pr_url:
        raise ValueError("state belongs to a different PR")
    allowed = context.get("allowed_commits")
    if allowed is not None and (
        not isinstance(allowed, list) or expected_head not in allowed
        or any(not isinstance(sha, str) or not SHA_PATTERN.fullmatch(sha) for sha in allowed)
    ):
        raise ValueError("source is outside the reviewed commit list")
    if context.get("source_sha") != expected_head:
        if not new_round or context.get("merge_sha"):
            raise ValueError("source SHA changed outside a verified open-PR repair round")
        context["source_sha"] = expected_head
    if new_round and context.get("merge_sha"):
        raise ValueError("a merged PR cannot start a new source round")
    state.setdefault("version", 1)
    state.setdefault("phase", "watching")
    if state["phase"] == "preparing":
        state["phase"] = "watching"
    budget, basis = choose_budget(timeout_seconds, ci_timeout, ceiling)
    started = now()
    deadline = start_wait(state, {"url": pr_url, "head": expected_head}, budget, basis,
                          wall(), started, new_round=new_round, extend=extend)
    record = state["watch"]
    # Older checkpoints keep their last valid CI snapshot separately during an outage.
    prior = record.get("latest", {})
    if "runs" not in prior:
        prior = record.get("last_checks", {}).get("latest", {})
    unresolved = record.get("unresolved_failures", prior.get("failed_checks", []))
    unfinished = [row for row in record.get("unfinished_checks", prior.get("pending_checks", []))
                  if row["required"] or scope == "all"]
    run_failures = {str(run["id"]): run for run in record.get("unresolved_runs", prior.get("runs", []))
                    if run["id"] in run_ids and run["status"] == "completed"
                    and run["conclusion"] not in {"success", "skipped"}}
    required_names = Counter(record.get("required_names", {}))
    saved_base = record.get("base_branch") or original_base
    if expected_base and saved_base and expected_base != saved_base:
        raise ValueError("target branch changed in the saved watch")
    expected_base = expected_base or saved_base
    if goal_change is not None:
        state.setdefault("goal_changes", []).append(goal_change)
    polls, failures = 0, 0
    details = unverified_snapshot()

    def report_progress(status):
        signature = json.dumps({"status": status, **details}, sort_keys=True)
        if emit and signature != record.get("progress_signature"):
            emit({"event": "progress", "status": status, **details})
        record["progress_signature"] = signature

    def persist():
        # Keep the last CI evidence with its own scope, never as a fresh result.
        latest = record.get("latest", {})
        if "runs" not in details and "runs" in latest and not latest.get("reason"):
            record["last_checks"] = {"scope": record.get("scope"), "latest": latest}
        record["required_names"] = dict(required_names)
        record["unresolved_failures"] = unresolved
        record["unfinished_checks"] = unfinished
        record["unresolved_runs"] = list(run_failures.values())
        record["scope"] = selected_scope
        record["latest"] = details
        checkpoint_wait(state, deadline, now())
        if state_path is not None:
            save_state(state_path, state)

    def finish(status, code):
        record["last_status"] = status
        persist()
        return code, {
            "status": status, "pr_url": pr_url, "completion_goal": completion,
            "verification_scope": selected_scope,
            "elapsed_seconds": round(now() - started, 2), "polls": polls,
            "remaining_seconds": round(max(0, deadline - now()), 2), **details,
        }

    def bounded_query(arguments):
        remaining = deadline - now()
        if remaining <= 0:
            raise QueryFailure("deadline_reached")
        return query(arguments, min(30, remaining))

    if replacing_runs:
        try:
            verify_run_replacements(bounded_query, pr_url, previous, expected_head, expected_base,
                                    old_ids, new_ids)
        except QueryFailure as error:
            raise ValueError(f"cannot verify replacement runs: {error}") from error
        original_state.update(state)
        state = original_state

    persist()
    while now() < deadline:
        polls += 1
        try:
            status, current = inspect_pr(
                pr_url, expected_head, bounded_query, expected_base=expected_base,
                scope=scope, run_ids=run_ids, wait_for_review=wait_for_review,
                previous_failures=unresolved, required_names=required_names,
                unfinished=unfinished, run_failures=run_failures,
            )
            if "failed_checks" in current:
                unresolved = current["failed_checks"]
            elif unresolved:
                current["unresolved_failures"] = unresolved
            details = current
            failures = failures + 1 if current.get("diagnostic_error") else 0
            if status not in {"head_changed", "target_changed"}:
                expected_base = expected_base or details.get("base_branch")
                record["base_branch"] = expected_base
            if details.get("cleanup_allowed"):
                context.update(merge_sha=details["merge_sha"], merged_at=details["merged_at"])
                if state["phase"] == "watching":
                    state["phase"] = "pending"
            details["acceptance_complete"] = details.get("validation_status") == "passed"
            report_progress(status)
            persist()
            if status == "merged" and (completion == "merge" or details["acceptance_complete"]):
                return finish("merged", 0)
            if details.get("diagnostic_error") == "gh_not_installed":
                details["reason"] = "gh_not_installed"
                return finish("query_error", 2)
            if failures >= 3:
                return finish("query_error", 2)
            if status == "merged":
                if details.get("validation_status") in {"failed", "incomplete"}:
                    return finish("validation_failed", 1)
            elif status == "review_required":
                return finish(status, 3)
            elif status != "pending":
                return finish(status, 1)
        except FileNotFoundError:
            details = {**unverified_snapshot(), "reason": "gh_not_installed"}
            return finish("query_error", 2)
        except (QueryFailure, OSError) as error:
            failures += 1
            details = {**unverified_snapshot(), "reason": str(error)}
            report_progress("query_error")
            persist()
            if failures >= 3:
                return finish("query_error", 2)
        # Keep wakeups bounded without making extra API calls between polls.
        next_poll = min(deadline, now() + interval_seconds)
        remaining = next_poll - now()
        while remaining > 0:
            sleep(min(MAX_SLEEP_SECONDS, remaining))
            remaining = next_poll - now()
    return finish("timeout", 8)


def positive_seconds(value):
    try:
        return seconds(float(value))
    except (ValueError, TypeError) as error:
        raise argparse.ArgumentTypeError(str(error)) from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pr_url")
    parser.add_argument("--expected-head", required=True)
    parser.add_argument("--expected-base")
    parser.add_argument("--timeout-seconds", type=positive_seconds)
    parser.add_argument("--ci-timeout-seconds", type=positive_seconds)
    parser.add_argument("--max-wait-seconds", type=positive_seconds, default=3600)
    parser.add_argument("--interval-seconds", type=positive_seconds, default=DEFAULT_INTERVAL_SECONDS,
                        help="Seconds between PR polls (default: %(default)s). Does not extend the deadline.")
    parser.add_argument("--state", type=Path)
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--new-round", action="store_true")
    parser.add_argument("--extend-seconds", type=positive_seconds, default=0)
    parser.add_argument("--checks-scope", choices=("required", "all"), default="required")
    parser.add_argument("--run-id", type=int, action="append", default=[])
    parser.add_argument("--completion", choices=("merge", "validation"), default="merge")
    parser.add_argument("--wait-for-review", action="store_true")
    parser.add_argument("--progress", action="store_true")
    parser.add_argument("--allow-goal-change", action="store_true")
    args = parser.parse_args()
    try:
        path = private_path(args.repo, args.state) if args.state else None
        state = json.loads(path.read_text()) if path and path.exists() else None
        emit = (lambda event: print(json.dumps(event, ensure_ascii=False), flush=True)) if args.progress else None
        code, result = watch_pr(
            args.pr_url, args.expected_head, args.timeout_seconds, args.interval_seconds,
            state=state, state_path=path, ci_timeout=args.ci_timeout_seconds,
            ceiling=args.max_wait_seconds, new_round=args.new_round, extend=args.extend_seconds,
            expected_base=args.expected_base, scope=args.checks_scope, run_ids=tuple(args.run_id),
            completion=args.completion, wait_for_review=args.wait_for_review, emit=emit,
            allow_goal_change=args.allow_goal_change,
        )
    except KeyboardInterrupt:
        code, result = 130, {"status": "interrupted", "pr_url": args.pr_url}
    except (ValueError, TypeError, OSError, subprocess.SubprocessError) as error:
        code, result = 2, {"status": "query_error", "reason": str(error)}
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
