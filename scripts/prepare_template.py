"""One-time conversion: preserve layout, expose only prose fields to Jinja."""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    source = (ROOT / "templates/resume.original.tex").read_text(encoding="utf-8")
    fields: list[dict[str, str | int]] = []
    summary = re.search(
        r"(\\begin\{sectionbox\}\{Professional Summary\}\s*)(.*?)(\s*\\end\{sectionbox\})",
        source,
        re.DOTALL,
    )
    assert summary

    def add_field(key: str, value: str, label: str) -> str:
        clean = " ".join(value.split())
        fields.append({"id": key, "label": label, "source": clean, "maxChars": len(clean) + 30})
        return "\\VAR{" + key + " | tex}"

    template = (
        source[: summary.start(2)]
        + add_field("summary", summary.group(2), "Professional summary")
        + source[summary.end(2) :]
    )
    # Only work experience is editable. Education, dates, titles and contact remain literal TeX.
    work_start = template.index(r"\begin{sectionbox}{Work Experience}")
    work_end = template.index(r"\begin{sectionbox}{Education}")
    work = template[work_start:work_end]
    index = 0

    def bullet(match: re.Match[str]) -> str:
        nonlocal index
        index += 1
        return (
            "\\item "
            + add_field(f"bullet_{index:02}", match.group(1), f"Experience bullet {index}")
            + "\n"
        )

    work = re.sub(r"\\item\s+(.*?)(?=\\item|\\end\{itemize\})", bullet, work, flags=re.DOTALL)
    template = template[:work_start] + work + template[work_end:]
    (ROOT / "templates/resume.tex.jinja").write_text(template, encoding="utf-8")
    (ROOT / "templates/fields.json").write_text(
        json.dumps(fields, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
