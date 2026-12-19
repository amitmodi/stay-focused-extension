"""Checks for authenticated evaluation transport without any cloud requests."""
import base64
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace as Obj
import unittest
from unittest.mock import Mock, patch

from evaluation.oci_worker import connection, run_job
from evaluation.pilot import run_cloud
from evaluation.test_core import case, GOOD


class OciTransportTests(unittest.TestCase):
    def test_local_transport_only_sends_model_inputs_and_retains_receipts(self):
        item = case(action="allow")
        item["privacy"] = {"reviewed": True}
        receipt = {"case_id": "c1", "state": "complete", "model": "xai.grok-4.6",
                   "response": GOOD, "error": None, "provider_region": "us-ashburn-1"}
        dispatched = {"case_id": "c1", "state": "dispatched", "model": "xai.grok-4.6"}

        class Input(io.StringIO):
            def close(self):
                self.script = self.getvalue()
                super().close()

        process = Obj(stdin=Input(), stdout=io.StringIO(json.dumps(dispatched) + "\n" + json.dumps(receipt) + "\n"),
                      stderr=io.StringIO(), wait=lambda: None, returncode=0)
        args = Obj(model="xai.grok-4.6", transport="local-oci", oci_region="us-ashburn-1",
                   oci_compartment="test-compartment", oci_config_file="/test/config", oci_profile="test-session",
                   oci_python="/test/python", split="development")
        with tempfile.TemporaryDirectory() as directory, patch("evaluation.pilot.subprocess.Popen", return_value=process) as launch:
            with redirect_stdout(io.StringIO()):
                rows = run_cloud([item], args, Path(directory))
            self.assertEqual(rows[0]["action"], "allow")
            self.assertEqual(launch.call_args.args[0], ["/test/python", "-u", "-"])
            encoded = re.search(r"b64decode\('([A-Za-z0-9+/=]+)'\)", process.stdin.script).group(1)
            job = json.loads(base64.b64decode(encoded))
            self.assertEqual(set(job["requests"][0]), {"case_id", "input"})
            self.assertEqual(set(job["requests"][0]["input"]), {"title", "channel", "description"})
            self.assertNotIn("annotation", job)
            self.assertNotIn("source_url", job["requests"][0])
            self.assertEqual((Path(directory) / "receipts.jsonl").stat().st_mode & 0o777, 0o600)
            identity = json.loads((Path(directory) / "run.json").read_text())
            self.assertEqual(identity["execution"]["auth"], "security_token")
            self.assertNotIn("config_file", identity["execution"])

    def test_access_failure_records_first_attempt_and_stops_batch(self):
        class Denied(Exception):
            status = 403

        client = Obj(chat=Mock(side_effect=Denied("PRIVATE DETAIL MUST NOT BE LOGGED")))
        models = Obj(**{name: Obj for name in ["GenericChatRequest", "SystemMessage", "TextContent", "UserMessage",
                     "JsonSchemaResponseFormat", "ResponseJsonSchema", "ChatDetails", "OnDemandServingMode"]})
        sdk = Obj(generative_ai_inference=Obj(models=models))
        job = {"model": "xai.grok-4.6", "max_completion_tokens": 700, "prompt": "test", "schema": {"properties": {}},
               "requests": [{"case_id": c, "input": {"title": "test", "channel": "test", "description": "test"}}
                            for c in ["first", "second"]]}
        output = io.StringIO()
        with patch.dict("sys.modules", {"oci": sdk}), patch("evaluation.oci_worker.connection", return_value=(client, "us-ashburn-1", "test")), redirect_stdout(output):
            with self.assertRaisesRegex(RuntimeError, "stopped before further model requests"):
                run_job(job)
        self.assertEqual(client.chat.call_count, 1)
        receipts = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([r["state"] for r in receipts], ["dispatched", "complete"])
        self.assertEqual(receipts[-1]["http_status"], 403)
        self.assertNotIn("PRIVATE DETAIL", output.getvalue())

    def test_local_route_refuses_non_session_profile(self):
        sdk = Obj(config=Obj(from_file=Mock(return_value={"key_file": "/never-read"})))
        with patch.dict("sys.modules", {"oci": sdk}):
            with self.assertRaisesRegex(ValueError, "not a session profile"):
                connection({"mode": "security_token", "config_file": "/test/config", "profile": "test",
                            "region": "us-ashburn-1", "compartment": "test"})


if __name__ == "__main__":
    unittest.main()
