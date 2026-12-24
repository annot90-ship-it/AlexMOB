#!/usr/bin/env python3
"""Review short Russian replies excluded by the long-answer audit.

This produces a separate review file only. It never creates an AlexMOB import bundle.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit_knowledge_dataset import EMAIL_RE, PHONE_RE, URL_RE, extract_pair, normalize, records, is_russian

CYRILLIC_RE = re.compile(r"[А-Яа-яЁё]")
LATIN_RE = re.compile(r"[A-Za-z]")


def short_reply_is_russian(text: str) -> bool:
    cyrillic = len(CYRILLIC_RE.findall(text))
    latin = len(LATIN_RE.findall(text))
    letters = cyrillic + latin
    return cyrillic >= 1 and letters > 0 and cyrillic / letters >= 0.65


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--output-dir", type=Path, default=Path("short-audit-output"))
    args = parser.parse_args()
    if not args.source.is_file():
        parser.error(f"file not found: {args.source}")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    candidate_path = args.output_dir / "short_reply_candidates.jsonl"
    report_path = args.output_dir / "short_reply_report.json"
    counts: Counter[str] = Counter()
    exact_seen: set[str] = set()
    normalized_seen: set[str] = set()
    categories: Counter[str] = Counter()

    with candidate_path.open("w", encoding="utf-8") as output:
        for row in records(args.source):
            question, answer = extract_pair(row)
            if not question or not answer:
                continue
            if len(question) < 3:
                counts["short_question"] += 1
                continue
            if len(question) > 1200 or len(answer) > 5000:
                continue
            if len(answer) >= 20:
                continue
            counts["short_answer_rows"] += 1
            if not is_russian(question):
                counts["question_not_clearly_russian"] += 1
                continue
            if not short_reply_is_russian(answer):
                counts["answer_not_clearly_russian"] += 1
                continue
            combined = question + " " + answer
            if EMAIL_RE.search(combined) or PHONE_RE.search(combined):
                counts["possible_personal_data"] += 1
                continue
            if URL_RE.search(combined):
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

            category = str(row.get("category") or row.get("name") or "unclassified")[:100] if isinstance(row, dict) else "unclassified"
            categories[category] += 1
            counts["review_candidates"] += 1
            output.write(json.dumps({
                "query": question,
                "answer": answer,
                "source": args.source.name,
                "review_status": "needs_human_review",
                "source_category": category,
            }, ensure_ascii=False) + "\n")

    report = {
        "source_file": str(args.source),
        "counts": dict(counts),
        "candidate_file": str(candidate_path),
        "candidate_bytes": candidate_path.stat().st_size,
        "source_categories": dict(categories.most_common(100)),
        "limitations": [
            "Short replies are language-checked with a relaxed Cyrillic threshold; semantic appropriateness is not established.",
            "Candidates are not an AlexMOB import bundle and require human review.",
            "Very short context-dependent replies may be unsuitable as standalone answers.",
            "The source license and upstream provenance must be verified separately.",
        ],
    }
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
