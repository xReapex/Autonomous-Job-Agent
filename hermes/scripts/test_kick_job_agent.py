"""python3 -m pytest -q (or python3 -m unittest test_kick_job_agent) from hermes/scripts/."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kick_job_agent as kick  # noqa: E402
from kick_job_agent import MIN_INTERVAL_SECONDS, main, queue_fingerprint, remember_start, should_start  # noqa: E402


def ok(stdout=""):
    return SimpleNamespace(returncode=0, stdout=stdout)


def rc(code):
    return SimpleNamespace(returncode=code, stdout="")


class KickJobAgentTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = Path(self.tmp.name) / "s.json"
        self.saved = {k: os.environ.get(k) for k in ("JC_AGENT_UNIT", "JC_DATA", "BUN_BIN")}
        os.environ["JC_DATA"] = self.tmp.name
        os.environ.pop("JC_AGENT_UNIT", None)
        os.environ["BUN_BIN"] = "/opt/bun"

    def tearDown(self):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def test_does_not_start_worker_when_nothing_is_pending(self):
        run = Mock(return_value=ok('{"pending":0}\n'))
        self.assertEqual(main(run=run, state_file=self.state), 0)
        self.assertEqual(run.call_count, 1)
        command = run.call_args_list[0].args[0]
        self.assertEqual(command[:2], ["/opt/bun", "run"])
        self.assertTrue(command[2].endswith("cockpit/automation_queue.ts"))

    def test_starts_the_default_unit_when_an_offer_is_pending(self):
        run = Mock(side_effect=[ok('{"pending":1}\n'), rc(3), ok()])
        self.assertEqual(main(run=run, state_file=self.state), 0)
        self.assertEqual(run.call_count, 3)
        self.assertEqual(run.call_args_list[2].args[0], ["systemctl", "--user", "start", "--no-block", "aja-agent.service"])

    def test_unit_name_comes_from_env(self):
        os.environ["JC_AGENT_UNIT"] = "my-agent.service"
        run = Mock(side_effect=[ok('{"pending":1}\n'), rc(3), ok()])
        main(run=run, state_file=self.state)
        self.assertIn("my-agent.service", run.call_args_list[1].args[0])
        self.assertIn("my-agent.service", run.call_args_list[2].args[0])

    def test_does_not_restart_worker_on_an_unchanged_queue(self):
        out = '{"pending":2,"pendingKeys":["https://a/1","https://b/2"]}\n'
        run = Mock(side_effect=[ok(out), rc(3), ok()])
        self.assertEqual(main(run=run, state_file=self.state), 0)
        self.assertEqual(run.call_count, 3)
        # Même file dix minutes plus tard : on ne relance pas.
        run2 = Mock(side_effect=[ok(out)])
        self.assertEqual(main(run=run2, state_file=self.state), 0)
        self.assertEqual(run2.call_count, 1)
        # Une offre nouvelle dans la file : on relance.
        out3 = '{"pending":3,"pendingKeys":["https://a/1","https://b/2","https://c/3"]}\n'
        run3 = Mock(side_effect=[ok(out3), rc(3), ok()])
        self.assertEqual(main(run=run3, state_file=self.state), 0)
        self.assertEqual(run3.call_count, 3)

    def test_does_not_consume_a_changed_queue_while_worker_is_active(self):
        out = '{"pending":2,"pendingKeys":["https://a/1","https://b/2"]}\n'
        run = Mock(side_effect=[ok(out), ok("active\n")])
        self.assertEqual(main(run=run, state_file=self.state), 0)
        self.assertEqual(run.call_count, 2)
        self.assertFalse(self.state.exists())

    def test_failed_systemd_start_does_not_consume_the_queue(self):
        run = Mock(side_effect=[ok('{"pending":1,"pendingKeys":["https://a/1"]}\n'), rc(3), rc(1)])
        self.assertEqual(main(run=run, state_file=self.state), 1)
        self.assertFalse(self.state.exists())

    def test_restarts_after_the_minimum_interval_even_if_unchanged(self):
        fp = queue_fingerprint({"pendingKeys": ["x"]})
        remember_start(fp, self.state, now=1000)
        self.assertFalse(should_start(fp, self.state, now=1000 + MIN_INTERVAL_SECONDS - 1))
        self.assertTrue(should_start(fp, self.state, now=1000 + MIN_INTERVAL_SECONDS))
        self.assertEqual(queue_fingerprint({"pendingKeys": ["b", "a"]}), queue_fingerprint({"pendingKeys": ["a", "b"]}))

    def test_linkedin_login_state_change_restarts_an_unchanged_queue(self):
        pending = {"pendingKeys": ["https://www.linkedin.com/jobs/view/12345678/"], "linkedinSession": "login_required"}
        ready = {**pending, "linkedinSession": "ready:easy_apply"}
        self.assertNotEqual(queue_fingerprint(pending), queue_fingerprint(ready))

    def test_fails_closed_when_queue_sync_fails(self):
        run = Mock(return_value=rc(2))
        self.assertEqual(main(run=run, state_file=self.state), 2)
        self.assertEqual(run.call_count, 1)

    def test_fails_closed_on_unparseable_queue_output(self):
        run = Mock(return_value=ok("not json\n"))
        self.assertEqual(main(run=run, state_file=self.state), 1)
        self.assertEqual(run.call_count, 1)

    def test_default_state_file_lives_in_jc_data(self):
        self.assertEqual(kick.state_path(), Path(self.tmp.name) / "job-agent-kick-state.json")


if __name__ == "__main__":
    unittest.main()
