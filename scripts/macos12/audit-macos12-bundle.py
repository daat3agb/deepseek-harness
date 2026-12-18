#!/usr/bin/env python3
"""Audit every Mach-O binary and Info.plist inside a macOS .app bundle for macOS 12.7.6 Intel x86_64 compatibility."""
import argparse
import os
import plistlib
import struct
import sys
from pathlib import Path

MAX_VERSION = (12, 7, 6)
MACHO_MAGICS = {0xfeedfacf, 0xfeedface, 0xcffaedfe, 0xcefaedfe, 0xcafebabe, 0xbebafeca}
CPU_TYPE_X86_64 = 0x01000007


def parse_version_tuple(text: str) -> tuple[int, ...]:
    parts = []
    for part in text.strip().split("."):
        try:
            parts.append(int(part))
        except ValueError:
            break
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts[:3])


def parse_thin_macho(buf: bytes) -> tuple[int | None, tuple[int, int, int] | None]:
    if len(buf) < 32:
        return None, None
    magic = struct.unpack_from("<I", buf, 0)[0]
    if magic == 0xfeedfacf:
        cputype = struct.unpack_from("<I", buf, 4)[0]
        ncmds = struct.unpack_from("<I", buf, 16)[0]
        off = 32
    elif magic == 0xfeedface:
        cputype = struct.unpack_from("<I", buf, 4)[0]
        ncmds = struct.unpack_from("<I", buf, 16)[0]
        off = 28
    else:
        return None, None
    minos = None
    for _ in range(ncmds):
        if off + 8 > len(buf):
            break
        cmd, cmdsize = struct.unpack_from("<II", buf, off)
        if cmdsize == 0 or off + cmdsize > len(buf):
            break
        if cmd == 0x32:  # LC_BUILD_VERSION
            _plat, ver, _sdk = struct.unpack_from("<III", buf, off + 8)
            minos = ((ver >> 16) & 0xffff, (ver >> 8) & 0xff, ver & 0xff)
            break
        if cmd == 0x24:  # LC_VERSION_MIN_MACOSX
            ver, _sdk = struct.unpack_from("<II", buf, off + 8)
            minos = ((ver >> 16) & 0xffff, (ver >> 8) & 0xff, ver & 0xff)
            break
        off += cmdsize
    return cputype, minos


def inspect_macho(path: Path) -> list[tuple[int, tuple[int, int, int] | None]]:
    try:
        with path.open("rb") as fh:
            head = fh.read(4)
            if len(head) < 4:
                return []
            magic_le = struct.unpack("<I", head)[0]
            magic_be = struct.unpack(">I", head)[0]
            if magic_le not in MACHO_MAGICS and magic_be not in MACHO_MAGICS:
                return []
            fh.seek(0)
            data = fh.read()
    except OSError:
        return []

    if magic_le in (0xfeedfacf, 0xfeedface):
        cpu, ver = parse_thin_macho(data)
        return [(cpu, ver)] if cpu is not None else []
    if magic_be == 0xcafebabe:
        nfat = struct.unpack_from(">I", data, 4)[0]
        if nfat > 16:
            return []
        slices = []
        for i in range(nfat):
            base = 8 + i * 20
            if base + 20 > len(data):
                break
            _cputype, _subtype, offset, size, _align = struct.unpack_from(">IIIII", data, base)
            cpu, ver = parse_thin_macho(data[offset:offset + size])
            if cpu is not None:
                slices.append((cpu, ver))
        return slices
    return []


def fmt_ver(ver: tuple[int, int, int] | None) -> str:
    return "unknown" if ver is None else f"{ver[0]}.{ver[1]}.{ver[2]}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, help="Path to DeepSeek Harness.app or directory to audit")
    parser.add_argument("--max-macos", default="12.7.6", help="Maximum allowed macOS deployment target (default: 12.7.6)")
    args = parser.parse_args()

    max_ver = parse_version_tuple(args.max_macos)
    root = args.target.resolve()
    if not root.exists():
        print(f"ERROR: target does not exist: {root}", file=sys.stderr)
        return 2

    plist_failures = []
    macho_failures = []
    macho_checked = 0
    plist_checked = 0
    max_seen = (0, 0, 0)
    max_seen_file = ""

    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            p = Path(dirpath) / name
            if p.is_symlink():
                continue
            rel = p.relative_to(root).as_posix()
            if name == "Info.plist":
                try:
                    info = plistlib.loads(p.read_bytes())
                except Exception:
                    continue
                plist_checked += 1
                min_sys = info.get("LSMinimumSystemVersion")
                if isinstance(min_sys, str):
                    ver = parse_version_tuple(min_sys)
                    print(f"PLIST  {rel}: LSMinimumSystemVersion={min_sys}")
                    if ver > max_ver:
                        plist_failures.append((rel, min_sys))
                continue

            slices = inspect_macho(p)
            if not slices:
                continue
            if "/prebuilds/darwin-arm64/" in rel:
                sibling_x64 = root / rel.replace("/prebuilds/darwin-arm64/", "/prebuilds/darwin-x64/")
                if sibling_x64.is_file():
                    print(f"SKIP   {rel}: unused arm64 prebuild (darwin-x64 sibling present)")
                    continue
            macho_checked += 1
            x64_slices = [ver for cpu, ver in slices if cpu == CPU_TYPE_X86_64]
            if not x64_slices:
                macho_failures.append((rel, "missing x86_64 slice"))
                continue
            for ver in x64_slices:
                if ver is not None and ver > max_seen:
                    max_seen = ver
                    max_seen_file = rel
                if ver is not None and ver > max_ver:
                    macho_failures.append((rel, f"minos={fmt_ver(ver)} > {args.max_macos}"))

    print(f"\nAudit summary for {root.name}:")
    print(f"  Info.plist files checked : {plist_checked}")
    print(f"  Mach-O binaries checked  : {macho_checked}")
    print(f"  Highest x86_64 minos     : {fmt_ver(max_seen)} ({max_seen_file})")

    if plist_failures:
        print("\nFAILED Info.plist LSMinimumSystemVersion checks:", file=sys.stderr)
        for rel, ver in plist_failures:
            print(f"  - {rel}: LSMinimumSystemVersion={ver}", file=sys.stderr)

    if macho_failures:
        print("\nFAILED Mach-O compatibility checks:", file=sys.stderr)
        for rel, reason in macho_failures:
            print(f"  - {rel}: {reason}", file=sys.stderr)

    if plist_failures or macho_failures:
        return 1
    print(f"PASS: Every Info.plist and Mach-O binary is compatible with macOS {args.max_macos} (x86_64).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
