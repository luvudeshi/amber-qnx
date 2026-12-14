#!/usr/bin/env python3
"""Stdlib tests for the plug-pull scorecard. No network."""

import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
SCORE = HERE / "score.py"
CAMPAIGN = HERE / "campaign.py"
HEADER = ROOT / "src" / "common" / "edr_record.h"

SIZE_DEFINE = re.compile(
    r"(?m)^[ \t]*#define[ \t]+EDR_RECORD_SIZE[ \t]+(\d+)u?\b"
)


def record_size():
    """Read EDR_RECORD_SIZE from the recorder header. Do not hardcode it."""
    text = HEADER.read_text(encoding="utf-8")
    match = SIZE_DEFINE.search(text)
    if not match:
        raise RuntimeError(f"EDR_RECORD_SIZE not defined in {HEADER}")
    return int(match.group(1))


RECORD_SIZE = record_size()


class ScoreTests(unittest.TestCase):
    def write_record(self, directory, seq, kind, nbytes=None, ext="edr"):
        if nbytes is None:
            nbytes = RECORD_SIZE
        path = directory / f"event_{seq:06d}_{kind}.{ext}"
        path.write_bytes(b"\x00" * nbytes)
        return path

    def score(self, directory, verify=False):
        cmd = [sys.executable, str(SCORE)]
        if not verify:
            cmd.append("--no-verify")
        cmd.append(str(directory))
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.stderr, "", proc.stderr)
        lines = proc.stdout.splitlines()
        self.assertEqual(len(lines), 1, proc.stdout)
        return proc.returncode, lines[0]

    def test_record_size_comes_from_header(self):
        self.assertGreater(RECORD_SIZE, 0)
        self.assertIn(f"#define EDR_RECORD_SIZE {RECORD_SIZE}", HEADER.read_text(encoding="utf-8"))

    def test_empty_dir_is_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, line = self.score(Path(tmp))
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=absent corrupt=0 phase1=NONE")

    def test_log_without_events_stays_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "commit.log").write_text(
                "seq=1 phase=pre commit_us=1000 deadline_ms=100 result=ON_TIME\n",
                encoding="utf-8",
            )
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=absent corrupt=0 phase1=NONE")

    def test_pre_file_is_pre_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=pre-only corrupt=0 phase1=NONE")

    def test_pre_and_full_is_full(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            self.write_record(directory, 1, "full")
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=full corrupt=0 phase1=NONE")

    def test_full_without_pre_is_corrupt(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "full")
            code, line = self.score(directory)
        self.assertEqual(code, 1)
        self.assertEqual(line, "verdict=corrupt corrupt=1 phase1=NONE")

    def test_short_pre_file_is_corrupt(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre", nbytes=RECORD_SIZE - 1)
            code, line = self.score(directory)
        self.assertEqual(code, 1)
        self.assertEqual(line, "verdict=corrupt corrupt=1 phase1=NONE")

    def test_short_full_file_is_corrupt(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            self.write_record(directory, 1, "full", nbytes=RECORD_SIZE - 1)
            code, line = self.score(directory)
        self.assertEqual(code, 1)
        self.assertEqual(line, "verdict=corrupt corrupt=1 phase1=NONE")

    def test_tmp_only_is_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "event_000001_pre.tmp").write_bytes(b"partial")
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=absent corrupt=0 phase1=NONE")

    def test_full_tmp_without_edr_is_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "event_000001_full.tmp").write_bytes(b"partial-full")
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=absent corrupt=0 phase1=NONE")

    def test_pre_with_full_tmp_is_pre_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            (directory / "event_000001_full.tmp").write_bytes(b"partial-full")
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=pre-only corrupt=0 phase1=NONE")

    def test_commit_log_on_time(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            (directory / "commit.log").write_text(
                "seq=1 phase=pre commit_us=1000 deadline_ms=100 result=ON_TIME\n",
                encoding="utf-8",
            )
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=pre-only corrupt=0 phase1=ON_TIME")

    def test_commit_log_late_stays_pre_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            (directory / "commit.log").write_text(
                "seq=1 phase=pre commit_us=250000 deadline_ms=100 result=LATE\n",
                encoding="utf-8",
            )
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=pre-only corrupt=0 phase1=LATE")

    def test_late_full_record_stays_full(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            self.write_record(directory, 1, "full")
            (directory / "commit.log").write_text(
                "seq=1 phase=pre commit_us=250000 deadline_ms=100 result=LATE\n"
                "seq=1 phase=full commit_us=3000 deadline_ms=100 result=OK\n",
                encoding="utf-8",
            )
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=full corrupt=0 phase1=LATE")

    def test_phase1_uses_highest_sequence(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            self.write_record(directory, 1, "full")
            self.write_record(directory, 2, "pre")
            (directory / "commit.log").write_text(
                "seq=1 phase=pre commit_us=1000 deadline_ms=100 result=ON_TIME\n"
                "seq=1 phase=full commit_us=2000 deadline_ms=100 result=OK\n"
                "seq=2 phase=pre commit_us=180000 deadline_ms=100 result=LATE\n",
                encoding="utf-8",
            )
            code, line = self.score(directory)
        self.assertEqual(code, 0)
        self.assertEqual(line, "verdict=pre-only corrupt=0 phase1=LATE")

    def test_sequence_gap_is_corrupt(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_record(directory, 1, "pre")
            self.write_record(directory, 1, "full")
            self.write_record(directory, 3, "pre")
            code, line = self.score(directory)
        self.assertEqual(code, 1)
        self.assertEqual(line, "verdict=corrupt corrupt=1 phase1=NONE")

    def test_campaign_counts_and_fails_closed_on_corrupt(self):
        clean = [
            "verdict=absent corrupt=0 phase1=NONE",
            "verdict=pre-only corrupt=0 phase1=ON_TIME",
            "verdict=pre-only corrupt=0 phase1=LATE",
            "verdict=full corrupt=0 phase1=ON_TIME",
            "verdict=full corrupt=0 phase1=NONE",
        ]
        clean_card = (
            "runs=5 corrupt=0 absent=1 pre_only=2 full=2 "
            "phase1_on_time=2 phase1_late=1 phase1_none=2"
        )
        dirty_card = (
            "runs=6 corrupt=1 absent=1 pre_only=2 full=2 "
            "phase1_on_time=2 phase1_late=1 phase1_none=2"
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "verdicts.txt"
            path.write_text("\n".join(clean) + "\n", encoding="utf-8")
            good = subprocess.run(
                [sys.executable, str(CAMPAIGN), str(path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(good.stderr, "", good.stderr)
            self.assertEqual(good.returncode, 0)
            self.assertEqual(good.stdout.splitlines(), [clean_card])

            path.write_text(
                "\n".join(clean + ["verdict=corrupt corrupt=1 phase1=FAILED"]) + "\n",
                encoding="utf-8",
            )
            bad = subprocess.run(
                [sys.executable, str(CAMPAIGN), str(path)],
                capture_output=True,
                text=True,
                check=False,
            )
        self.assertEqual(bad.stderr, "", bad.stderr)
        self.assertEqual(bad.returncode, 1)
        self.assertEqual(bad.stdout.splitlines(), [dirty_card])


class VerifyTests(unittest.TestCase):
    """A right-sized file is not a record until edr-verify accepts it."""

    @classmethod
    def setUpClass(cls):
        binary = ROOT / "build" / "host" / "edr-verify"
        mk = ROOT / "build" / "host" / "mkrecords"
        subprocess.run(["make", "HOST=1", str(binary), str(mk)], cwd=ROOT, check=True)
        cls.binary = binary
        cls.mk = mk

    def score(self, directory):
        proc = subprocess.run(
            [sys.executable, str(SCORE), str(directory)],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode in (0, 1), True, proc.stderr)
        self.assertEqual(proc.stderr, "", proc.stderr)
        return proc.returncode, proc.stdout.strip()

    def test_zeros_of_the_right_size_are_corrupt(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "event_000001_pre.edr").write_bytes(b"\x00" * RECORD_SIZE)
            code, line = self.score(directory)
        self.assertEqual(code, 1)
        self.assertEqual(line, "verdict=corrupt corrupt=1 phase1=NONE")

    def test_real_frontal_is_full_and_a_deleted_full_file_is_pre_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            made = subprocess.run(
                [str(self.mk), str(directory), "frontal"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(made.returncode, 0, made.stderr)
            code, line = self.score(directory)
            self.assertEqual(code, 0, line)
            self.assertTrue(line.startswith("verdict=full "), line)
            for full in directory.glob("event_*_full.edr"):
                full.unlink()
            code, line = self.score(directory)
            self.assertEqual(code, 0, line)
            self.assertTrue(line.startswith("verdict=pre-only "), line)
            pre = next(directory.glob("event_*_pre.edr"))
            data = bytearray(pre.read_bytes())
            data[200] ^= 0x01
            pre.chmod(0o644)
            pre.write_bytes(data)
            code, line = self.score(directory)
        self.assertEqual(code, 1)
        self.assertTrue(line.startswith("verdict=corrupt "), line)


if __name__ == "__main__":
    unittest.main()
