"""Behavioral GitHub fixtures cover outcomes, CI identities and one resumable deadline."""

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location('watch_pr', SCRIPTS / 'watch_pr.py')
watcher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(watcher)
HEAD, MERGE = 'a' * 40, 'b' * 40
PR_URL = 'https://github.com/example/project/pull/1'


def snapshot(**changes):
    return {'url': PR_URL, 'state': 'OPEN', 'headRefOid': HEAD, 'headRefName': 'codex/task',
            'baseRefName': 'main', 'isDraft': False, 'mergeable': 'MERGEABLE',
            'reviewDecision': '', **changes}


def merged(**changes):
    return snapshot(**{'state': 'MERGED', 'mergeCommit': {'oid': MERGE},
                       'mergedAt': '2026-11-25T10:00:00Z', **changes})


def check(bucket='pass', run=1, name='gate'):
    return {'name': name, 'bucket': bucket,
            'link': f'https://github.com/example/project/actions/runs/{run}/job/{run}0'}


def frame(pr=None, checks=None, required=None, **extra):
    checks = [check()] if checks is None else checks
    return {'pr': snapshot() if pr is None else pr, 'checks': checks,
            'required': checks if required is None else required, **extra}


class FakeClock:
    def __init__(self, elapsed=0):
        self.elapsed, self.sleeps = elapsed, []

    def now(self):
        return self.elapsed

    def wall(self):
        return 1000 + self.elapsed

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.elapsed += seconds


class GitHub:
    def __init__(self, frames):
        self.frames, self.index, self.calls, self.current = frames, 0, [], None

    def query(self, arguments, timeout):
        self.calls.append((arguments, timeout))
        if arguments[:2] == ['pr', 'view']:
            self.current = self.frames[min(self.index, len(self.frames) - 1)]
            self.index += 1
            if isinstance(self.current, Exception):
                raise self.current
            return self.current['pr']
        data = self.current
        if data.get('metadata_error'):
            raise data['metadata_error']
        if arguments[:2] == ['pr', 'checks']:
            return data['required' if '--required' in arguments else 'checks']
        path = arguments[1]
        if '/check-runs?' in path:
            rows = [{'id': i + 1, 'name': row['name'], 'details_url': row['link'],
                     'head_sha': data.get('check_sha', HEAD), 'app': {'id': 15368},
                     'status': 'in_progress' if row['bucket'] == 'pending' else 'completed',
                     'conclusion': data.get('check_conclusion', {
                         'pass': 'success', 'fail': 'failure', 'cancel': 'cancelled',
                         'skipping': 'skipped', 'pending': None}[row['bucket']])}
                    for i, row in enumerate(data['checks'])]
            return [{'check_runs': rows}]
        if '/attempts/' in path:
            run = int(path.split('/runs/')[1].split('/')[0])
            if data.get('jobs_error') and data.get('error_run', run) == run:
                raise data['jobs_error']
            case = next((row for row in data['checks'] if f'/runs/{run}/' in row['link']), check())
            pending = case['bucket'] == 'pending'
            job = {'id': run * 10, 'name': case['name'],
                   'status': 'in_progress' if pending else 'completed',
                   'conclusion': {'pass': 'success', 'fail': 'failure', 'cancel': 'cancelled',
                                  'skipping': 'skipped', 'pending': None}[case['bucket']]}
            return [{'jobs': data.get('jobs', [job])}]
        if '/actions/runs/' in path:
            run = int(path.rsplit('/', 1)[1])
            rows = [row for row in data['checks'] if f'/runs/{run}/' in row['link']]
            pending = any(row['bucket'] == 'pending' for row in rows)
            failed = any(row['bucket'] in {'fail', 'cancel'} for row in rows)
            return {'id': run, 'head_sha': data.get('run_sha', HEAD),
                    'run_attempt': data.get('attempt', 1),
                    'event': 'push' if run == 1 else 'pull_request',
                    'head_branch': 'codex/task',
                    'status': 'in_progress' if pending else 'completed',
                    'conclusion': None if pending else 'failure' if failed else 'success'}
        if path.endswith('/status'):
            return {'sha': HEAD, 'statuses': data.get('statuses', [])}
        raise AssertionError(arguments)


class WatchTests(unittest.TestCase):
    def run_watch(self, frames, *, timeout=1800, clock=None, **options):
        github, clock = GitHub(frames), clock or FakeClock()
        code, result = watcher.watch_pr(
            PR_URL, HEAD, timeout, query=github.query, now=clock.now, wall=clock.wall,
            sleep=clock.sleep, **options,
        )
        return code, result, clock, github.calls

    def test_only_actual_merge_allows_local_cleanup(self):
        code, result, clock, _ = self.run_watch([frame(), frame(merged())])
        self.assertEqual((code, result['status'], result['merge_sha']), (0, 'merged', MERGE))
        self.assertTrue(result['cleanup_allowed'])
        self.assertTrue(result['acceptance_complete'])
        self.assertEqual(clock.sleeps, [60])

    def test_long_poll_interval_does_not_query_on_each_wakeup(self):
        for pr, status, exit_code in (
            (merged(), 'merged', 0),
            (merged(headRefOid='c' * 40), 'head_changed', 1),
            (merged(baseRefName='release'), 'target_changed', 1),
        ):
            with self.subTest(status=status):
                code, result, clock, calls = self.run_watch(
                    [frame(), frame(pr)], timeout=300, interval_seconds=90, expected_base='main')
                self.assertEqual((code, result['status']), (exit_code, status))
                self.assertEqual(result['cleanup_allowed'], status == 'merged')
                self.assertEqual(clock.sleeps, [60, 30])
                self.assertEqual(result['polls'], 2)
                self.assertTrue(all(0 < timeout <= 30 for _, timeout in calls))

    def test_long_interval_respects_deadline_and_does_not_extend_on_resume(self):
        state = {}
        code, result, clock, _ = self.run_watch(
            [frame(), frame(merged())], state=state, timeout=125, interval_seconds=180)
        self.assertEqual((code, result['status'], result['polls']), (8, 'timeout', 1))
        self.assertEqual(clock.sleeps, [60, 60, 5])
        self.assertFalse(result['cleanup_allowed'])
        code, result, _, calls = self.run_watch(
            [frame(merged())], state=state, clock=clock, interval_seconds=15)
        self.assertEqual((code, result['polls'], calls), (8, 0, []))

    def test_invalid_poll_intervals_are_rejected_before_monitoring(self):
        for interval in (0, -1, float('inf'), float('nan'), True):
            with self.subTest(interval=interval), self.assertRaises((TypeError, ValueError)):
                self.run_watch([frame(merged())], interval_seconds=interval)

    def test_no_reported_checks_are_not_called_successful_checks(self):
        code, result, clock, _ = self.run_watch([frame(checks=[])], timeout=65)
        self.assertEqual((code, result['status']), (8, 'timeout'))
        self.assertEqual(result['validation_status'], 'not_reported')
        self.assertEqual(clock.sleeps, [60, 5])

    def test_merged_with_running_extra_check_is_reported_separately(self):
        gate, extra = check(), check('pending', 2, 'browser')
        code, result, _, _ = self.run_watch([frame(merged(), [gate, extra], [gate])])
        self.assertEqual(code, 0)
        self.assertEqual(result['required_checks_status'], 'passed')
        self.assertEqual(result['additional_checks_status'], 'pending')
        self.assertEqual(result['pending_checks'][0]['run_id'], 2)

    def test_validation_goal_waits_after_merge_until_all_scoped_checks_finish(self):
        gate, extra = check(), check('pending', 2, 'browser')
        code, result, clock, _ = self.run_watch([
            frame(merged(), [gate, extra], [gate]),
            frame(merged(), [gate, check('pass', 2, 'browser')], [gate]),
        ], scope='all', completion='validation')
        self.assertEqual(code, 0)
        self.assertTrue(result['acceptance_complete'])
        self.assertEqual(clock.sleeps, [60])

    def test_failure_after_merge_does_not_erase_merge_proof(self):
        for bucket in ('fail', 'cancel', 'skipping'):
            with self.subTest(bucket=bucket):
                code, result, _, _ = self.run_watch(
                    [frame(merged(), [check(bucket)])], completion='validation')
                self.assertEqual((code, result['status']), (1, 'validation_failed'))
                self.assertEqual(result['merge_status'], 'merged')
                self.assertTrue(result['cleanup_allowed'])
                self.assertFalse(result['acceptance_complete'])

    def test_timeout_after_merge_retains_proof_and_pending_validation(self):
        code, result, _, _ = self.run_watch(
            [frame(merged(), [check('pending')])], timeout=10, completion='validation')
        self.assertEqual((code, result['status']), (8, 'timeout'))
        self.assertEqual(result['merge_sha'], MERGE)
        self.assertEqual(result['validation_status'], 'pending')

    def test_failed_required_check_stops_before_redundant_rerun_or_wait(self):
        for bucket in ('fail', 'cancel'):
            code, result, clock, _ = self.run_watch([frame(checks=[check(bucket)])])
            self.assertEqual((code, result['status']), (1, 'checks_failed'))
            self.assertFalse(clock.sleeps)
            self.assertEqual(result['failed_checks'][0]['run_id'], 1)
            self.assertEqual(result['rerun_guidance'], 'verify_event_sha_attempt_and_failure_stage')

    def test_duplicate_names_keep_event_run_attempt_and_failed_identity(self):
        rows = [check('fail', 1), check('pass', 2)]
        code, result, _, _ = self.run_watch([frame(checks=rows, attempt=3)])
        self.assertEqual(code, 1)
        self.assertEqual(result['ambiguous_check_names'], ['gate'])
        self.assertEqual(result['failed_checks'][0]['event'], 'push')
        self.assertEqual(result['failed_checks'][0]['attempt'], 3)
        self.assertEqual(result['failed_checks'][0]['head_sha'], HEAD)
        self.assertEqual({run['event'] for run in result['runs']}, {'push', 'pull_request'})

    def test_shared_dashboard_does_not_replace_security_failure_with_lint_success(self):
        rows = [dict(check('fail', name='security'), link='https://ci.example.test/dashboard'),
                dict(check('pass', name='lint'), link='https://ci.example.test/dashboard')]
        code, result, _, _ = self.run_watch([frame(checks=rows)])
        self.assertEqual((code, result['validation_status']), (1, 'failed'))
        self.assertEqual(result['failed_checks'][0]['name'], 'security')
        self.assertEqual(result['failed_checks'][0]['check_id'], 1)

    def test_ambiguous_same_name_dashboard_is_unverified_instead_of_selecting_one_app(self):
        row = dict(check(), link='https://ci.example.test/dashboard')
        code, result, _, _ = self.run_watch([frame(merged(), [row, row])])
        self.assertEqual(code, 0)
        self.assertEqual(result['validation_status'], 'unverified')
        self.assertFalse(result['acceptance_complete'])

    def test_cached_cli_success_cannot_hide_fresh_check_failure(self):
        code, result, _, _ = self.run_watch([frame(check_conclusion='failure')])
        self.assertEqual((code, result['validation_status']), (1, 'failed'))
        self.assertEqual(result['failed_checks'][0]['reported_bucket'], 'pass')

    def test_required_and_additional_success_each_require_verified_identity(self):
        gate, extra = check(), check(run=2, name='browser')
        for ambiguous in ('required', 'additional'):
            for scope in ('required', 'all'):
                with self.subTest(ambiguous=ambiguous, scope=scope):
                    rows = [gate, gate, extra] if ambiguous == 'required' else [gate, extra, extra]
                    code, result, _, _ = self.run_watch(
                        [frame(merged(), rows, [gate])], scope=scope)
                    self.assertEqual(code, 0)
                    self.assertEqual(result['required_checks_status'],
                                     'unverified' if ambiguous == 'required' else 'passed')
                    self.assertEqual(result['additional_checks_status'],
                                     'unverified' if ambiguous == 'additional' else 'passed')
                    selected_verified = ambiguous == 'additional' and scope == 'required'
                    self.assertEqual(result['validation_status'],
                                     'passed' if selected_verified else 'unverified')
                    self.assertEqual(result['acceptance_complete'], selected_verified)

    def test_ambiguous_failure_remains_failed_in_each_check_group(self):
        gate, extra = check(), check('fail', 2, 'browser')
        for required in ([gate], [gate, extra]):
            with self.subTest(required=required):
                _, result, _, _ = self.run_watch(
                    [frame(merged(), [gate, extra, extra], required)], scope='all')
                self.assertEqual(result['validation_status'], 'failed')
                self.assertEqual(result['required_checks_status'],
                                 'failed' if extra in required else 'passed')
                self.assertEqual(result['additional_checks_status'],
                                 'not_reported' if extra in required else 'failed')

    def test_old_success_cannot_prove_current_rerun_passed(self):
        for status, conclusion, expected in (
            ('in_progress', None, 'pending'), ('completed', 'failure', 'failed'),
            ('completed', 'success', 'unverified'),
        ):
            for required in (True, False):
                with self.subTest(status=status, conclusion=conclusion, required=required):
                    old = check()
                    job = {'id': 99, 'name': 'gate', 'status': status, 'conclusion': conclusion}
                    case = frame(merged(), [old], [old] if required else [], jobs=[job], attempt=2)
                    code, result, _, _ = self.run_watch(
                        [case], scope='all', completion='validation', timeout=5)
                    self.assertNotEqual(code, 0)
                    self.assertEqual(result['validation_status'], expected)
                    self.assertTrue(result['cleanup_allowed'])
                    self.assertFalse(result['acceptance_complete'])

    def test_missing_failed_check_survives_resume_and_unrelated_success(self):
        state, gate = {}, check()
        for extra in ([check('fail', 2, 'browser')], [], [check('pass', 3, 'browser')]):
            state = json.loads(json.dumps(state))
            code, result, _, _ = self.run_watch(
                [frame(merged(), [gate, *extra], [gate])], scope='all',
                completion='validation', state=state)
            self.assertEqual((code, result['validation_status']), (1, 'failed'))
            self.assertEqual(result['failed_checks'][0]['run_id'], 2)
        rerun = dict(check('pass', 2, 'browser'), link=check(run=2)['link'][:-2] + '99')
        jobs = [{'id': i, 'name': name, 'status': 'completed', 'conclusion': 'success'}
                for i, name in [(10, 'gate'), (99, 'browser')]]
        code, result, _, _ = self.run_watch(
            [frame(merged(), [gate, rerun], [gate], attempt=2, jobs=jobs)],
            scope='all', completion='validation', state=state)
        self.assertEqual((code, result['failed_checks']), (0, []))
        self.assertEqual(state['watch']['unresolved_failures'], [])

    def test_replacement_requires_a_newer_run_of_the_same_workflow(self):
        old = dict(check('fail'), head_sha=HEAD, run_id=1, app_id=12, event='push',
                   head_branch='task', workflow_id=7, run_number=4)
        new = dict(old, **check('pass', 2), run_id=2, run_number=5)
        self.assertTrue(watcher.replaces_failure(old, new))
        for key, value in [('workflow_id', 8), ('app_id', 13), ('event', 'pull_request'),
                           ('run_number', 3), ('head_sha', MERGE), ('head_branch', 'other')]:
            self.assertFalse(watcher.replaces_failure(old, {**new, key: value}))

    def test_jobs_query_failure_preserves_confirmed_failure_and_merge(self):
        case = frame(merged(), [check('fail')], jobs_error=watcher.QueryFailure('jobs_unavailable'))
        code, result, _, _ = self.run_watch([case], completion='validation')
        self.assertEqual((code, result['validation_status']), (1, 'failed'))
        self.assertEqual(result['failed_checks'][0]['head_sha'], HEAD)
        self.assertEqual(result['diagnostic_error'], 'jobs_unavailable')
        self.assertTrue(result['cleanup_allowed'])
        code, result, _, _ = self.run_watch([case], completion='merge')
        self.assertEqual(code, 0)
        self.assertFalse(result['acceptance_complete'])

    def test_resumed_failure_keeps_actual_job_and_attempt_through_stale_results(self):
        job = {'id': 99, 'name': 'gate', 'status': 'completed', 'conclusion': 'failure'}
        state = {}
        for case in (frame(merged(), attempt=2, jobs=[job]), frame(merged(), attempt=1),
                     frame(merged(), [check('fail')], jobs_error=watcher.QueryFailure('offline')),
                     frame(merged(), attempt=1)):
            state = json.loads(json.dumps(state))
            code, result, _, _ = self.run_watch([case], state=state, completion='validation')
            self.assertEqual((code, result['validation_status']), (1, 'failed'))
            failure = result['failed_checks'][0]
            self.assertEqual((failure['current_attempt'], failure['current_job_id']), (2, 99))
        rerun = dict(check(), link=check()['link'][:-2] + '100')
        code, result, _, _ = self.run_watch(
            [frame(merged(), [rerun], attempt=3, jobs=[dict(job, id=100, conclusion='success')])],
            state=state, completion='validation')
        self.assertEqual((code, result['failed_checks']), (0, []))

    def test_failed_attempt_is_not_downgraded_by_missing_jobs_or_older_failure(self):
        state = {}
        for case in (frame(merged(), [check('fail')], attempt=3),
                     frame(merged(), [check('fail')], jobs_error=watcher.QueryFailure('offline')),
                     frame(merged(), [check('fail')], attempt=2), frame(merged(), attempt=1)):
            code, result, _, _ = self.run_watch([case], state=state, completion='validation')
            self.assertEqual((code, result['validation_status']), (1, 'failed'))
            self.assertEqual(result['failed_checks'][0]['attempt'], 3)

    def test_pending_identity_survives_disappearance_and_unrelated_same_name(self):
        gate, browser = check(run=3), check('pending', 2, 'browser')
        unrelated = check('pass', 1, 'browser')
        for required, scope in ((False, 'all'), (True, 'required'), (True, 'all')):
            with self.subTest(required=required, scope=scope):
                state = {}
                first = frame(checks=[gate, browser], required=None if required else [gate])
                missing = frame(merged(), [gate])
                other = frame(merged(), [gate, unrelated], None if required else [gate])
                for rows in ([first, missing], [other]):
                    state = json.loads(json.dumps(state))
                    code, result, _, _ = self.run_watch(
                        rows, scope=scope, completion='validation', state=state, timeout=65,
                        extend=60 if state else 0)
                    self.assertGreater(result['polls'], 0)
                    self.assertFalse(result['acceptance_complete'])
                    self.assertEqual(result['validation_status'], 'unverified')
                    self.assertNotEqual(code, 0)

    def test_missing_additional_check_recovers_or_leaves_scope_by_explicit_change(self):
        gate, browser = check(), check('pending', 2, 'browser')
        for narrow in (False, True):
            state = {}
            code, _, _, _ = self.run_watch(
                [frame(checks=[gate, browser], required=[gate]), frame(merged(), [gate])],
                state=state, scope='all', completion='validation', timeout=65)
            self.assertEqual(code, 8)
            latest = [gate] if narrow else [gate, check('pass', 2, 'browser')]
            code, result, _, _ = self.run_watch(
                [frame(merged(), latest, [gate])], state=json.loads(json.dumps(state)), extend=60,
                scope='required' if narrow else 'all', allow_goal_change=narrow, completion='validation')
            self.assertEqual((code, result['acceptance_complete']), (0, True))

    def test_diagnostic_errors_only_block_their_verification_scope(self):
        gate, extra = check(), check('pass', 2, 'browser')
        for scope, tracked, affected, expected in (
            ('required', (), 2, 0), ('all', (), 2, 2), ('required', (2,), 2, 2),
            ('required', (), 1, 2), ('required', (9,), 9, 2),
        ):
            with self.subTest(scope=scope, tracked=tracked, affected=affected):
                case = frame(merged(), [gate, extra], [gate], error_run=affected,
                             jobs_error=watcher.QueryFailure('offline'))
                code, result, _, _ = self.run_watch(
                    [case], scope=scope, run_ids=tracked, completion='validation')
                self.assertEqual(code, expected)
                self.assertEqual(result['acceptance_complete'], expected == 0)
                if affected == 2:
                    self.assertEqual(result['additional_checks_status'], 'unverified')
                    self.assertEqual(result['required_checks_status'], 'passed')
                self.assertIn('offline', json.dumps(result))

    def test_additional_outage_does_not_stop_waiting_for_merge(self):
        gate, extra = check(), check('pass', 2, 'browser')
        case = frame(checks=[gate, extra], required=[gate], error_run=2,
                     jobs_error=watcher.QueryFailure('offline'))
        code, result, _, _ = self.run_watch([case] * 3 + [dict(case, pr=merged())])
        self.assertEqual((code, result['polls']), (0, 4))

    def test_commit_status_outage_is_scoped_but_check_index_outage_is_global(self):
        gate = check()
        extra = dict(check(name='external'), link='https://ci.example.test/build')
        for scope, global_error, expected in (('required', False, 0), ('all', False, 2),
                                             ('required', True, 2)):
            gh = GitHub([frame(merged(), [gate, extra], [gate])])
            clock = FakeClock()

            def query(args, timeout):
                if args[1].endswith('/status'):
                    raise watcher.QueryFailure('status offline')
                if '/check-runs?' in args[1]:
                    if global_error:
                        raise watcher.QueryFailure('index offline')
                    return [{'check_runs': gh.query(args, timeout)[0]['check_runs'][:1]}]
                return gh.query(args, timeout)

            code, result = watcher.watch_pr(
                PR_URL, HEAD, 180, scope=scope, completion='validation',
                query=query, now=clock.now, wall=clock.wall, sleep=clock.sleep)
            self.assertEqual(code, expected)
            self.assertEqual(result['acceptance_complete'], expected == 0)

    def test_wrong_source_is_not_saved_as_the_expected_check_identity(self):
        code, result, _, _ = self.run_watch(
            [frame(merged(), check_sha=MERGE), frame(merged())], completion='validation', timeout=65)
        self.assertEqual((code, result['polls'], result['validation_status']), (0, 2, 'passed'))

    def test_tracked_run_without_rollup_cannot_revert_to_an_older_success(self):
        state = {}
        for attempt, conclusion, expected in ((3, 'failure', 1), (1, 'success', 1), (4, 'success', 0)):
            gh, clock = GitHub([frame(merged())]), FakeClock()

            def query(args, timeout):
                data = gh.query(args, timeout)
                if args[1].endswith('/actions/runs/9'):
                    return dict(data, run_attempt=attempt, conclusion=conclusion)
                return data

            state = json.loads(json.dumps(state))
            code, result = watcher.watch_pr(
                PR_URL, HEAD, 180, run_ids=(9,), completion='validation', state=state,
                query=query, now=clock.now, wall=clock.wall, sleep=clock.sleep)
            self.assertEqual(code, expected)
            self.assertEqual(result['acceptance_complete'], expected == 0)

    def test_tracked_success_cannot_mask_a_disappearing_required_check(self):
        gate, browser = check(), check('pending', 2, 'browser')
        for scope in ('required', 'all'):
            code, result, _, _ = self.run_watch(
                [frame(checks=[gate, browser]), frame(merged(), [gate])],
                scope=scope, completion='validation', run_ids=(42,), timeout=65)
            self.assertEqual((code, result['validation_status']), (8, 'unverified'))
            self.assertEqual(result['missing_required_checks'], ['browser'])
            self.assertFalse(result['acceptance_complete'])

    def test_tracked_success_does_not_replace_unreported_checks(self):
        for scope in ('all', 'required'):
            code, result, _, _ = self.run_watch(
                [frame(merged(), [])], timeout=5, scope=scope, run_ids=(42,), completion='validation')
            self.assertEqual((code, result['validation_status']), (8, 'not_reported'))
            self.assertFalse(result['acceptance_complete'])

    def test_old_attempt_is_not_relabelled_with_the_current_attempt_number(self):
        code, result, _, _ = self.run_watch([frame(
            checks=[check('fail')], attempt=2,
            jobs=[{'id': 99, 'name': 'new attempt', 'conclusion': 'success'}])])
        self.assertEqual(code, 1)
        self.assertIsNone(result['failed_checks'][0]['attempt'])
        self.assertEqual(result['failed_checks'][0]['attempt_note'], 'check_is_not_in_current_run_attempt')

    def test_commit_status_without_a_check_run_uses_its_own_source_and_state(self):
        external = {'name': 'external', 'bucket': 'pass', 'link': 'https://ci.example.test/build'}
        github = GitHub([frame(checks=[external])])
        original = github.query
        def query(arguments, timeout):
            if arguments[0] == 'api' and '/check-runs?' in arguments[1]:
                return [{'check_runs': []}]
            if arguments[0] == 'api' and arguments[1].endswith('/status'):
                return {'sha': HEAD, 'statuses': [{
                    'context': 'external', 'target_url': external['link'], 'state': 'pending',
                }]}
            return original(arguments, timeout)
        clock = FakeClock()
        code, result = watcher.watch_pr(PR_URL, HEAD, 5, query=query, now=clock.now,
                                         wall=clock.wall, sleep=clock.sleep)
        self.assertEqual((code, result['validation_status']), (8, 'pending'))

    def test_verified_repair_updates_source_but_keeps_original_branch_protection(self):
        new_head, original_sha = 'c' * 40, 'd' * 40
        state = {'version': 1, 'phase': 'preparing', 'context': {
            'pr_url': PR_URL, 'source_sha': HEAD, 'return_sha': original_sha,
            'return_branch': 'main', 'allowed_commits': [HEAD, new_head],
        }}
        self.run_watch([frame(checks=[check('fail')])], state=state)
        github, clock = GitHub([frame(merged(headRefOid=new_head),
                                       check_sha=new_head, run_sha=new_head)]), FakeClock(20)
        code, _ = watcher.watch_pr(PR_URL, new_head, new_round=True, state=state,
                                    query=github.query, now=clock.now, wall=clock.wall,
                                    sleep=clock.sleep)
        self.assertEqual(code, 0)
        self.assertEqual(state['context']['source_sha'], new_head)
        self.assertEqual(state['context']['return_sha'], original_sha)
        self.assertEqual(state['watch']['remaining_seconds'], 1780)

    def repair_with_runs(self, state, *, old_ids=(11,), new_ids=(12,), changes=None,
                         scope='all', completion='validation', new_round=True):
        new_head = 'c' * 40
        self.run_watch([frame(checks=[check('fail', run=11)])], state=state,
                       scope='all', completion='validation', run_ids=old_ids)
        before = json.loads(json.dumps(state))
        github = GitHub([frame(merged(headRefOid=new_head), checks=[check(run=12)],
                               check_sha=new_head, run_sha=new_head)])
        clock = FakeClock(20)

        def query(args, timeout):
            if '/actions/runs/' in args[1] and '/attempts/' not in args[1]:
                run = int(args[1].split('/')[-1])
                old = run in old_ids
                return {'id': run, 'head_sha': HEAD if old else new_head,
                        'head_repository': {'id': 8}, 'head_branch': 'codex/task',
                        'event': 'pull_request', 'workflow_id': 5, 'run_attempt': 1,
                        'status': 'completed', 'conclusion': 'failure' if old else 'success',
                        **(changes or {}).get(run, {})}
            return github.query(args, timeout)

        try:
            return watcher.watch_pr(PR_URL, new_head, state=state, new_round=new_round,
                                    query=query, now=clock.now, wall=clock.wall, sleep=clock.sleep,
                                    scope=scope, completion=completion, run_ids=new_ids)
        except ValueError:
            self.assertEqual(state, before)
            raise

    def test_repair_replaces_run_without_losing_failure_or_extending_deadline(self):
        state = {}
        code, result = self.repair_with_runs(state)
        self.assertEqual((code, result['validation_status']), (0, 'passed'))
        self.assertEqual(state['watch']['scope']['run_ids'], [12])
        self.assertEqual(state['watch']['remaining_seconds'], 1780)
        previous, = state['watch_history']
        self.assertEqual(previous['identity']['head'], HEAD)
        self.assertEqual(previous['scope']['run_ids'], [11])
        self.assertEqual(previous['latest']['runs'][0]['conclusion'], 'failure')
        self.assertNotIn('goal_changes', state)

    def test_repair_rejects_unverified_or_unrelated_replacements(self):
        for change in ({'workflow_id': 6}, {'workflow_id': None}, {'event': 'push'},
                       {'head_branch': 'other'}, {'head_repository': {'id': 9}},
                       {'head_sha': HEAD}, {'id': 15}, {'pull_requests': [{'number': 2}]}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.repair_with_runs({}, changes={12: change})

    def test_repair_cannot_drop_targets_or_weaken_validation(self):
        for options in (dict(old_ids=(11, 13), new_ids=(12, 12)), dict(new_ids=()),
                        dict(scope='required'), dict(completion='merge'), dict(new_round=False)):
            with self.subTest(options=options), self.assertRaisesRegex(ValueError, 'narrowing'):
                self.repair_with_runs({}, **options)

    def test_repair_requires_distinct_new_runs_for_every_workflow(self):
        options = dict(old_ids=(11, 13), new_ids=(12, 14))
        code, _ = self.repair_with_runs({}, **options, changes={13: {'workflow_id': 6},
                                                               12: {'workflow_id': 6}})
        self.assertEqual(code, 0)
        with self.assertRaisesRegex(ValueError, 'narrowing'):
            self.repair_with_runs({}, **options, changes={13: {'workflow_id': 6}})
        with self.assertRaisesRegex(ValueError, 'previous run IDs'):
            self.repair_with_runs({}, new_ids=(11, 12))

    def test_replacement_failure_still_blocks_validation(self):
        code, result = self.repair_with_runs({}, changes={12: {'conclusion': 'failure'}})
        self.assertEqual((code, result['status']), (1, 'validation_failed'))

    def test_empty_or_mismatched_reviewed_commit_list_cannot_admit_a_source(self):
        for allowed in ([], ['c' * 40]):
            state = {'context': {'pr_url': PR_URL, 'source_sha': HEAD, 'allowed_commits': allowed}}
            with self.assertRaisesRegex(ValueError, 'reviewed commit list'):
                self.run_watch([frame(merged())], state=state)

    def test_rejected_retarget_does_not_mutate_saved_source_round(self):
        state = {'context': {'pr_url': PR_URL, 'source_sha': HEAD}}
        self.run_watch([frame(snapshot(reviewDecision='REVIEW_REQUIRED'))], state=state)
        before = json.loads(json.dumps(state))
        with self.assertRaisesRegex(ValueError, 'target branch changed'):
            watcher.watch_pr(PR_URL, 'c' * 40, state=state, expected_base='release', new_round=True)
        self.assertEqual(state, before)

    def test_review_required_is_an_external_action_without_waiting_thirty_minutes(self):
        code, result, clock, _ = self.run_watch([frame(snapshot(reviewDecision='REVIEW_REQUIRED'))])
        self.assertEqual((code, result['status']), (3, 'review_required'))
        self.assertFalse(clock.sleeps)
        code, result, _, _ = self.run_watch([
            frame(snapshot(reviewDecision='REVIEW_REQUIRED')), frame(merged()),
        ], wait_for_review=True)
        self.assertEqual((code, result['status']), (0, 'merged'))

    def test_changed_head_or_base_never_allows_cleanup(self):
        for data, options, reason in (
            (merged(headRefOid='c' * 40), {}, 'head_changed'),
            (merged(baseRefName='release'), {'expected_base': 'main'}, 'target_changed'),
        ):
            code, result, _, _ = self.run_watch([frame(data)], **options)
            self.assertEqual((code, result['status']), (1, reason))
            self.assertFalse(result['cleanup_allowed'])

    def test_closed_conflict_draft_and_rejected_review_stop_early(self):
        for changes, status in (({'state': 'CLOSED'}, 'closed_unmerged'),
                                ({'mergeable': 'CONFLICTING'}, 'conflict'),
                                ({'isDraft': True}, 'draft'),
                                ({'reviewDecision': 'CHANGES_REQUESTED'}, 'changes_requested')):
            code, result, _, _ = self.run_watch([frame(snapshot(**changes))])
            self.assertEqual((code, result['status']), (1, status))

    def test_invalid_merge_proof_and_three_network_errors_are_not_success(self):
        for data in ([frame(merged(mergeCommit=None))], [watcher.QueryFailure('network')]):
            code, result, clock, _ = self.run_watch(data)
            self.assertEqual((code, result['status']), (2, 'query_error'))
            self.assertEqual(clock.elapsed, 120)

    def test_source_mismatch_in_check_or_run_does_not_validate_success(self):
        for changes in ({'check_sha': 'c' * 40}, {'run_sha': 'c' * 40}):
            code, result, _, _ = self.run_watch([frame(**changes)])
            self.assertEqual((code, result['status']), (2, 'query_error'))

    def test_ci_query_failure_does_not_hide_an_already_verified_merge(self):
        code, result, _, _ = self.run_watch([
            frame(merged(), metadata_error=watcher.QueryFailure('network'))])
        self.assertEqual(code, 0)
        self.assertTrue(result['cleanup_allowed'])
        self.assertFalse(result['acceptance_complete'])
        self.assertEqual(result['validation_status'], 'unverified')

    def test_validation_stops_after_three_ci_query_failures_and_keeps_merge_proof(self):
        code, result, clock, _ = self.run_watch([
            frame(merged(), metadata_error=watcher.QueryFailure('network')),
        ], completion='validation')
        self.assertEqual((code, result['status']), (2, 'query_error'))
        self.assertEqual(result['merge_sha'], MERGE)
        self.assertTrue(result['cleanup_allowed'])
        self.assertFalse(result['acceptance_complete'])
        self.assertEqual(clock.elapsed, 120)

    def test_remaining_budget_limits_every_network_command(self):
        code, result, _, calls = self.run_watch([frame(checks=[])], timeout=5)
        self.assertEqual((code, result['elapsed_seconds']), (8, 5))
        self.assertTrue(all(timeout == 5 for _, timeout in calls))

    def test_progress_is_only_emitted_for_state_changes(self):
        output = []
        self.run_watch([frame(checks=[check('pending')])], timeout=125, emit=output.append)
        self.assertEqual(len(output), 1)

    def test_progress_reports_query_outage_once_and_recovery_to_same_state(self):
        events = []
        active = frame(snapshot(autoMergeRequest={'enabledAt': '2026-11-25T09:00:00Z'}))
        code, result, _, _ = self.run_watch([
            active, watcher.QueryFailure('network'), watcher.QueryFailure('network'),
            active, frame(merged()),
        ], emit=events.append)
        self.assertEqual((code, result['polls']), (0, 5))
        self.assertEqual([e['status'] for e in events],
                         ['pending', 'query_error', 'pending', 'merged'])
        self.assertEqual([e['auto_merge_status'] for e in events],
                         ['enabled', 'unknown', 'enabled', 'not_applicable'])
        self.assertEqual(events[1]['reason'], 'network')
        self.assertEqual(events[1]['validation_status'], 'unverified')
        self.assertEqual(events[2], events[0])

    def test_auto_merge_changes_are_visible_without_writes_or_request_metadata(self):
        events = []
        request = {'enabledAt': '2026-11-25T09:00:00Z', 'authorEmail': 'private@example.test'}
        code, result, _, calls = self.run_watch([
            frame(snapshot(autoMergeRequest=request)),
            frame(snapshot(autoMergeRequest=None)),
            frame(merged(autoMergeRequest=request)),
        ], emit=events.append)
        self.assertEqual((code, result['status']), (0, 'merged'))
        self.assertEqual([e['auto_merge_status'] for e in events],
                         ['enabled', 'disabled', 'not_applicable'])
        self.assertNotIn('private@example.test', json.dumps([events, result]))
        views = [args for args, _ in calls if args[:2] == ['pr', 'view']]
        self.assertEqual(len(views), 3)
        self.assertTrue(all('autoMergeRequest' in args[-1].split(',') for args in views))
        self.assertFalse(any(args[:2] == ['pr', 'merge'] for args, _ in calls))

    def test_auto_merge_requires_current_matching_open_pr_evidence(self):
        active = {'enabledAt': '2026-11-25T09:00:00Z'}
        for pr, expected in (
            (snapshot(), 'unknown'),
            (snapshot(autoMergeRequest={}), 'unknown'),
            (snapshot(autoMergeRequest=False), 'unknown'),
            (snapshot(autoMergeRequest=None, headRefOid='c' * 40), 'unknown'),
            (snapshot(autoMergeRequest=active, baseRefName='other'), 'unknown'),
            (snapshot(autoMergeRequest=active, state='CLOSED'), 'not_applicable'),
            (snapshot(autoMergeRequest=active, reviewDecision='REVIEW_REQUIRED'), 'enabled'),
        ):
            with self.subTest(pr=pr):
                _, result, _, _ = self.run_watch([frame(pr)], timeout=1, expected_base='main')
                self.assertEqual(result['auto_merge_status'], expected)
                self.assertFalse(result['cleanup_allowed'])

    def test_saved_or_failed_query_cannot_confirm_auto_merge_is_off(self):
        state = {}
        _, result, clock, _ = self.run_watch(
            [frame(snapshot(autoMergeRequest=None))], timeout=1, state=state)
        self.assertEqual(result['auto_merge_status'], 'disabled')
        _, result, _, calls = self.run_watch([frame()], state=state, clock=clock)
        self.assertEqual((calls, result['auto_merge_status']), ([], 'unknown'))
        code, result, _, _ = self.run_watch([
            frame(snapshot(autoMergeRequest=None)), watcher.QueryFailure('network')])
        self.assertEqual((code, result['auto_merge_status']), (2, 'unknown'))
        self.assertEqual(result['validation_status'], 'unverified')
        self.assertFalse(result['acceptance_complete'])

    def test_ci_error_keeps_fresh_pr_status_but_not_stale_validation(self):
        events, state = [], {}
        active = snapshot(autoMergeRequest={'enabledAt': '2026-11-25T09:00:00Z'})
        code, result, clock, _ = self.run_watch([
            frame(snapshot(autoMergeRequest=None)),
            frame(active, metadata_error=watcher.QueryFailure('CI unreadable')),
        ], state=state, emit=events.append)
        self.assertEqual((code, result['status'], clock.elapsed), (2, 'query_error', 180))
        self.assertEqual([event['auto_merge_status'] for event in events], ['disabled', 'enabled'])
        self.assertEqual(result['auto_merge_status'], 'enabled')
        self.assertEqual(result['diagnostic_error'], 'CI unreadable')
        self.assertEqual(result['validation_status'], 'unverified')
        self.assertFalse(result['acceptance_complete'])
        self.assertNotIn('runs', result)
        self.assertEqual(state['watch']['latest']['auto_merge_status'], 'enabled')
        self.assertEqual(state['watch']['last_checks']['latest']['validation_status'], 'passed')

    def test_ci_failure_recovers_without_reviving_previous_errors(self):
        error = frame(metadata_error=watcher.QueryFailure('CI unreadable'))
        code, result, _, _ = self.run_watch([error, error, frame(), error, frame(merged())])
        self.assertEqual((code, result['polls']), (0, 5))
        self.assertTrue(result['acceptance_complete'])
        self.assertNotIn('diagnostic_error', result)

    def test_expired_resume_does_not_assign_old_success_to_new_scope(self):
        state = {}
        _, _, clock, _ = self.run_watch([frame()], timeout=1, state=state)
        code, result, _, calls = self.run_watch(
            [frame()], state=state, clock=clock, scope='all', completion='validation', run_ids=(42,))
        self.assertEqual((code, calls), (8, []))
        self.assertEqual(result['validation_status'], 'unverified')
        self.assertFalse(result['acceptance_complete'])
        self.assertNotIn('runs', result)
        self.assertEqual(state['watch']['last_checks']['scope']['checks'], 'required')
        self.assertEqual(state['watch']['latest']['validation_status'], 'unverified')

    def test_ci_tool_missing_after_pr_read_keeps_pr_and_stops_immediately(self):
        code, result, clock, _ = self.run_watch([
            frame(snapshot(autoMergeRequest=None), metadata_error=FileNotFoundError())])
        self.assertEqual((code, result['reason'], clock.elapsed), (2, 'gh_not_installed', 0))
        self.assertEqual(result['auto_merge_status'], 'disabled')
        self.assertFalse(result['acceptance_complete'])

    def test_merge_goal_survives_repeated_ci_errors_when_merge_is_verified(self):
        error = watcher.QueryFailure('CI unreadable')
        code, result, _, _ = self.run_watch([
            frame(metadata_error=error), frame(metadata_error=error),
            frame(merged(), metadata_error=error)])
        self.assertEqual((code, result['merge_sha']), (0, MERGE))
        self.assertTrue(result['cleanup_allowed'])
        self.assertFalse(result['acceptance_complete'])

    def test_missing_pr_identity_is_not_confirmation(self):
        for url in (None, '', 'https://github.com/example/project/pull/2'):
            pr = snapshot(autoMergeRequest=None, url=url)
            if url is None:
                del pr['url']
            code, result, _, _ = self.run_watch([frame(pr)])
            self.assertEqual((code, result['auto_merge_status']), (2, 'unknown'))
            self.assertFalse(result['cleanup_allowed'])

    def test_default_monitor_does_not_print_snapshots(self):
        with patch('builtins.print') as output:
            _, result, clock, _ = self.run_watch([frame(checks=[])])
        self.assertEqual((result['polls'], clock.elapsed), (30, 1800))
        output.assert_not_called()

    def test_saved_budget_survives_resume_without_new_authorization(self):
        state, clock = {}, FakeClock()
        self.run_watch([frame(snapshot(reviewDecision='REVIEW_REQUIRED'))], state=state, clock=clock)
        clock.elapsed = 50
        _, result, _, calls = self.run_watch([frame(checks=[])], timeout=5000,
                                            state=state, clock=clock)
        self.assertEqual(result['elapsed_seconds'], 1750)
        self.assertEqual(state['watch']['budget_seconds'], 1800)
        self.assertTrue(all(timeout <= 30 for _, timeout in calls))

    def test_resume_cannot_silently_drop_failed_browser_scope_or_validation_goal(self):
        gate, extra = check(), check('fail', 2, 'browser')
        state = {}
        code, _, _, _ = self.run_watch([frame(merged(), [gate, extra], [gate])],
                                      state=state, scope='all', completion='validation')
        self.assertEqual(code, 1)
        for options in ({'completion': 'validation'}, {'scope': 'all', 'completion': 'merge'}):
            with self.assertRaisesRegex(ValueError, 'explicit user goal change'):
                self.run_watch([frame(merged(), [gate, extra], [gate])], state=state, **options)
        code, result, _, _ = self.run_watch(
            [frame(merged(), [gate, extra], [gate])], state=state,
            completion='validation', allow_goal_change=True)
        self.assertEqual(code, 0)
        self.assertEqual(result['verification_scope']['checks'], 'required')
        self.assertEqual(result['additional_checks_status'], 'failed')
        self.assertEqual(len(state['goal_changes']), 1)

    def test_dropping_tracked_run_preserves_failed_evidence_across_saved_resume(self):
        github, clock, state = GitHub([frame(merged())]), FakeClock(), {}
        original_query = github.query

        def query(arguments, timeout):
            result = original_query(arguments, timeout)
            if arguments[0] == 'api' and arguments[1].endswith('/actions/runs/9'):
                return {**result, 'conclusion': 'failure', 'run_attempt': 3}
            return result

        with tempfile.TemporaryDirectory(prefix='git-push-evidence-') as directory:
            path = Path(directory) / 'state.json'
            code, result = watcher.watch_pr(
                PR_URL, HEAD, 1800, query=query, now=clock.now, wall=clock.wall,
                sleep=clock.sleep, state=state, state_path=path, run_ids=(9,),
                completion='validation')
            self.assertEqual((code, result['validation_status']), (1, 'failed'))
            previous_result = json.loads(path.read_text())['watch']['latest']
            state = json.loads(path.read_text())
            code, result, _, _ = self.run_watch(
                [frame(merged())], state=state, state_path=path,
                completion='validation', allow_goal_change=True)
            self.assertEqual((code, result['validation_status']), (0, 'passed'))
            saved = json.loads(path.read_text())
            history = saved['goal_changes'][0]
            self.assertEqual(history['previous']['run_ids'], [9])
            self.assertEqual(history['identity'], {'url': PR_URL, 'head': HEAD})
            self.assertEqual(history['last_status'], 'validation_failed')
            self.assertEqual(history['latest'], previous_result)
            failed = next(run for run in history['latest']['runs'] if run['id'] == 9)
            self.assertEqual((failed['head_sha'], failed['run_attempt'], failed['conclusion']),
                             (HEAD, 3, 'failure'))
            # Subsequent resumes and edits to the current result cannot rewrite history.
            self.run_watch([frame(merged())], state=saved, state_path=path,
                           completion='validation')
            saved['watch']['latest']['runs'].clear()
            self.assertEqual(saved['goal_changes'][0], history)
            self.assertEqual(json.loads(path.read_text())['goal_changes'], [history])

    def test_goal_change_after_outage_keeps_failure_when_last_checks_rotate(self):
        for outage in (watcher.QueryFailure('network'),
                       frame(merged(), metadata_error=watcher.QueryFailure('CI unreadable'))):
            with self.subTest(outage=outage), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / 'state.json'
                clock = FakeClock()

                def resume(data, **options):
                    state = json.loads(path.read_text()) if path.exists() else {}
                    code, result, _, _ = self.run_watch(
                        [data], clock=clock, state=state, state_path=path,
                        completion='validation', **options)
                    return code, result, json.loads(path.read_text())

                gate = check()
                code, result, failed = resume(
                    frame(merged(), [gate, check('fail', 9, 'browser')], [gate], attempt=3),
                    run_ids=(9,))
                self.assertEqual((code, result['validation_status']), (1, 'failed'))
                code, result, interrupted = resume(outage, run_ids=(9,))
                self.assertEqual((code, result['validation_status']), (2, 'unverified'))
                code, result, _ = resume(frame(merged()), allow_goal_change=True)
                self.assertEqual((code, result['validation_status']), (0, 'passed'))
                _, _, saved = resume(frame(merged()))
                self.assertEqual(saved['watch']['last_checks']['scope']['run_ids'], [])
                history = saved['goal_changes'][0]
                self.assertEqual(history['last_status'], 'query_error')
                self.assertEqual(history['latest'], interrupted['watch']['latest'])
                self.assertEqual(history['last_checks']['scope'], failed['watch']['scope'])
                self.assertEqual(history['last_checks']['latest'], failed['watch']['latest'])
                run = next(r for r in history['last_checks']['latest']['runs'] if r['id'] == 9)
                self.assertEqual((run['head_sha'], run['run_attempt'], run['conclusion']),
                                 (HEAD, 3, 'failure'))

    def test_missing_tool_stops_immediately(self):
        code, result, clock, _ = self.run_watch([FileNotFoundError()])
        self.assertEqual((code, result['reason'], clock.elapsed), (2, 'gh_not_installed', 0))


class QueryTests(unittest.TestCase):
    def test_pending_and_failed_exit_codes_preserve_json(self):
        for code, bucket in ((8, 'pending'), (1, 'fail')):
            completed = subprocess.CompletedProcess([], code, json.dumps([{'bucket': bucket}]), '')
            with patch.object(watcher.subprocess, 'run', return_value=completed):
                self.assertEqual(watcher.query_json(['pr', 'checks', PR_URL], 10), [{'bucket': bucket}])

    def test_missing_checks_and_missing_login_are_distinct(self):
        for message, empty in (('no required checks reported on the branch', True),
                               ('To get started, run gh auth login', False)):
            with patch.object(watcher.subprocess, 'run', return_value=
                              subprocess.CompletedProcess([], 1, '', message)):
                if empty:
                    self.assertEqual(watcher.query_json(['pr', 'checks', PR_URL], 1), [])
                else:
                    with self.assertRaisesRegex(watcher.QueryFailure, 'github_login_required'):
                        watcher.query_json(['api', 'user'], 1)

    def test_invalid_json_timeout_and_secrets_in_stderr_are_not_echoed(self):
        with patch.object(watcher.subprocess, 'run', return_value=
                          subprocess.CompletedProcess([], 1, '', 'private-token-value')):
            with self.assertRaises(watcher.QueryFailure) as caught:
                watcher.query_json(['api', 'user'], 1)
            self.assertNotIn('private-token-value', str(caught.exception))
        with patch.object(watcher.subprocess, 'run', side_effect=subprocess.TimeoutExpired('gh', 1)), self.assertRaisesRegex(watcher.QueryFailure, 'gh_command_timeout'):
            watcher.query_json(['api', 'user'], 1)


if __name__ == '__main__':
    unittest.main()
