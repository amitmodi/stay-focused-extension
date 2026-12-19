"""Check a PR from a trusted checkout. The default operation is read-only."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
GH = shutil.which("gh") or str(ROOT / ".tools/gh")
POLICY = json.loads((ROOT / "security/protection.json").read_text())
REQUIRED = {check["context"] for check in POLICY["required_status_checks"]["checks"]}


def require(condition, reason):
    if not condition:
        sys.exit("Merge blocked. " + reason)


def github(*args):
    return json.loads(subprocess.check_output([GH, *args], cwd=ROOT))


def validate_jobs(run, jobs, head):
    require(run["head_sha"] == head and run["event"] == "pull_request"
            and run["conclusion"] == "success", "The latest PR workflow must succeed on the current commit.")
    for name in REQUIRED:
        results = [j["conclusion"] for j in jobs if j["name"] == name]
        require(results == ["success"], f"One successful result required for {name}.")


def reviewers(reviews, head, author):
    # Only each reviewer's last decision counts. A comment does not erase a veto.
    latest = {}
    for review in sorted(reviews, key=lambda r: r["id"]):
        if review["state"] in {"APPROVED", "DISMISSED", "CHANGES_REQUESTED"}:
            latest[review["user"]["login"]] = review
    require(all(r["state"] != "CHANGES_REQUESTED" for r in latest.values()), "Resolve changes requested.")
    return [user for user, r in latest.items() if user != author and r["user"]["type"] == "User"
            and r["state"] == "APPROVED" and r["commit_id"] == head]


def verify_merge_identity(commit, base, head):
    require([p["sha"] for p in commit["parents"]] == [base, head], "The test merge must match the current PR.")
    for role in ("author", "committer"):
        email = commit["commit"][role]["email"].lower()
        require(email == "noreply@github.com" or email.endswith("@users.noreply.github.com"),
                "The test merge contains a private address. Check GitHub email privacy and refresh the PR.")


def verify(repo, number, merge):
    def api(path, *args):
        return github("api", f"repos/{repo}/{path}", *args)

    path = f"pulls/{number}"
    pr = api(path)
    require(pr["state"] == "open" and pr["base"]["ref"] == "main", "An open PR targeting main is required.")
    head, base = pr["head"]["sha"], pr["base"]["sha"]
    runs = api(f"actions/workflows/verify.yml/runs?event=pull_request&head_sha={head}")["workflow_runs"]
    matches = [r for r in runs if any(p["number"] == number for p in r["pull_requests"])]
    require(matches, "No verification run found for this PR and commit.")
    run = max(matches, key=lambda r: r["id"])
    jobs = api(f"actions/runs/{run['id']}/jobs?filter=latest&per_page=100")["jobs"]
    validate_jobs(run, jobs, head)
    print("All required jobs passed on " + head[:12] + ".")
    require(pr.get("merge_commit_sha"), "GitHub has not prepared the test merge.")
    verify_merge_identity(api("commits/" + pr["merge_commit_sha"]), base, head)
    require(not pr["draft"], "Take the PR out of draft after review.")
    require(pr["mergeable_state"] == "clean" and api(f"compare/{base}...{head}")["behind_by"] == 0,
            "Update the branch and resolve conflicts before merging.")
    data = api(path + "/reviews?per_page=100", "--paginate", "--slurp")
    approvals = reviewers([r for page in data for r in page], head, pr["user"]["login"])
    require(any(api("collaborators/" + user + "/permission")["permission"] in {"write", "admin"}
                for user in approvals), "An independent maintainer must approve the current commit.")
    owner, name = repo.split("/")
    query = """query($owner:String!,$name:String!,$number:Int!) {
        repository(owner:$owner,name:$name) { pullRequest(number:$number) {
          reviewThreads(first:100) { pageInfo { hasNextPage } nodes { isResolved } }
        } }
    }"""
    result = github("api", "graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name,
                    "-F", f"number={number}")
    threads = result["data"]["repository"]["pullRequest"]["reviewThreads"]
    require(not threads["pageInfo"]["hasNextPage"] and all(t["isResolved"] for t in threads["nodes"]),
            "All review threads must be verifiably resolved.")
    require(api("branches/main")["commit"]["sha"] == base, "Main changed during review. Run the checks again.")
    print(f"Review checks passed for {repo} PR #{number} at {head}.")
    if merge:
        response = api(path + "/merge", "--method", "PUT", "-f", "sha=" + head, "-f", "merge_method=squash")
        require(response["merged"], "GitHub did not confirm the merge.")
        print("Merged as " + response["sha"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("number", type=int)
    parser.add_argument("--merge", action="store_true", help="Squash the checked revision into main after verification")
    args = parser.parse_args()
    repository = github("repo", "view", "--json", "nameWithOwner")["nameWithOwner"]
    verify(repository, args.number, args.merge)
