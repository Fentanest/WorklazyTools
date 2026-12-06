from __future__ import annotations
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
# When installed: repo/tests/agent_ops/test_agent_ops.py -> repo/scripts.
SCRIPTS = ROOT / 'scripts'
sys.path.insert(0, str(SCRIPTS))
from secret_scan import SensitiveContentError, reject_secrets
import agent_ops as ops
import gemini_research as gr
import ops_common as oc


class SecretScanTests(unittest.TestCase):
    def test_private_key_blocked(self):
        with self.assertRaises(SensitiveContentError):reject_secrets('-----BEGIN PRIVATE KEY----- abc')
    def test_token_shapes_blocked(self):
        for text in ('ghp_'+'a'*30,'AKIA'+'A'*16,'Authorization: Bearer abcdefghijklmnop','password="abcdefghijklmnop1234"'):
            with self.assertRaises(SensitiveContentError):reject_secrets(text)
    def test_error_does_not_echo_value(self):
        with self.assertRaises(SensitiveContentError) as ex:reject_secrets('ghp_'+'z'*30)
        self.assertNotIn('zzzz',str(ex.exception))
    def test_plain_text_allowed(self):
        reject_secrets('Return 2 from search.')
    def test_no_model_client_left(self):
        self.assertFalse((SCRIPTS/'jev_client.py').exists())
        self.assertFalse((SCRIPTS/'codex_direct.py').exists())
        for name in ('agent_ops.py','gemini_research.py','ops_common.py'):
            self.assertNotIn('jev',(SCRIPTS/name).read_text().lower())


class RepoFixture(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)/'repo';self.root.mkdir()
        self.git('init','-q');self.git('config','user.email','fixture@example.invalid');self.git('config','user.name','Fixture')
        (self.root/'docs').mkdir();(self.root/'src').mkdir()
        self.config={'schema_version':1,'project':'Fixture','models':{'gemini':'gemini-4-hydrogen-high','implementation':'hy4-flash','review':'gemini-4-neon-high','hy4flash_runtime_id':'opencode-go/hy4-flash'},'review':{'max_tasks':5,'max_lines':800},'line_count_exclude_globs':['vendor/**'],'high_risk_paths':[{'glob':'src/orders.py','reason':'order_safety'}],'review_assignment':{'default':'Neon','neon_direct_fix':'Opus','plan':'Neon(계획 검토)','escalate_after_same_finding_fix_rounds':5,'escalation':'Neon(계획 검토)','effective':'2026-11-28 new jobs'}}
        self.write_config()
        (self.root/'src/search.py').write_text('def search():\n    return 1\n')
        (self.root/'plan.md').write_text('# Approved plan\nReturn 2 from search.\n')
        (self.root/'.gitignore').write_text('docs/jobs/todo/\n__pycache__/\n')
        self.git('add','.');self.git('commit','-qm','base');self.base=self.git('rev-parse','HEAD')
        self.task={'schema_version':1,'task_id':'T1','batch_id':'B1','area':'search','request_mode':'plan-and-implement','implementation_authorized':True,'base_commit':self.base,
            'approved_plan':{'path':'plan.md','sha256':oc.digest((self.root/'plan.md').read_bytes()),'start_line':1,'end_line':2},
            'requirements':[{'id':'R1','text':'Return 2 from search.','evidence':[{'path':'src/search.py','start_line':1,'end_line':2}]}],
            'tests':[],'no_tests_reason':'Synthetic protocol fixture; the real tests are this suite.'}
        (self.root/'src/search.py').write_text('def search():\n    return 2\n')
    def tearDown(self):self.temp.cleanup()
    def git(self,*args):
        p=subprocess.run(['git',*args],cwd=self.root,text=True,capture_output=True,check=True);return p.stdout.strip()
    def write_config(self):(self.root/'docs/agent-ops-config.json').write_text(json.dumps(self.config))


class EvidenceAndQueueTests(RepoFixture):
    def test_pinned_evidence_accumulates(self):
        r=ops.check_task(self.root,self.task);self.assertEqual(r['action'],'continue_accumulating')
        self.assertEqual(r['status'],'implementation_done_review_pending');self.assertTrue(r['not_a_formal_review'])
    def test_requirement_never_marked_supported(self):
        r=ops.check_task(self.root,self.task)
        self.assertEqual([a['verdict'] for a in r['requirements']],['not_assessed'])
        self.assertEqual(r['requirements'][0]['evidence'][0]['path'],'src/search.py')
    def test_repeated_check_deduplicates(self):
        ops.check_task(self.root,self.task)
        r=ops.check_task(self.root,self.task);self.assertTrue(r['deduplicated'])
    def test_changed_bytes_recheck(self):
        ops.check_task(self.root,self.task)
        (self.root/'src/search.py').write_text('def search():\n    return 3\n')
        r=ops.check_task(self.root,self.task);self.assertNotIn('deduplicated',r)
    def test_commit_same_bytes_does_not_invalidate(self):
        ops.check_task(self.root,self.task)
        self.git('add','src/search.py');self.git('commit','-qm','preserve')
        r=ops.check_task(self.root,self.task);self.assertTrue(r['deduplicated'])
    def test_plan_hash_mutation_blocks(self):
        (self.root/'plan.md').write_text('Changed approval\nReturn 1\n')
        with self.assertRaisesRegex(ops.OpsError,'APPROVED_PLAN_CHANGED'):ops.check_task(self.root,self.task)
    def test_requirement_weaken_in_place_blocks(self):
        ops.check_task(self.root,self.task);task=copy.deepcopy(self.task);task['requirements'][0]['text']='Anything is fine'
        with self.assertRaisesRegex(ops.OpsError,'CONTRACT_CHANGED'):ops.check_task(self.root,task)
    def test_plan_only_no_implementation_record(self):
        self.task['request_mode']='plan-only'
        with self.assertRaisesRegex(ops.OpsError,'plan-only'):ops.check_task(self.root,self.task)
    def test_hard_risk_path_flags_review(self):
        (self.root/'src/orders.py').write_text('order=1\n')
        r=ops.check_task(self.root,self.task);self.assertIn('order_safety',r['review_reasons'])
    def test_five_tasks_not_five_commits(self):
        for i in range(5):
            task=copy.deepcopy(self.task);task['task_id']=f'T{i}'
            r=ops.check_task(self.root,task)
        self.assertEqual(r['action'],'review_required');self.assertEqual(r['pending_tasks'],5)
    def test_line_count_triggers(self):
        (self.root/'src/search.py').write_text('def search():\n    return 2\n'+'# explanation\n'*801)
        r=ops.check_task(self.root,self.task);self.assertIn('line_limit',r['review_reasons'])
    def test_vendor_count_exclusion_not_risk_waiver(self):
        (self.root/'vendor').mkdir();(self.root/'vendor/x.js').write_text('x\n'*900)
        n,excluded=ops.substantive_lines(self.root,self.base,self.config)
        self.assertLess(n,800);self.assertIn('vendor/x.js',excluded)
    def test_final_boundary_always_review(self):
        ops.check_task(self.root,self.task)
        self.assertEqual(ops.boundary(self.root,'B1','final')['action'],'review_required')
    def test_announced_area_change_closes_batch(self):
        ops.check_task(self.root,self.task)
        r=ops.boundary(self.root,'B1','area','another feature');self.assertEqual(r['action'],'review_required')
    def test_area_change_needs_description(self):
        ops.check_task(self.root,self.task)
        with self.assertRaisesRegex(ops.OpsError,'NEXT_AREA_DESCRIPTION'):ops.boundary(self.root,'B1','area','  ')
    def test_env_file_never_read(self):
        (self.root/'.env').write_text('danger')
        with self.assertRaisesRegex(ops.OpsError,'SENSITIVE_PATH'):ops.read_source(self.root,'.env')
    def test_operational_data_never_read(self):
        with self.assertRaisesRegex(ops.OpsError,'SENSITIVE_PATH'):ops.read_source(self.root,'data/users.json')
    def test_path_traversal(self):
        with self.assertRaises(ops.OpsError):ops.source_path(self.root,'../secret')
    def test_symlink_escape(self):
        (self.root/'src/link').symlink_to('/etc/passwd')
        with self.assertRaisesRegex(ops.OpsError,'SYMLINK'):ops.read_source(self.root,'src/link')
    def test_invalid_line_range(self):
        with self.assertRaisesRegex(ops.OpsError,'RANGE'):ops.excerpt(self.root,{'path':'src/search.py','start_line':1,'end_line':99})
    def test_duplicate_requirement(self):
        self.task['requirements'].append(copy.deepcopy(self.task['requirements'][0]))
        with self.assertRaisesRegex(ops.OpsError,'DUPLICATE'):ops.validate_task(self.root,self.task)
    def test_reserved_question_id(self):
        self.task['requirements'][0]['id']='impact'
        with self.assertRaisesRegex(ops.OpsError,'RESERVED'):ops.validate_task(self.root,self.task)
    def test_gemini_model_not_pinned(self):
        for value in ('gemini-4-hydrogen-high',None):
            self.config['models']['gemini']=value;self.write_config();ops.load_config(self.root)
        self.config['models']['gemini']='';self.write_config()
        with self.assertRaisesRegex(ops.OpsError,'INVALID_GEMINI_MODEL'):ops.load_config(self.root)
    def test_missing_required_test_requests_repair(self):
        self.task['tests']=[{'id':'u1','input_paths':['src/search.py']}]
        r=ops.check_task(self.root,self.task)
        self.assertEqual(r['action'],'repair_or_run_required_tests')
    def test_actual_test_receipt(self):
        self.task['tests']=[{'id':'u1','input_paths':['src/search.py']}]
        receipt=ops.run_test(self.root,self.task,'u1',[sys.executable,'-c','print("Ran 2 tests")'],'unit',10)
        self.assertTrue(receipt['passed']);self.assertEqual(receipt['selected_count'],2)
        self.assertEqual(ops.valid_tests(self.root,self.task)[1],[])
    def test_zero_test_not_pass(self):
        self.task['tests']=[{'id':'u1','input_paths':['src/search.py']}]
        receipt=ops.run_test(self.root,self.task,'u1',[sys.executable,'-c','print("Ran 0 tests")'],'unit',10)
        self.assertFalse(receipt['passed'])
    def test_stale_test_invalidated(self):
        self.task['tests']=[{'id':'u1','input_paths':['src/search.py']}]
        ops.run_test(self.root,self.task,'u1',[sys.executable,'-c','print("Ran 2 tests")'],'unit',10)
        (self.root/'src/search.py').write_text('def search():\n    return 3\n')
        self.assertEqual(ops.valid_tests(self.root,self.task)[1],['u1'])
    def test_missing_test_log_invalidated(self):
        self.task['tests']=[{'id':'u1','input_paths':['src/search.py']}]
        r=ops.run_test(self.root,self.task,'u1',[sys.executable,'-c','print("Ran 2 tests")'],'unit',10)
        Path(r['log_path']).unlink();self.assertEqual(ops.valid_tests(self.root,self.task)[1],['u1'])
    def test_state_outside_tracked_source(self):
        ops.check_task(self.root,self.task)
        self.assertTrue((oc.state_home(self.root)/'reviews.json').is_file())
        self.assertNotIn('agent-ops',self.git('status','--porcelain'))


class CodexRemovalTests(RepoFixture):
    """2026-12-05: the Codex subscription ended and its review dispatch is gone."""
    def test_dispatch_review_fails_with_clear_paseo_message(self):
        with self.assertRaisesRegex(ops.OpsError,'CODEX_REVIEW_DISPATCH_WITHDRAWN') as raised:
            ops.dispatch_review(self.root,'B1',str(self.root))
        self.assertIn('Paseo',str(raised.exception))
    def test_codex_companion_module_is_removed(self):
        self.assertFalse((SCRIPTS/'codex_direct.py').exists())


class GeminiResearchTests(RepoFixture):
    def test_gemini_model_optional(self):
        cmd=gr.build_argv(self.root,'abc',90,Path('/log'))
        self.assertNotIn('--model',cmd);self.assertNotIn('--mode',cmd);self.assertNotIn('--effort',cmd)
        cmd=gr.build_argv(self.root,'abc',90,Path('/log'),'gemini-4-neon-high')
        self.assertEqual(cmd[cmd.index('--model')+1],'gemini-4-neon-high')
    def test_gemini_runs_memory_capped(self):
        cmd=gr.build_argv(self.root,'abc',90,Path('/log'))
        self.assertEqual(cmd[:3],['systemd-run','--user','--scope']);self.assertIn('MemoryMax=8G',cmd)
        self.assertLess(cmd.index('MemoryMax=8G'),cmd.index('agy'))
    def test_gemini_shell_allowed(self):
        self.assertIn('셸·git 읽기·검색',gr.HEADER);self.assertIn('운영',gr.HEADER)


class ReviewPolicyConfigTests(unittest.TestCase):
    def test_real_config_has_no_codex_model_path(self):
        real=json.loads((ROOT/'docs/agent-ops-config.json').read_text())
        self.assertEqual(real['policy_version'],'2026-11-28')
        self.assertEqual(real['models']['review'],'gemini-4-neon-high')
        self.assertEqual(real['models']['gemini'],'gemini-4-hydrogen-high')
        self.assertEqual(real['models']['hy4flash_runtime_id'],'opencode-go/hy4-flash')
        for key in ('implementation_fallback','research','terra','gemini_on_quota_exceeded'):
            self.assertNotIn(key,real['models'])
        self.assertFalse([v for v in real['models'].values() if isinstance(v,str) and v.startswith('gpt-6')])
        assignment=real['review_assignment']
        self.assertEqual(assignment['default'],'Neon')
        self.assertEqual(assignment['neon_direct_fix'],'Opus')
        self.assertEqual(assignment['plan'],'Neon(계획 검토)')
        self.assertEqual(assignment['escalate_after_same_finding_fix_rounds'],5)
        self.assertEqual(assignment['escalation'],'Neon(계획 검토)')
        self.assertEqual(assignment['effective'],'2026-11-28 new jobs')


class PolicyRegressionTests(RepoFixture):
    def test_cached_assessment_still_honors_new_final_boundary(self):
        ops.check_task(self.root,self.task)
        ops.boundary(self.root,'B1','final')
        r=ops.check_task(self.root,self.task)
        self.assertEqual(r['action'],'review_required');self.assertTrue(r['deduplicated'])
    def test_test_kind_cannot_be_switched_to_bypass_zero_count(self):
        self.task['tests']=[{'id':'u1','input_paths':['src/search.py'],'kind':'unit'}]
        with self.assertRaisesRegex(ops.OpsError,'TEST_KIND_CONFLICT'):
            ops.run_test(self.root,self.task,'u1',[sys.executable,'-c','print("Ran 0 tests")'],'static',10)
    def test_environment_change_invalidates_receipt(self):
        self.task['tests']=[{'id':'u1','input_paths':['src/search.py']}]
        with patch.dict(os.environ,{'TZ':'UTC'}):
            ops.run_test(self.root,self.task,'u1',[sys.executable,'-c','print("Ran 2 tests")'],'unit',10)
        with patch.dict(os.environ,{'TZ':'Asia/Seoul'}):
            self.assertEqual(ops.valid_tests(self.root,self.task)[1],['u1'])
    def test_rust_multiple_binaries_do_not_look_like_zero_tests(self):
        text='test result: ok. 14 passed; 0 failed; 1 ignored;\ntest result: ok. 0 passed; 0 failed; 0 ignored;'
        self.assertEqual(ops.test_count(text,['cargo','test']),14)
    def test_snapshot_change_during_assessment_is_unverified(self):
        original=ops.excerpt
        def mutating(root,spec):
            res=original(root,spec)
            if spec['path']=='src/search.py':  # evidence read, after the source snapshot
                (self.root/'src/search.py').write_text('def search():\n    return 4\n')
            return res
        with patch.object(ops,'excerpt',side_effect=mutating):
            r=ops.check_task(self.root,self.task)
        self.assertIn('source_changed_during_assessment',r['errors']);self.assertEqual(r['action'],'collect_evidence')

if __name__ == '__main__':
    unittest.main()
