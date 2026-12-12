import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

from scripts.build_leaderboard_data import load_submission, published_trajectories

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "submissions/0.2.0/20261016_claude_code_claude_opus_5_5"
ENTRY_ID = "0.2.0/" + PACKAGE.name


class UnverifiedEntryTest(unittest.TestCase):
    def test_official_entry_can_be_unverified_without_changing_scores(self):
        metrics = json.loads((PACKAGE / "results/metrics.json").read_text())
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "catalog").mkdir()
            (root / "catalog/unverified.json").write_text(
                json.dumps({ENTRY_ID: {"reason": "Trajectories were not provided."}})
            )
            summary, detail = load_submission(PACKAGE, "0.2.0", {}, repo_root=root)
            self.assertTrue(summary["official"])
            self.assertEqual(summary["verification_status"], "unverified")
            self.assertEqual(
                summary["verification_reason"], "Trajectories were not provided."
            )
            self.assertIsNone(summary["trajectories_url"])
            self.assertEqual(summary["mean_rca_f1"], metrics["mean_rca_f1"])
            self.assertEqual(detail["verification_status"], "unverified")

    def test_unverified_status_requires_an_explanation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "catalog").mkdir()
            for review in (None, {}, {"reason": ""}):
                with self.subTest(review=review):
                    (root / "catalog/unverified.json").write_text(
                        json.dumps({ENTRY_ID: review})
                    )
                    with self.assertRaisesRegex(ValueError, "requires a reason"):
                        load_submission(PACKAGE, "0.2.0", {}, repo_root=root)

    def test_entry_without_published_trajectories_is_unverified(self):
        metrics = json.loads((PACKAGE / "results/metrics.json").read_text())
        folder = "trajectories/0.2.0/" + PACKAGE.name
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            summary, _ = load_submission(
                PACKAGE, "0.2.0", {}, repo_root=root, published={"other"}
            )
            self.assertEqual(summary["verification_status"], "unverified")
            self.assertEqual(
                summary["verification_reason"], "Trajectories were not provided."
            )
            self.assertIsNone(summary["trajectories_url"])
            self.assertEqual(summary["mean_rca_f1"], metrics["mean_rca_f1"])
            # Published trajectories, or no check at all, keep the entry verified.
            for published in ({folder}, None):
                with self.subTest(published=published):
                    summary, _ = load_submission(
                        PACKAGE, "0.2.0", {}, repo_root=root, published=published
                    )
                    self.assertEqual(summary["verification_status"], "verified")
                    self.assertTrue(summary["trajectories_url"].endswith(folder))


class PublishedTrajectoriesTest(unittest.TestCase):
    @staticmethod
    def _page(entries, link=""):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = json.dumps(entries).encode()
        response.headers = {"Link": link}
        return response

    def test_lists_folders_across_pages(self):
        pages = [
            self._page(
                [{"type": "directory", "path": "trajectories/0.2.0/a"},
                 {"type": "file", "path": "trajectories/0.2.0/README.md"}],
                '<https://huggingface.co/next>; rel="next"',
            ),
            self._page([{"type": "directory", "path": "trajectories/0.2.0/b"}]),
        ]
        with mock.patch("urllib.request.urlopen", side_effect=pages) as urlopen:
            folders = published_trajectories("0.2.0")
        self.assertEqual(folders, {"trajectories/0.2.0/a", "trajectories/0.2.0/b"})
        self.assertEqual(urlopen.call_args_list[1].args[0], "https://huggingface.co/next")

    def test_missing_release_folder_has_no_trajectories(self):
        error = urllib.error.HTTPError("url", 404, "Not Found", {}, io.BytesIO())
        with mock.patch("urllib.request.urlopen", side_effect=error):
            self.assertEqual(published_trajectories("9.9.9"), set())
