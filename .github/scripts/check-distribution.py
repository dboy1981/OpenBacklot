"""Check Git's tracked files and stage only verified OpenBacklot release assets."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def check_paths(paths):
    for name in paths:
        path = PurePosixPath(name.replace("\\", "/"))
        parts = {part.casefold() for part in path.parts}
        if path.is_absolute() or parts & {"..", "doc", "docs", "交付", ".openbacklot", ".dsh", "mivo-local"}:
            raise SystemExit(f"Private or unsafe path in distribution: {name!r}")
        if path.name == ".env" or path.suffix.lower() in {".token", ".pem", ".key", ".p12", ".pfx"}:
            raise SystemExit(f"Credential file in distribution: {name!r}")


def check_source(version):
    files = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
    check_paths(files)
    if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ["GITHUB_REF_NAME"] != f"v{version}":
        raise SystemExit(f"The tag must match package.json (v{version})")


def check_packages(version):
    cindy = Path(f"plugins/cindy/openbacklot-{version}.cindy")
    deepseek = Path(f"dist/dsh-plugin-openbacklot-{version}.zip")
    root = "dsh-plugin-openbacklot/"
    with ZipFile(cindy) as plugin, ZipFile(deepseek) as bundle:
        for archive in (plugin, bundle):
            check_paths(archive.namelist())
            if any(PurePosixPath(name).name.casefold() == "skill.md" for name in archive.namelist()):
                raise SystemExit(f"Unexpected bundled skill in {archive.filename}")
            if archive.testzip() is not None:
                raise SystemExit(f"Corrupt archive: {archive.filename}")
        ghost = json.loads(plugin.read("ghost.json"))
        if "skill" in ghost:
            raise SystemExit("Cindy manifest still declares bundled skills")
        manifest = json.loads(bundle.read(root + "package.json"))
        if ghost["version"] != version or manifest["version"] != version:
            raise SystemExit("The packaged versions must match package.json")
        if ghost["id"] != "openbacklot" or ghost["githubRelease"] != os.environ["GITHUB_REPOSITORY"]:
            raise SystemExit("Unexpected Cindy plugin ID or update repository")
        if manifest["name"] != root.rstrip("/"):
            raise SystemExit("Unexpected DeepSeek package name")
        plugin.getinfo(ghost["entry"])
        for entry in (manifest["main"], manifest["dsh"]["bundle"]["patch"], "plugins/deepseek/bridge.js"):
            bundle.getinfo(root + entry.removeprefix("./"))

    output = Path(os.environ["RUNNER_TEMP"]) / "plugins"
    output.mkdir()
    for archive in (cindy, deepseek):
        shutil.copyfile(archive, output / archive.name)


version = json.loads(Path("package.json").read_text())["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", version):
    raise SystemExit("Expected a numeric release version with an optional prerelease suffix")
{"source": check_source, "packages": check_packages}[sys.argv[1]](version)
