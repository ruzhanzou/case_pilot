"""Build the standalone Codex download from the two public skills."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "apps/agent/skills"
OUTPUT = ROOT / "docs/downloads/casepilot-codex-skills.zip"
SHARED = ("references/case-format.md", "references/quality-gates.md", "references/voice-ai.md")


def main():
    files = {"LICENSE": ROOT / "LICENSE", "使用说明.md": ROOT / "docs/codex-skills.md"}
    for folder, name in (
        ("test-case-generation", "casepilot-test-case-generation"),
        ("casepilot-case-workflow", "casepilot-case-workflow"),
    ):
        for path in ("SKILL.md", "agents/openai.yaml", *SHARED):
            files[f"{name}/{path}"] = SKILLS / folder / path
    contract = "references/output-contract.md"
    files[f"casepilot-test-case-generation/{contract}"] = SKILLS / "test-case-generation" / contract
    for path in SHARED:
        if (SKILLS / "test-case-generation" / path).read_bytes() != (
            SKILLS / "casepilot-case-workflow" / path
        ).read_bytes():
            raise ValueError(f"Shared skill references differ: {path}")

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(OUTPUT, "w") as archive:
        for name, source in files.items():
            # Fixed metadata avoids recording the packager's local timestamps.
            archive.writestr(ZipInfo(name), source.read_bytes(), compress_type=ZIP_DEFLATED)
    print(OUTPUT)


if __name__ == "__main__":
    main()
