#!/usr/bin/env python3
"""Observe one native connection capacity tier on the same Darwin host as Node."""

import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

SAMPLE_SECONDS = 0.025
TEST = "task::connections::tests::capacity::run"


class ProcessUsage(ctypes.Structure):
    # Darwin SDK sys/resource.h, rusage_info_v0.
    _fields_ = [
        ("uuid", ctypes.c_uint8 * 16),
        ("user_ticks", ctypes.c_uint64),
        ("system_ticks", ctypes.c_uint64),
        ("package_idle_wakeups", ctypes.c_uint64),
        ("interrupt_wakeups", ctypes.c_uint64),
        ("page_ins", ctypes.c_uint64),
        ("wired_bytes", ctypes.c_uint64),
        ("resident_bytes", ctypes.c_uint64),
        ("physical_footprint", ctypes.c_uint64),
        ("start_time", ctypes.c_uint64),
        ("exit_time", ctypes.c_uint64),
    ]


def monitor(program, scratch, output, env):
    darwin = ctypes.CDLL(None, use_errno=True)
    timebase = (ctypes.c_uint32 * 2)()
    if darwin.mach_timebase_info(ctypes.byref(timebase)) != 0 or timebase[1] == 0:
        raise SystemExit("Cannot read the Darwin CPU timebase.")
    microseconds_per_tick = timebase[0] / timebase[1] / 1000
    usage = darwin.proc_pid_rusage
    usage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.POINTER(ProcessUsage)]
    usage.restype = ctypes.c_int

    def sample(pid):
        snapshot = ProcessUsage()
        return snapshot if usage(pid, 0, ctypes.byref(snapshot)) == 0 else None

    maximum = 0
    sampled = 0
    load_start = None
    load_end = None
    with output.open("x") as stream:
        process = subprocess.Popen(
            [program, "--exact", TEST, "--ignored", "--nocapture", "--test-threads=1"],
            cwd=scratch,
            env=env,
            stdout=stream,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            while True:
                completed, status, final = os.wait4(process.pid, os.WNOHANG)
                if completed:
                    process.returncode = os.waitstatus_to_exitcode(status)
                    break

                current = sample(process.pid)
                if current is not None:
                    if load_start is None and (scratch / "load-start").exists():
                        load_start = current
                        (scratch / "load-start.ack").touch()
                    if load_start is not None and load_end is None:
                        maximum = max(maximum, current.resident_bytes)
                        sampled += 1
                        if (scratch / "load-end").exists():
                            load_end = current
                            (scratch / "load-end.ack").touch()
                time.sleep(SAMPLE_SECONDS)
        finally:
            if process.returncode is None:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                process.wait(timeout=10)

    text = output.read_text()
    matches = re.findall(r"CAPACITY (\{[^\n]+\})", text)
    if not matches:
        raise SystemExit(f"Capacity fixture exited without a report. See {output}.")
    report = json.loads(matches[-1])
    report["peakTotalKiB"] = final.ru_maxrss / 1024
    report["wholeProcessUsageMicroseconds"] = {
        "user": round(final.ru_utime * 1_000_000),
        "system": round(final.ru_stime * 1_000_000),
    }
    if load_start is not None and load_end is not None:
        report["peakLoadKiB"] = maximum / 1024
        report["peakLoadMethod"] = "sampled Darwin process RSS during load"
        report["rssSamples"] = sampled
        report["rssSampleIntervalMs"] = SAMPLE_SECONDS * 1000
        report["usage"] = {
            "user": round((load_end.user_ticks - load_start.user_ticks) * microseconds_per_tick),
            "system": round((load_end.system_ticks - load_start.system_ticks) * microseconds_per_tick),
        }
    elif report["case"] == "connections":
        raise SystemExit("Capacity fixture did not report both load boundaries.")
    else:
        report["peakKiB"] = report["peakTotalKiB"]
    report["exitCode"] = process.returncode
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("test_binary", type=Path, help="Compiled veritas_storage lib test executable")
    parser.add_argument("case", choices=("1", "10", "100", "recovery"))
    parser.add_argument("report", type=Path, help="New output JSON file")
    parser.add_argument("--preflight", action="store_true", help="Run 12 rows as an untimed harness check")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Use the same Darwin host for the native and reference measurements.")
    root = Path(__file__).resolve().parents[2]
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    clean = not subprocess.check_output(["git", "status", "--porcelain"], cwd=root)
    binary = args.test_binary.resolve()
    if not binary.is_file() or not os.access(binary, os.X_OK):
        parser.error("Choose the compiled storage test executable.")
    output = args.report.resolve()
    stdout = output.with_suffix(".stdout.log")
    latency = output.with_suffix(".latency.json")
    if any(path.exists() for path in (output, stdout, latency)):
        parser.error("Choose a new output path.")
    with tempfile.TemporaryDirectory(prefix="veritas-capacity-native-") as temporary:
        scratch = Path(temporary)
        fixture_env = dict(
            os.environ,
            TMPDIR=str(scratch),
            VERITAS_CAPACITY_CASE=args.case,
            VERITAS_CAPACITY_MARKERS=str(scratch),
        )
        if args.preflight:
            fixture_env["VERITAS_CAPACITY_PREFLIGHT"] = "1"
        else:
            fixture_env.pop("VERITAS_CAPACITY_PREFLIGHT", None)
        report = monitor(binary, scratch, stdout, fixture_env)
        if (scratch / "latency.json").is_file():
            shutil.copyfile(scratch / "latency.json", latency)
            report["latencyColumns"] = ["receipt", "queue", "delivery"]
            report["latencyFile"] = latency.name
    with binary.open("rb") as stream:
        report["testBinarySha256"] = hashlib.file_digest(stream, "sha256").hexdigest()
    report.update(revision=revision, clean=clean, platform=sys.platform)
    report["os"] = platform.release()
    report["arch"] = "x64" if platform.machine() == "x86_64" else platform.machine()
    report["cpu"] = subprocess.check_output(
        ["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True
    ).strip()
    with output.open("x") as stream:
        stream.write(json.dumps(report, indent=2) + "\n")
    print(f"{report['case']} output saved to {output}")
    return report["exitCode"] != 0


if __name__ == "__main__":
    raise SystemExit(main())
