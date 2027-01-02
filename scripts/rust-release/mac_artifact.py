"""Offline package structure checks. Only installed sign-off verifies Apple identities."""
import plistlib
import struct
import zipfile
import zlib

from inventory import require


def check_package(file, channel, revision):
    if channel == "mac-store":
        with file.open("rb") as stream:
            header = stream.read(28)
            require(len(header) == 28, "Truncated Store package")
            magic, size, version, compressed, length, _ = struct.unpack(">4sHHQQI", header)
            require((magic, size, version) == (b"xar!", 28, 1)
                    and 0 < compressed <= 8 << 20 and 0 < length <= 16 << 20
                    and file.stat().st_size > size + compressed, "Invalid Store archive")
            decoder = zlib.decompressobj()
            try:
                toc = decoder.decompress(stream.read(compressed), length + 1)
            except zlib.error as error:
                raise ValueError("Unreadable Store package index") from error
            require(decoder.eof and not decoder.unused_data and len(toc) == length
                    and all(token in toc for token in
                            (b"<signature", b"io.digitalmeld.veritas.mac.pkg", b"<name>Distribution</name>")),
                    "Missing Store installer or signature index")
        return None
    prefix = "VERITAS.app/Contents/"
    try:
        with zipfile.ZipFile(file) as archive:
            paths = archive.namelist()
            require(len(paths) == len(set(paths)), "Duplicate direct archive entry")
            for name in ("MacOS/VeritasMac", "_CodeSignature/CodeResources", "Info.plist"):
                require(archive.getinfo(prefix + name).file_size > 0, "Missing direct application files")
            require(archive.getinfo(prefix + "Info.plist").file_size <= 1 << 20, "Oversized app metadata")
            info = plistlib.loads(archive.read(prefix + "Info.plist"))
    except (zipfile.BadZipFile, plistlib.InvalidFileException, KeyError, RuntimeError) as error:
        raise ValueError("Invalid direct Mac package") from error
    require(isinstance(info, dict) and info.get("CFBundleIdentifier") == "io.digitalmeld.veritas.mac"
            and info.get("VeritasChannel") == "direct" and info.get("CFBundleShortVersionString") == "7.0.0"
            and info.get("VeritasSourceRevision") == revision, "Wrong direct app identity or revision")
    return info.get("CFBundleVersion")
