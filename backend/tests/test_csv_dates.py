import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.services import csv_store

HEADER = "date,username,model,organization,quantity\n"


class CsvDateTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(csv_store, "get_csv_dir", return_value=self.dir))
        self.path = csv_store.latest_csv_path()

    def upload(self, *rows):
        return csv_store.ingest_csv_text(HEADER + "".join(f"{date},{user},GPT,acme,{quantity}\n" for date, user, quantity in rows))

    def stored(self):
        return [(r["date"], r["username"], r["quantity"]) for r in csv_store.load_all_csv_records()]

    def test_spreadsheet_dates_are_stored_as_iso_and_replace_the_same_day(self):
        self.upload(("2026-09-01", "bob", 1))
        result = self.upload(("2026/9/1", "bob", 2), ("2026/10/12", "bob", 3))
        self.assertEqual(result["date_range"], {"start": "2026-09-01", "end": "2026-10-12"})
        self.assertEqual(self.stored(), [("2026-09-01", "bob", "2"), ("2026-10-12", "bob", "3")])

    def test_formats(self):
        for values, expected in (
            (["2026/09/01 00:00", "2026.9.2", "2026年9月3日"], ["2026-09-01", "2026-09-02", "2026-09-03"]),
            (["9/1/2026", "9/30/2026"], ["2026-09-01", "2026-09-30"]),
            (["1/9/2026", "30/9/2026"], ["2026-09-01", "2026-09-30"]),
        ):
            mapping, unreadable = csv_store._iso_dates(set(values))
            self.assertEqual(([mapping[v] for v in values], unreadable), (expected, []))

    def test_dates_that_would_be_a_guess_are_refused_without_storing_anything(self):
        for value in ("9/1/2026", "46266", "2026/13/1", "9/1/26"):
            result = self.upload((value, "bob", 1))
            self.assertEqual((result["code"], result["value"]), ("unreadable_date", value))
        self.assertFalse(self.path.exists())

    def test_rows_stored_by_older_versions_are_repaired_once_with_a_backup(self):
        original = HEADER + "2026-09-01,bob,GPT,acme,5\n2026/9/1,amy,GPT,acme,1\n2026/9/1,bob,GPT,acme,5\n2026/9/2,bob,GPT,acme,7\n2026-09-02,bob,GPT,acme,8\n"
        self.path.write_text(original, encoding="utf-8")
        expected = [("2026-09-01", "amy", "1"), ("2026-09-01", "bob", "5"), ("2026-09-02", "bob", "8")]
        self.assertEqual(self.stored(), expected)
        backup = self.dir / "ai_usage_latest.before-date-repair.bak"
        self.assertEqual(backup.read_text(encoding="utf-8"), original)
        modified = self.path.stat().st_mtime_ns
        self.assertEqual(self.stored(), expected)
        self.assertEqual(self.path.stat().st_mtime_ns, modified)


if __name__ == "__main__":
    unittest.main()
