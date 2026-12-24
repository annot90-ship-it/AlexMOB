#!/usr/bin/env python3
"""Audit Russian conversational JSON/JSONL datasets without loading them fully into RAM.

Usage:
  python tools/audit_knowledge_dataset.py input.jsonl --output-dir audit-output
  python tools/audit_knowledge_dataset.py input.json --output-dir audit-output

The filtered file is a REVIEW CANDIDATE, not an AlexMOB import bundle.
Only clear Russian question/answer pairs are emitted.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any, Iterator

QUESTION_KEYS = ("input", "instruction", "question", "prompt", "user", "query")
ANSWER_KEYS = ("output", "response", "answer", "completion", "assistant", "target")
CYRILLIC_RE = re.compile(r"[А-Яа-яЁё]")
LATIN_RE = re.compile(r"[A-Za-z]")
EMAIL_RE = re.compile(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b")
PHONE_RE = re.compile(r"(?<!\w)(?:\+?\d[\d ()-]{8,}\d)(?!\w)")
URL_RE = re.compile(r"https?://|www\.", re.I)


def normalize(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold()
    value = re.sub(r"[^\wа-яё]+", " ", value, flags=re.I)
    return " ".join(value.split())


def get_text(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        parts = []
        for item in value:
            if isinstance(item, dict):
                content = item.get("content") or item.get("text")
                if isinstance(content, str):
                    parts.append(content.strip())
        return "\n".join(parts).strip()
    return ""


def extract_pair(row: Any) -> tuple[str, str]:
    if not isinstance(row, dict):
        return "", ""
    question = next((get_text(row.get(k)) for k in QUESTION_KEYS if get_text(row.get(k))), "")
    answer = next((get_text(row.get(k)) for k in ANSWER_KEYS if get_text(row.get(k))), "")
    if question and answer:
        return question, answer

    messages = row.get("messages") or row.get("conversations")
    if isinstance(messages, list):
        user = next((get_text(m.get("content") or m.get("value")) for m in messages
                     if isinstance(m, dict) and str(m.get("role") or m.get("from") or "").lower()
                     in {"user", "human"}), "")
        assistant = next((get_text(m.get("content") or m.get("value")) for m in messages
                          if isinstance(m, dict) and str(m.get("role") or m.get("from") or "").lower()
                          in {"assistant", "gpt", "bot"}), "")
        return user, assistant
    return "", ""


def records(path: Path) -> Iterator[Any]:
    # JSONL is streamed line-by-line. A regular JSON array is loaded as one document.
    with path.open("r", encoding="utf-8-sig") as handle:
        first = ""
        while not first:
            char = handle.read(1)
            if not char:
                return
            if not char.isspace():
                first = char
        handle.seek(0)
        if first == "[":
            data = json.load(handle)
            if isinstance(data, list):
                yield from data
            elif isinstance(data, dict):
                for key in ("data", "train", "records", "examples"):
                    if isinstance(data.get(key), list):
                        yield from data[key]
                        return
                yield data
            return
        if first == "{":
            first_line = handle.readline()
            try:
                json.loads(first_line)
            except json.JSONDecodeError:
                # Pretty-printed JSON object: parse as one document.
                handle.seek(0)
                data = json.load(handle)
                if isinstance(data, dict):
                    for key in ("data", "train", "records", "examples"):
                        if isinstance(data.get(key), list):
                            yield from data[key]
                            return
                yield data
                return
            # A valid object on the first line indicates JSONL; keep it streaming.
            handle.seek(0)
            for line_no, line in enumerate(handle, 1):
                if line.strip():
                    try:
                        yield json.loads(line)
                    except json.JSONDecodeError:
                        yield {"__invalid_json_line__": line_no}
            return
        for line_no, line in enumerate(handle, 1):
            if line.strip():
                try:
                    yield json.loads(line)
                except json.JSONDecodeError:
                    yield {"__invalid_json_line__": line_no}


def is_russian(text: str) -> bool:
    cyrillic = len(CYRILLIC_RE.findall(text))
    latin = len(LATIN_RE.findall(text))
    letters = cyrillic + latin
    return cyrillic >= 8 and letters > 0 and cyrillic / letters >= 0.65


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--output-dir", type=Path, default=Path("audit-output"))
    args = parser.parse_args()
    if not args.source.is_file():
        parser.error(f"file not found: {args.source}")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    candidate_path = args.output_dir / "review_candidates.jsonl"
    report_path = args.output_dir / "audit_report.json"
    counts = Counter()
    exact_seen: set[str] = set()
    normalized_seen: set[str] = set()
    category_counts: Counter[str] = Counter()

    with candidate_path.open("w", encoding="utf-8") as output:
        for row in records(args.source):
            counts["source_rows"] += 1
            if isinstance(row, dict) and "__invalid_json_line__" in row:
                counts["invalid_json_lines"] += 1
                continue
            question, answer = extract_pair(row)
            if not question or not answer:
                counts["missing_question_or_answer"] += 1
                continue
            if len(question) < 3 or len(answer) < 20:
                counts["too_short"] += 1
                continue
            if len(question) > 1200 or len(answer) > 5000:
                counts["too_long"] += 1
                continue
            if not is_russian(question) or not is_russian(answer):
                counts["not_clearly_russian"] += 1
                continue
            if EMAIL_RE.search(question + " " + answer) or PHONE_RE.search(question + " " + answer):
                counts["possible_personal_data"] += 1
                continue
            if URL_RE.search(question + " " + answer):
                counts["contains_url"] += 1
                continue

            exact_key = hashlib.sha256((question + "\0" + answer).encode("utf-8")).hexdigest()
            if exact_key in exact_seen:
                counts["exact_duplicates"] += 1
                continue
            exact_seen.add(exact_key)

            normalized_key = normalize(question) + "\0" + normalize(answer)
            if normalized_key in normalized_seen:
                counts["normalized_duplicates"] += 1
                continue
            normalized_seen.add(normalized_key)

            counts["review_candidates"] += 1
            category = str(row.get("category") or row.get("name") or "unclassified")[:100] if isinstance(row, dict) else "unclassified"
            category_counts[category] += 1
            output.write(json.dumps({
                "query": question,
                "answer": answer,
                "source": args.source.name,
                "review_status": "needs_human_review",
                "source_category": category,
            }, ensure_ascii=False) + "\n")

    report = {
        "source_file": str(args.source),
        "source_bytes": args.source.stat().st_size,
        "counts": dict(counts),
        "candidate_file": str(candidate_path),
        "candidate_bytes": candidate_path.stat().st_size,
        "source_categories": dict(category_counts.most_common(100)),
        "limitations": [
            "This is a conservative structural/language filter, not a semantic quality or safety review.",
            "Candidates are not an AlexMOB import bundle and must be reviewed before inclusion.",
            "The source license and upstream provenance must be verified separately.",
            "Near-duplicates with different wording and factual correctness require additional review.",
        ],
    }
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
