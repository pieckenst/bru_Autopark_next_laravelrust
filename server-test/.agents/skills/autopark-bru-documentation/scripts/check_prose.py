"""Report punctuation for human review in UTF-8 prose. Never rewrite input."""
import argparse
from pathlib import Path
import re


def mask(match):
    value = match[0]
    end = len(value.rstrip(";；:："))
    return " " * end + value[end:]


def findings(text):
    fence = None
    for number, line in enumerate(text.splitlines(), 1):
        if fence:
            if re.fullmatch(r" {0,3}" + fence[0] + "{%d,}" % len(fence) + r"\s*", line):
                fence = None
            continue
        opening = re.match(r" {0,3}(\x60{3,}|~{3,})", line)
        if opening:
            fence = opening[1]
            continue
        visible = re.sub(r"(\x60+).*?\1|https?://[^\s<>]+|\b\d{1,2}:\d{2}(?::\d{2})?\b",
                         mask, line)
        for match in re.finditer(r"[;；:：]", visible):
            yield number, match.start() + 1, match[0], line.strip()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path)
    args = parser.parse_args()
    count = 0
    for path in args.files:
        if path.suffix.lower() not in {".md", ".txt"}:
            parser.error(f"Ожидается Markdown или TXT вместо {path}")
        for row, col, mark, line in findings(path.read_text(encoding="utf-8-sig")):
            print(f"{path}:{row}:{col}  {mark}  {line}")
            count += 1
    print(f"Мест для проверки — {count}")
