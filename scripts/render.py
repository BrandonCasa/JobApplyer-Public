"""Render trusted Jinja/TeX only. Model values are always escaped as plain text."""

import argparse
import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, cast

import pymupdf  # type: ignore[reportMissingTypeStubs]
from jinja2 import StrictUndefined
from jinja2.sandbox import SandboxedEnvironment

ROOT = Path(__file__).resolve().parents[1]
ESCAPES = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}


def tex(value: str) -> str:
    return "".join(ESCAPES.get(char, char) for char in value)


def font_paths(source: str, fonts: Path) -> str:
    if not (fonts / "Roboto-Regular.ttf").exists():
        return source
    options = "[Path={./}, UprightFont=Roboto-Regular.ttf, BoldFont=Roboto-Bold.ttf, ItalicFont=Roboto-Italic.ttf, BoldItalicFont=Roboto-BoldItalic.ttf, Ligatures=NoCommon]"
    return source.replace("{Roboto}[Ligatures=NoCommon]", "{Roboto}" + options)


def render(
    output: Path, values_path: Path | None, cover_only: bool, tectonic: str
) -> dict[str, Any]:
    output.mkdir(parents=True, exist_ok=True)
    definitions = cast(
        list[dict[str, Any]], json.loads((ROOT / "templates/fields.json").read_text())
    )
    values = {str(field["id"]): str(field["source"]) for field in definitions}
    if values_path:
        raw: Any = json.loads(values_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError("Resume values must be an object")
        supplied = cast(dict[str, Any], raw)
        if set(supplied) != set(values):
            raise ValueError("Resume fields must match the template exactly")
        for field in definitions:
            value: Any = supplied[field["id"]]
            if (
                not isinstance(value, str)
                or not value.strip()
                or len(value) > int(field["maxChars"])
            ):
                raise ValueError(f"Invalid or oversized field: {field['id']}")
        values = cast(dict[str, str], supplied)
    env = SandboxedEnvironment(
        variable_start_string=r"\VAR{",
        variable_end_string="}",
        block_start_string=r"\BLOCK{",
        block_end_string="}",
        comment_start_string=r"\#{",
        comment_end_string="}",
        undefined=StrictUndefined,
        autoescape=False,
    )
    env.filters["tex"] = tex
    tools = ROOT / ("tools" if (ROOT / "tools").exists() else ".tools")
    names = ["cover_letter"] if cover_only else ["resume", "cover_letter"]
    for font in (tools / "fonts").glob("*.ttf"):
        shutil.copy2(font, output / font.name)
    result: dict[str, Any] = {}
    for name in names:
        if name == "resume":
            source = env.from_string((ROOT / "templates/resume.tex.jinja").read_text()).render(
                values
            )
        else:
            source = (ROOT / "templates/cover_letter.tex").read_text(encoding="utf-8")
        target = output / f"{name}.tex"
        target.write_text(font_paths(source, tools / "fonts"), encoding="utf-8")
        executable = (
            tectonic or os.environ.get("JOBAPPLYER_TECTONIC") or str(tools / "tectonic.exe")
        )
        if not Path(executable).exists():
            executable = shutil.which("tectonic") or executable
        proc = subprocess.run(
            [executable, "--untrusted", "--keep-logs", target.name],
            cwd=output,
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr[-6000:] or proc.stdout[-6000:])
        pdf = output / f"{name}.pdf"
        with pymupdf.open(pdf) as document:
            text = "\n".join(str(page.get_text()) for page in document)  # type: ignore[reportUnknownMemberType]
            pages = len(document)
            if len(text.strip()) < 500:
                raise ValueError("PDF selectable text verification failed")
            if pages > (2 if name == "resume" else 1):
                raise ValueError(f"{name} exceeds page budget ({pages})")
            for i in range(pages):
                page: Any = cast(Any, document).load_page(i)
                page.get_pixmap(matrix=pymupdf.Matrix(1.3, 1.3)).save(
                    str(output / f"{name}-{i + 1}.png")
                )  # type: ignore[reportUnknownMemberType]
        (output / f"{name}.txt").write_text(text, encoding="utf-8")
        result[name] = {
            "pdf": str(pdf),
            "tex": str(target),
            "pages": pages,
            "textLength": len(text),
        }
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--values", type=Path)
    parser.add_argument("--defaults", action="store_true")
    parser.add_argument("--cover-only", action="store_true")
    parser.add_argument("--tectonic", default="")
    args = parser.parse_args()
    print(json.dumps(render(args.output.resolve(), args.values, args.cover_only, args.tectonic)))


if __name__ == "__main__":
    main()
