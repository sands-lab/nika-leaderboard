"""Exercise the trusted PR reporting and merge steps without GitHub access."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

from scripts.build_leaderboard_data import load_submission

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github/workflows"
FLAGS = {"trial_1": [{"rule": "RULE-1", "title": "Example", "steps": [3, 5]}]}


class SubmissionAuditTest(unittest.TestCase):
    def test_only_details_export_the_versioned_score_and_citations(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory) / "20261101_agent_model"
            results = package / "results"
            results.mkdir(parents=True)
            (package / "metadata.yaml").write_text("info: {name: Test}")
            (results / "identity.yaml").write_text("run: {official: true}")
            (results / "metrics.json").write_text('{"mean_rca_f1": 1}')
            audit = {
                "kb_revision": "a" * 64,
                "scores": {"rca_f1_audited": 0.5},
                "flagged_trials": FLAGS,
                "trials": {"trial_1": [{"excerpt": "private"}]},
            }
            (package / "audit.json").write_text(json.dumps(audit))
            summary, detail = load_submission(package, "0.2.0", {}, repo_root=ROOT)
            self.assertEqual(summary["mean_rca_f1"], 1)
            self.assertNotIn("audit", summary)
            self.assertEqual(
                detail["audit"],
                {
                    "kb_revision": "a" * 64,
                    "rca_f1_audited": 0.5,
                    "flagged_trials": FLAGS,
                },
            )

    def test_blocking_report_reaches_maintainers_and_prevents_auto_merge(self):
        jobs = yaml.safe_load((WORKFLOWS / "validate-submission.yml").read_text())[
            "jobs"
        ]
        self.assertIn("audit-report", jobs["validate"]["needs"])
        script = jobs["audit-report"]["steps"][-1]["with"]["script"]
        mocks = """
const context = {repo: {owner:'org',repo:'repo'}};
const core = {summary:{addRaw:()=>({write:()=>{}})},setFailed:console.log};
const issues = {
  getLabel: async()=>({}),
  addLabels: ({labels})=>console.log(...labels),
  createComment: ({body})=>console.log(body),
};
const github = {paginate:async()=>[],rest:{issues,pulls:{
  get:async()=>({data:{head:{sha:'head'},auto_merge:{},labels:[]}})
}}};
Object.assign(process.env,{PR_NUMBER:'1',SCORES_REF:'head',AUDIT_PACKAGES:'entry',AUDIT_RESULT:'success'});
"""
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory) / "audit-reports/entry"
            folder.mkdir(parents=True)
            (folder / "audit.json").write_text(
                json.dumps({"verdict": "block", "flagged_trials": FLAGS})
            )
            output = subprocess.check_output(
                ["node", "-e", mocks + "(async()=>{\n" + script + "})();"],
                cwd=directory,
                text=True,
            )
        for text in (
            "audit-flagged",
            "trial_1",
            "RULE-1",
            "3, 5",
            "Disable auto-merge",
        ):
            self.assertIn(text, output)

        bot = yaml.safe_load((WORKFLOWS / "auto-merge-catalog-bot.yml").read_text())
        merge = bot["jobs"]["merge"]["steps"][-1]["run"]
        # Simulate an otherwise eligible bot proposal with the audit label.
        stub = """
gh() {
  case "$2" in
    list) echo 1 ;;
    view) if [[ "$*" == *--jq* ]]; then echo audit-flagged; fi ;;
    diff) echo catalog/models.json ;;
    merge) echo MERGED ;;
  esac
}
jq() { echo CLEAN; }
export BOT_LOGIN=bot LABEL=catalog IDLE_SECONDS=0
"""
        result = subprocess.check_output(["bash", "-c", stub + merge], text=True)
        self.assertIn("requires a maintainer", result)
        self.assertNotIn("MERGED", result)
