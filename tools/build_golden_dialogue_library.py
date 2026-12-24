#!/usr/bin/env python3
"""Build ranked AlexMOB libraries from Den4ikAI/russian_dialogues_2 JSONL.GZ.

The output is a review candidate, not an automatically approved factual corpus.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

CYR = re.compile(r"[А-Яа-яЁё]")
LAT = re.compile(r"[A-Za-z]")
WORD = re.compile(r"[А-Яа-яЁё]{2,}")
URL = re.compile(r"https?://|www\.", re.I)
EMAIL = re.compile(r"\b[^\s@]+@[^\s@]+\.[^\s@]+\b")
PHONE = re.compile(r"(?:\+?\d[\d ()-]{8,}\d)")
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
REPEAT = re.compile(r"(.)\1{5,}", re.I)
BAD = (
    "убей", "убить", "убива", "убийств", "суицид", "самоубий",
    "наркот", "кокаин", "героин", "марихуан", "порн", "проститут",
    "шлюх", "эротик", "оруж", "патрон", "гранат", "пистолет",
    "автомат", "стреля", "террор", "войн", "военн", "ато",
    "украин", "майдан", "путин", "президент", "санкци", "выбор",
    "политик", "посольств", "ддос", "шизофрен",
    "хуй", "хуе", "пизд", "еба", "бля", "сука", "мудак",
    "гандон", "нахуй", "долбо", "чмо",
)
META = ("продолжи диалог", "собеседник:", "ассистент:", "user:", "assistant:", "system:")


def norm(s: str) -> str:
    s = s.lower().replace("ё", "е")
    return re.sub(r"[^a-zа-я0-9]+", " ", s).strip()


def russian_ratio(s: str) -> float:
    c = len(CYR.findall(s))
    l = len(LAT.findall(s))
    return c / max(1, c + l)


def quality(q: str, a: str) -> int:
    text = q + " " + a
    words = WORD.findall(text)
    score = 0
    for part in (q, a):
        n = len(part)
        if 12 <= n <= 300:
            score += 3
        elif 5 <= n <= 500:
            score += 1
        else:
            return -100
        if russian_ratio(part) < 0.72:
            return -100
        if URL.search(part) or EMAIL.search(part) or PHONE.search(part) or CONTROL.search(part):
            return -100
        if REPEAT.search(part) or any(x in part.lower() for x in META):
            return -100
    low = text.lower()
    if any(x in low for x in BAD):
        return -100
    if len(words) < 5:
        return -100
    unique = len(set(w.lower() for w in words))
    score += min(5, unique // 5)
    if q[-1:] in "?!.":
        score += 1
    if a[-1:] in "?!.":
        score += 1
    if q == a:
        return -100
    return score


def rows(path: Path):
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8", errors="replace") as f:
        for line_no, line in enumerate(f, 1):
            try:
                item = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(item, dict):
                yield line_no, item


def make_entry(q: str, a: str, n: int) -> dict:
    key = hashlib.sha256((norm(q) + "\0" + norm(a)).encode()).hexdigest()[:20]
    return {
        "id": f"den4ikai2-{key}",
        "category": "Разговоры",
        "triggers": [q],
        "query": q,
        "answer": a,
        "source": "imported",
        "updatedAt": 1798156800000,
    }


def bundle(entries: list[dict]) -> dict:
    payload = json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
    return {
        "format": "alexmob-knowledge-library",
        "formatVersion": 1,
        "appVersion": "0.11.0",
        "scope": "public",
        "exportedAt": 1798156800000,
        "entryCount": len(entries),
        "sha256": hashlib.sha256(payload.encode("utf-8")).hexdigest(),
        "entries": entries,
    }


def write_bundle(path: Path, entries: list[dict]) -> None:
    path.write_text(json.dumps(bundle(entries), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("source", type=Path)
    p.add_argument("--output-dir", type=Path, default=Path("alexmob-dialogue-output"))
    p.add_argument("--target", type=int, default=500_000)
    p.add_argument("--additional-limit", type=int, default=500_000)
    args = p.parse_args()
    if not args.source.is_file():
        p.error(f"source not found: {args.source}")
    out = args.output_dir
    out.mkdir(parents=True, exist_ok=True)
    seen = set()
    ranked = []
    stats = Counter()
    for line_no, row in rows(args.source):
        sample = row.get("sample")
        if not isinstance(sample, list) or len(sample) < 2:
            stats["invalid_dialogue"] += 1
            continue
        stats["dialogues_read"] += 1
        # Keep adjacent speaker turns as query/answer; never flatten an entire
        # conversation into one artificial question-answer pair.
        for i in range(len(sample) - 1):
            q, a = sample[i], sample[i + 1]
            if not isinstance(q, str) or not isinstance(a, str):
                stats["invalid_turn_pair"] += 1
                continue
            q, a = re.sub(r"\s+", " ", q).strip(), re.sub(r"\s+", " ", a).strip()
            score = quality(q, a)
            if score < 0:
                stats["rejected_quality"] += 1
                continue
            key = norm(q) + "\0" + norm(a)
            if key in seen:
                stats["duplicates"] += 1
                continue
            seen.add(key)
            ranked.append((score, line_no, i, q, a))
            stats["unique_candidates"] += 1

    ranked.sort(key=lambda x: (-x[0], x[1], x[2]))
    selected_rows = ranked[:args.target]
    remaining_rows = ranked[args.target:args.target + args.additional_limit]
    selected = [make_entry(x[3], x[4], i) for i, x in enumerate(selected_rows)]
    remaining = [make_entry(x[3], x[4], i + args.target) for i, x in enumerate(remaining_rows)]
    write_bundle(out / "alexmob-golden-500000.alexlib.json", selected)
    write_bundle(out / "alexmob-additional-dialogues.alexlib.json", remaining)
    sample = [
        {"score": x[0], "query": x[3], "answer": x[4]}
        for x in selected_rows[:100]
    ]
    (out / "quality_sample_top100.json").write_text(json.dumps(sample, ensure_ascii=False, indent=2), encoding="utf-8")
    report = {
        "source": "Den4ikAI/russian_dialogues_2",
        "dialogues_target": args.target,
        "selected_count": len(selected),
        "additional_count": len(remaining),
        "additional_pool_remaining_after_export": max(0, len(ranked) - args.target - len(remaining)),
        "stats": dict(stats),
        "selection_method": "heuristic ranking, adjacent turns, Russian ratio, length, PII/URL/control/repetition/meta filters, normalized exact-pair deduplication",
        "limitations": [
            "This is a heuristic shortlist, not human-verified semantic correctness.",
            "A relevance label is not available in this dataset.",
            "Adjacent turns are treated as query/answer; multi-party speaker identity is not available.",
            "Check privacy, provenance and license conditions before distribution.",
            "Do not import into the app until APK size, startup, RAM, IndexedDB write batches and lookup performance are tested.",
        ],
    }
    (out / "selection_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if len(selected) != args.target:
        print(f"ERROR: only {len(selected)} qualifying unique pairs; target {args.target} not reached.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
