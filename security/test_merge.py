"""Exercise the merge decision without calling GitHub."""
from pathlib import Path
import runpy
import unittest

guard = runpy.run_path(str(Path(__file__).with_name("merge.py")))


class MergeTests(unittest.TestCase):
    def test_private_test_merge_email_or_wrong_parents_blocks_merge(self):
        check = guard["verify_merge_identity"]
        merge = {"parents": [{"sha": "main"}, {"sha": "head"}], "commit": {
            "author": {"email": "example@users.noreply.github.com"}, "committer": {"email": "noreply@github.com"}}}
        check(merge, "main", "head")
        with self.assertRaises(SystemExit):
            check(merge, "main", "different")
        merge["commit"]["author"]["email"] = "person@example.org"
        with self.assertRaises(SystemExit):
            check(merge, "main", "head")

    def test_all_jobs_on_the_latest_pr_commit_are_required(self):
        run = {"event": "pull_request", "head_sha": "head", "conclusion": "success"}
        jobs = [{"name": name, "conclusion": "success"} for name in guard["REQUIRED"]]
        check = guard["validate_jobs"]
        check(run, jobs, "head")
        for bad in [jobs[:-1], jobs + jobs[:1], [*jobs[:-1], {**jobs[-1], "conclusion": "skipped"}]]:
            with self.assertRaises(SystemExit):
                check(run, bad, "head")
        with self.assertRaises(SystemExit):
            check(run, jobs, "later")
        with self.assertRaises(SystemExit):
            check({**run, "event": "push"}, jobs, "head")

    def test_only_independent_current_approval_counts(self):
        approval = {"id": 1, "state": "APPROVED", "commit_id": "head", "user": {"login": "reviewer", "type": "User"}}
        check = guard["reviewers"]
        self.assertEqual(check([approval], "head", "author"), ["reviewer"])
        self.assertEqual(check([approval], "later", "author"), [])
        self.assertEqual(check([approval], "head", "reviewer"), [])
        dismissed = {**approval, "id": 2, "state": "DISMISSED"}
        self.assertEqual(check([dismissed, approval], "head", "author"), [])
        with self.assertRaises(SystemExit):
            check([approval, {**approval, "id": 2, "state": "CHANGES_REQUESTED"}], "head", "author")


if __name__ == "__main__":
    unittest.main()
