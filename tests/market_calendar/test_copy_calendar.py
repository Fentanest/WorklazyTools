"""Fresh-dist recovery must use the deployed v2 copy and verify all its bytes."""
import contextlib
import hashlib
from http.client import IncompleteRead
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('copy_calendar', 'scripts/copy-market-calendar.py')
calendar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(calendar)


class CopyCalendarTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / 'source'
        self.source.mkdir()
        self.target = self.root / 'dist/data/market-calendar/v2'
        payload = b'[{"date":"20261119"}]'
        self.published = {'calendar-2026.json': payload, 'manifest.json': json.dumps({
            'schema_version': 2, 'generation_id': 'fixture',
            'files': [{'year': 2026, 'path': 'calendar-2026.json',
            'sha256': hashlib.sha256(payload).hexdigest()}]}).encode()}
        for name, data in self.published.items():
            (self.source / name).write_bytes(data)

    def prepare(self, published=None):
        available = self.published if published is None else published
        def download(name, limit):
            if name not in available:
                raise FileNotFoundError(name)
            return available[name]
        log = io.StringIO()
        with patch.object(calendar, 'download', side_effect=download) as request, contextlib.redirect_stderr(log):
            result = calendar.prepare_calendar(self.source, self.target)
        return result, request, log.getvalue()

    def assert_published(self):
        self.assertEqual({p.name: p.read_bytes() for p in self.target.iterdir()}, self.published)

    def test_published_url_points_at_v2(self):
        self.assertEqual(calendar.PUBLISHED_URL, 'https://worklazy.net/data/market-calendar/v2/')

    def test_verified_source_needs_no_fallback(self):
        result, request, log = self.prepare()
        self.assertEqual(result, 'copied')
        request.assert_not_called()
        self.assertEqual(log, '')
        self.assert_published()

    def test_hash_mismatch_restores_current_site_into_fresh_dist(self):
        (self.source / 'calendar-2026.json').write_bytes(b'corrupt')
        result, request, log = self.prepare()
        self.assertEqual(result, 'restored-published')
        self.assertEqual(request.call_count, 3)  # manifest, calendar, absent licence checksum on the old deployment.
        self.assertIn('hash mismatch', log)
        self.assert_published()

    def test_checkout_failure_restores_current_site(self):
        self.source = self.root / 'absent-checkout'
        result, _, log = self.prepare()
        self.assertEqual(result, 'restored-published')
        self.assertIn('copy failed', log)
        self.assert_published()

    def test_no_previous_publication_leaves_fresh_dist_without_data(self):
        self.source = self.root / 'absent-checkout'
        result, _, log = self.prepare({})
        self.assertEqual(result, 'unavailable')
        self.assertEqual(log.count('::warning::'), 2)
        self.assertFalse(self.target.exists())

    def test_corrupt_fallback_does_not_publish_partial_or_unverified_files(self):
        (self.source / 'calendar-2026.json').write_bytes(b'corrupt')
        fallback = dict(self.published, **{'calendar-2026.json': b'bad fallback'})
        result, _, log = self.prepare(fallback)
        self.assertEqual(result, 'unavailable')
        self.assertIn('Published market calendar unavailable', log)
        self.assertFalse(self.target.exists())

    def test_existing_copy_is_unchanged_if_both_inputs_fail(self):
        calendar.copy_calendar(self.source, self.target)
        (self.source / 'calendar-2026.json').write_bytes(b'corrupt')
        result, _, _ = self.prepare({})
        self.assertEqual(result, 'unavailable')
        self.assert_published()

    def test_fallback_path_traversal_is_rejected_before_file_download(self):
        self.source = self.root / 'absent-checkout'
        manifest = json.loads(self.published['manifest.json'])
        manifest['files'][0]['path'] = '../other.json'
        result, request, _ = self.prepare({'manifest.json': json.dumps(manifest).encode()})
        self.assertEqual(result, 'unavailable')
        self.assertEqual(request.call_count, 1)
        self.assertFalse(self.target.exists())

    def test_schema_version_one_manifest_is_rejected(self):
        manifest = json.loads(self.published['manifest.json'])
        manifest['schema_version'] = 1
        (self.source / 'manifest.json').write_bytes(json.dumps(manifest).encode())
        with self.assertRaises(ValueError):
            calendar.copy_calendar(self.source, self.target)
        self.assertFalse(self.target.exists())

    def add_licenses(self, checksum=None):
        raw = 'Apache-2.0 / MIT notice\n'.encode()
        digest = hashlib.sha256(raw).hexdigest()
        checksum = f'{digest}  {calendar.LICENSES}\n' if checksum is None else checksum
        self.published[calendar.LICENSES] = raw
        self.published[calendar.LICENSES_SHA] = (checksum.strip() + '\n').encode()
        for name, data in self.published.items():
            (self.source / name).write_bytes(data)

    def test_sha256sum_style_licence_pair_is_copied_when_verified(self):
        self.add_licenses()
        self.assertEqual(self.prepare()[0], 'copied')
        self.assert_published()

    def test_bare_digest_licence_pair_is_copied_when_verified(self):
        raw_digest = hashlib.sha256('Apache-2.0 / MIT notice\n'.encode()).hexdigest()
        self.add_licenses(checksum=raw_digest)
        self.assertEqual(self.prepare()[0], 'copied')
        self.assert_published()

    def test_wrong_filename_licence_checksum_hides_notice_without_rolling_back_calendar(self):
        digest = hashlib.sha256('Apache-2.0 / MIT notice\n'.encode()).hexdigest()
        self.add_licenses(checksum=f'{digest}  OTHER.txt\n')
        result, request, _ = self.prepare()
        self.assertEqual(result, 'copied')
        request.assert_not_called()
        self.assertFalse((self.target / calendar.LICENSES).exists())
        self.assertFalse((self.target / calendar.LICENSES_SHA).exists())
        self.assertTrue((self.target / 'calendar-2026.json').exists())

    def test_corrupt_licence_notice_is_hidden_without_rolling_back_calendar(self):
        self.add_licenses()
        (self.source / calendar.LICENSES).write_bytes(b'tampered')
        self.assertEqual(self.prepare()[0], 'copied')
        self.assertFalse((self.target / calendar.LICENSES).exists())
        self.assertTrue((self.target / 'calendar-2026.json').exists())

    def test_fallback_carries_the_verified_licence_notice(self):
        self.add_licenses()
        (self.source / 'calendar-2026.json').write_bytes(b'bad checkout')
        self.assertEqual(self.prepare()[0], 'restored-published')
        self.assert_published()

    def test_years_back_to_1985_are_accepted_and_1984_is_not(self):
        self.assertEqual(calendar.file_names({'schema_version': 2, 'files': [{'year': 1985, 'path': 'calendar-1985.json'}]}), ['calendar-1985.json'])
        with self.assertRaises(ValueError):
            calendar.file_names({'schema_version': 2, 'files': [{'year': 1984, 'path': 'calendar-1984.json'}]})

    def test_workflow_always_runs_recovery_after_optional_checkout(self):
        name = 'deploy-site.yml'
        workflow = Path('.github/workflows', name).read_text()
        step = workflow.split('- name: Copy verified market calendar or restore deployed publication')[1].split('- name: Check deployed market calendar text coverage')[0]
        self.assertIn('--fallback-published', step, name)
        self.assertNotIn('if:', step, name)
        self.assertNotIn('continue-on-error:', step, name)

    def test_workflow_copies_v2_calendar_and_checks_v2_text(self):
        workflow = Path('.github/workflows/deploy-site.yml').read_text()
        copy = workflow.split('- name: Copy verified market calendar or restore deployed publication')[1].split('- name: Check deployed market calendar text coverage')[0]
        self.assertIn('market-calendar-state/public/v2 dist/data/market-calendar/v2', copy)
        self.assertNotIn('/v1', copy)
        self.assertNotIn('sources-v1', copy)
        check = workflow.split('- name: Check deployed market calendar text coverage')[1].split('- name: Run unit tests')[0]
        self.assertIn('check-market-calendar-copy.mjs dist/data/market-calendar/v2', check)
        self.assertNotIn('/v1', check)

    def test_workflows_runner_and_artifact_policy(self):
        deploy = Path('.github/workflows/deploy-site.yml').read_text()
        banner = Path('.github/workflows/product-banner-tests.yml').read_text()
        self.assertEqual(deploy.count("inputs.runner == 'github-hosted'"), 2)
        self.assertEqual(deploy.count('"self-hosted","Linux","X64","235"'), 2)
        self.assertIn('retention-days: 1', deploy)
        self.assertIn("github.event.pull_request.head.repo.full_name != github.repository", banner)
        self.assertEqual(banner.count('"self-hosted","Linux","X64","235"'), 1)
        self.assertNotIn('runs-on: ubuntu-latest', deploy + banner)
        self.assertNotIn('pull_request', deploy)
        self.assertNotIn('gh api', deploy)
        self.assertIn('git ls-remote', deploy)
        self.assertNotIn('GH_TOKEN', deploy)

    def test_interrupted_published_download_records_unavailable_without_failing_site(self):
        self.source = self.root / 'absent-checkout'
        with patch.object(calendar, 'download', side_effect=IncompleteRead(b'partial')), contextlib.redirect_stderr(io.StringIO()) as log:
            self.assertEqual(calendar.prepare_calendar(self.source, self.target), 'unavailable')
        self.assertIn('Published market calendar unavailable', log.getvalue())
        self.assertFalse(self.target.exists())


if __name__ == '__main__':
    unittest.main()
