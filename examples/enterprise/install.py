"""Install the optional execution-tasks example in this checkout without replacing files."""

import argparse
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
TARGET = SOURCE.parents[1] / "enterprise"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("part", choices=("all", "web", "api"), nargs="?", default="all")
    part = parser.parse_args().part
    folders = {"web": ("web",), "api": ("api", "tests/api"), "all": ("web", "api", "tests/api")}
    pending = []
    for folder in folders[part]:
        for source in sorted((SOURCE / folder).rglob("*")):
            if not source.is_file() or source.suffix not in {".py", ".tsx", ".ts"}:
                continue
            relative = source.relative_to(SOURCE)
            target = TARGET / relative
            if target.resolve() != target:
                parser.error(f"Refusing to write through a symlink: {target}")
            if target.exists():
                if target.is_file() and target.read_bytes() == source.read_bytes():
                    continue
                parser.error(f"Existing file differs: enterprise/{relative}. See enterprise/README.md")
            pending.append((target, source))
    for target, source in pending:
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as output:
            output.write(source.read_bytes())
        print(target.relative_to(TARGET.parent))
    if not pending:
        print("The execution-tasks example is already installed.")


if __name__ == "__main__":
    main()
