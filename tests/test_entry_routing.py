import json
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = yaml.safe_load(
    (ROOT / ".github/workflows/validate-submission.yml").read_text()
)
SCRIPT = WORKFLOW["jobs"]["changes"]["steps"][0]["with"]["script"]
PACKAGE = "submissions/0.2.0/example"


class EntryRoutingTest(unittest.TestCase):
    def route(
        self, files, policy, changed_files=None, updated_head=False, hub=None
    ):
        # By default every entry names trajectories that are on Hub main.
        hub = hub or {"main": "all", "prs": []}
        fixture = {
            "updated_head": updated_head,
            "files": files,
            "policy": policy,
            "changed_files": len(files) if changed_files is None else changed_files,
            "hub": hub,
        }
        harness = """
const fixture = JSON.parse(process.argv[1]);
const output = {};
const context = {repo: {owner: 'sands-lab', repo: 'nika-leaderboard'},
  sha: 'trusted-workflow-sha', payload: {pull_request: {number: 87}}};
const core = {setOutput: (key, value) => {output[key] = value}, info: () => {}};
process.env.TRAJECTORY_WAIT_MS = '0';
const relOf = path => 'trajectories/' + path.split('/').slice(1, 3).join('/');
global.fetch = async url => {
  const json = body => ({ok: true, status: 200, json: async () => body});
  const tree = url.match(/tree\/main\/(.+)$/);
  if (tree) {
    const onMain = fixture.hub.main === 'all' || fixture.hub.main.includes(tree[1]);
    return onMain ? json([{path: tree[1] + '/README.md'}]) : {ok: false, status: 404};
  }
  const discussions = fixture.hub.prs.map(rel => ({isPullRequest: true, title: 'Add trajectories ' + rel}));
  return json({start: 0, count: discussions.length, discussions});
};
let reads = 0;
const github = {rest: {pulls: {get: async () => ({data: {
  head: {sha: reads++ && fixture.updated_head ? 'updated-pr-sha' : 'entry-pr-sha'},
  changed_files: fixture.changed_files}}), listFiles: {}},
  repos: {getContent: async (args) => {
    if (args.path.endsWith('/results/identity.yaml')) {
      if (args.ref !== 'entry-pr-sha') throw new Error('Identity read from another revision');
      if ((fixture.hub.undeclared || []).includes(args.path)) return {data: {content: Buffer.from('run: {}').toString('base64')}};
      const text = 'trajectories_relpath: ' + relOf(args.path);
      return {data: {content: Buffer.from(text).toString('base64')}};
    }
    if (args.ref !== 'trusted-workflow-sha') throw new Error('Untrusted policy revision');
    if (args.path !== 'catalog/unverified.json') throw new Error('Unexpected policy path');
    if (fixture.policy === null) throw Object.assign(new Error('Not found'), {status: 404});
    return {data: {content: Buffer.from(JSON.stringify(fixture.policy)).toString('base64')}};
  }}}, paginate: async () => fixture.files};
(async () => { SCRIPT; process.stdout.write(JSON.stringify(output)); })()
  .catch(error => {process.stderr.write(error.message); process.exitCode = 1});
""".replace("SCRIPT", SCRIPT)
        return subprocess.run(
            ["node", "-e", harness, json.dumps(fixture)],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_only_trusted_policy_selects_unverified_scores(self):
        result = self.route(
            [{"filename": PACKAGE + "/metadata.yaml"}],
            {"0.2.0/example": {"reason": "Trajectories not provided."}},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        output = json.loads(result.stdout)
        self.assertEqual(output["unverified_packages"], PACKAGE)
        self.assertEqual(output["audit_packages"], "")
        self.assertEqual(output["scores_ref"], "entry-pr-sha")

    def test_policy_names_the_release_copy_an_entry_ran(self):
        files = [{"filename": PACKAGE + "/metadata.yaml"}]
        review = {"reason": "Trajectories not provided."}
        for commit, expected in [("a" * 40, f"{PACKAGE} {'a' * 40}"), (None, "")]:
            policy = {**review, **({"release_commit": commit} if commit else {})}
            result = self.route(files, {"0.2.0/example": policy})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["release_commits"], expected)
        result = self.route(files, {"0.2.0/example": {**review, "release_commit": "dev"}})
        self.assertNotEqual(result.returncode, 0)

    def test_missing_policy_requires_trajectory_audit(self):
        result = self.route([{"filename": PACKAGE + "/metadata.yaml"}], None)
        self.assertEqual(result.returncode, 0, result.stderr)
        output = json.loads(result.stdout)
        self.assertEqual(output["audit_packages"], PACKAGE)
        self.assertEqual(output["unverified_packages"], "")

    def test_mixed_entries_keep_their_respective_checks(self):
        result = self.route(
            [
                {"filename": PACKAGE + "/metadata.yaml"},
                {"filename": "submissions/0.2.0/other/metadata.yaml"},
            ],
            {"0.2.0/example": {"reason": "Trajectories not provided."}},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        output = json.loads(result.stdout)
        self.assertEqual(output["unverified_packages"], PACKAGE)
        self.assertEqual(output["audit_packages"], "submissions/0.2.0/other")

    def test_invalid_policy_and_incomplete_inventory_fail(self):
        for policy, changed_files in [({"0.2.0/example": {"reason": ""}}, 1), ({}, 2)]:
            result = self.route(
                [{"filename": PACKAGE + "/metadata.yaml"}], policy, changed_files
            )
            self.assertNotEqual(result.returncode, 0)

    def test_changing_pr_head_rejects_discovery(self):
        result = self.route(
            [{"filename": PACKAGE + "/metadata.yaml"}], {}, updated_head=True
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("PR changed during package discovery", result.stderr)

    def test_entries_without_trajectories_get_scores_only_validation(self):
        names = ["merged", "pending", "absent", "undeclared"]
        files = [{"filename": f"submissions/0.2.0/{n}/metadata.yaml"} for n in names]
        hub = {
            "main": ["trajectories/0.2.0/merged"],
            "prs": ["trajectories/0.2.0/pending"],
            "undeclared": ["submissions/0.2.0/undeclared/results/identity.yaml"],
        }
        result = self.route(files, None, hub=hub)
        self.assertEqual(result.returncode, 0, result.stderr)
        output = json.loads(result.stdout)
        self.assertEqual(
            output["audit_packages"],
            "submissions/0.2.0/merged\nsubmissions/0.2.0/pending",
        )
        missing = "submissions/0.2.0/absent\nsubmissions/0.2.0/undeclared"
        self.assertEqual(output["missing_trajectories"], missing)
        self.assertEqual(output["unverified_packages"], missing)
