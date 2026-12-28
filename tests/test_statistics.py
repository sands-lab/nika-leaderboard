import unittest

from scripts.build_leaderboard_data import align_tasks, rank_statistics


class RankingStatisticsTest(unittest.TestCase):
    def test_complete_entries_with_different_case_ids_keep_confidence_intervals(self):
        entries = [
            {
                "id": name,
                "benchmark_version": "0.2.0",
                "split": "test",
                "mean_rca_f1": 0.5,
            }
            for name in ("original", "paired", "revised")
        ]
        scores = {
            "original": {("a", "lab", "x"): 0.0, ("b", "lab", "y"): 1.0},
            "paired": {("a", "lab", "x"): 0.0, ("b", "lab", "y"): 1.0},
            "revised": {("a", "lab", "x"): 0.0, ("c", "lab", "y"): 1.0},
        }
        rank_statistics(entries, scores)
        for entry in entries:
            self.assertEqual(entry["rca_f1_ci"], [0.0, 1.0])
            self.assertEqual(entry["rank"], 1)
            self.assertEqual(entry["beaten_by"], [])
        first = {e["id"]: e["rca_f1_ci"] for e in entries}
        entries.reverse()
        rank_statistics(entries, scores)
        self.assertEqual(first, {e["id"]: e["rca_f1_ci"] for e in entries})

    def test_corrected_tasks_are_compared_with_their_counterparts(self):
        reference = [("a1", "lab", "x"), ("b1", "lab", "y"), ("b2", "lab", "y"),
                     ("c1", "lab", "z"), ("d1", "lab", "w")]
        revised = [("b2", "lab", "y"), ("a2", "lab", "x"), ("e1", "lab", "v"),
                   ("c2", "campus", "z"), ("b3", "lab", "y")]
        self.assertEqual(
            [task[0] for task in align_tasks(reference, revised)],
            ["a2", "b3", "b2", "c2", "e1"],
        )

    def test_small_lead_across_task_corrections_is_a_tie(self):
        def entry(name, key, lead):
            values = [i % 2 for i in range(40)]
            values[0] += lead
            tasks = {(f"{key}{i}", "lab", f"p{i}"): v for i, v in enumerate(values)}
            return {
                "id": name, "benchmark_version": "0.2.0", "split": "test",
                "mean_rca_f1": sum(values) / 40,
            }, tasks

        ahead, ahead_tasks = entry("ahead", "old", 0.5)
        behind, behind_tasks = entry("behind", "new", 0.0)
        rank_statistics([ahead, behind], {"ahead": ahead_tasks, "behind": behind_tasks})
        self.assertGreater(ahead["mean_rca_f1"], behind["mean_rca_f1"])
        self.assertEqual((ahead["rank"], behind["rank"]), (1, 1))

    def test_tied_ranks_stay_consecutive(self):
        entries = [
            {
                "id": name,
                "benchmark_version": "0.2.0",
                "split": "test",
                "mean_rca_f1": score,
            }
            for name, score in (("a", 0.9), ("b", 0.9), ("c", 0.5), ("d", 0.1))
        ]
        rank_statistics(entries, {})
        by_id = {e["id"]: e for e in entries}
        self.assertEqual(by_id["a"]["rank"], 1)
        self.assertEqual(by_id["b"]["rank"], 1)
        self.assertEqual(by_id["c"]["rank"], 2)
        self.assertEqual(by_id["d"]["rank"], 3)
        self.assertEqual(by_id["a"]["beaten_by"], [])
        self.assertEqual(by_id["b"]["beaten_by"], [])
        self.assertEqual(by_id["c"]["beaten_by"], ["a", "b"])
        self.assertEqual(by_id["d"]["beaten_by"], ["a", "b", "c"])


if __name__ == "__main__":
    unittest.main()
