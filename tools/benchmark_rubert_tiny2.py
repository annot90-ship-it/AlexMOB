#!/usr/bin/env python3
"""Benchmark Russian semantic retrieval with cointegrated/rubert-tiny2 ONNX.

Reads an AlexMOB .alexlib.json bundle as a streaming JSON array, embeds a
bounded sample of queries, builds a temporary HNSW index and reports latency
and nearest-neighbour examples. This is a benchmark artifact, not app runtime.
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import faiss
import hnswlib
import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer


def read_queries(path: Path, limit: int) -> list[str]:
    import ijson
    result: list[str] = []
    with path.open("rb") as stream:
        for item in ijson.items(stream, "entries.item"):
            query = item.get("query")
            if isinstance(query, str) and len(query.strip()) >= 4:
                result.append(query.strip())
                if len(result) >= limit:
                    break
    return result


def embed_batch(session, tokenizer, texts: list[str], batch_size: int) -> np.ndarray:
    output_name = session.get_outputs()[0].name
    chunks = []
    input_names = {item.name for item in session.get_inputs()}
    for start in range(0, len(texts), batch_size):
        batch = tokenizer(
            texts[start:start + batch_size],
            padding=True,
            truncation=True,
            max_length=64,
            return_tensors="np",
        )
        feed = {k: v.astype(np.int64) for k, v in batch.items() if k in input_names}
        hidden = session.run([output_name], feed)[0]
        vectors = hidden[:, 0, :].astype(np.float32)
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        vectors /= np.maximum(norms, 1e-12)
        chunks.append(vectors)
    return np.concatenate(chunks, axis=0)


def lexical_tokens(text: str) -> set[str]:
    import re
    return {
        token for token in re.findall(r"[а-яёa-z0-9]+", text.lower())
        if len(token) >= 2
    }


def lexical_overlap(query: str, candidate: str) -> float:
    query_tokens = lexical_tokens(query)
    if not query_tokens:
        return 0.0
    return len(query_tokens & lexical_tokens(candidate)) / len(query_tokens)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("bundle", type=Path)
    p.add_argument("--model-dir", type=Path, required=True)
    p.add_argument("--limit", type=int, default=20_000)
    p.add_argument("--batch-size", type=int, default=64)
    p.add_argument("--output-dir", type=Path, default=Path("semantic-benchmark"))
    args = p.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)

    onnx_path = args.model_dir / "model_quantized.onnx"
    tokenizer = AutoTokenizer.from_pretrained("cointegrated/rubert-tiny2")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(onnx_path), sess_options=options, providers=["CPUExecutionProvider"])

    texts = read_queries(args.bundle, args.limit)
    if len(texts) < 100:
        raise SystemExit(f"Not enough usable queries for benchmark: {len(texts)}")
    started = time.perf_counter()
    vectors = embed_batch(session, tokenizer, texts, args.batch_size)
    embedding_seconds = time.perf_counter() - started

    index = hnswlib.Index(space="cosine", dim=int(vectors.shape[1]))
    index.init_index(max_elements=len(texts), ef_construction=120, M=16)
    index.add_items(vectors, np.arange(len(texts)))
    index.set_ef(64)
    index_path = args.output_dir / "rubert_tiny2_sample_hnsw.bin"
    index.save_index(str(index_path))

    # Compact IVF-PQ candidate: 24 bytes per vector before index overhead.
    # For this 20k-scale benchmark use 256 coarse clusters; production sizing
    # must be recalculated for the final corpus and Android device.
    dimension = int(vectors.shape[1])
    nlist = min(256, max(32, len(texts) // 100))
    pq_subvectors = 24  # 312 dimensions / 24 = 13 dimensions per subvector
    quantizer = faiss.IndexFlatIP(dimension)
    compact_index = faiss.IndexIVFPQ(
        quantizer, dimension, nlist, pq_subvectors, 8, faiss.METRIC_INNER_PRODUCT
    )
    train_count = min(len(vectors), max(5000, nlist * 40))
    compact_index.train(vectors[:train_count])
    compact_index.add(vectors)
    compact_index.nprobe = min(16, nlist)
    compact_path = args.output_dir / "rubert_tiny2_sample_ivfpq.faiss"
    faiss.write_index(compact_index, str(compact_path))

    exact_index = faiss.IndexFlatIP(dimension)
    exact_index.add(vectors)
    recall_queries = vectors[:min(100, len(vectors))]
    exact_labels = exact_index.search(recall_queries, 5)[1]
    compact_labels = compact_index.search(recall_queries, 5)[1]
    recall_at_5 = float(np.mean([
        len(set(exact_row.tolist()) & set(compact_row.tolist())) / 5
        for exact_row, compact_row in zip(exact_labels, compact_labels)
    ]))
    compact_latencies = []
    for vector in recall_queries:
        t0 = time.perf_counter()
        compact_index.search(vector.reshape(1, -1), 5)
        compact_latencies.append((time.perf_counter() - t0) * 1000)
    compact_lat = np.asarray(compact_latencies)

    semantic_probes = [
        "Привет, как твои дела?",
        "Доброе утро, рад тебя слышать.",
        "Мне сегодня грустно и ничего не хочется.",
        "Я очень устал после работы.",
        "Помоги мне разобраться с этой проблемой.",
        "Объясни, пожалуйста, простыми словами.",
        "Я не понял, повтори ещё раз.",
        "Спасибо тебе за помощь.",
        "Извини, я случайно ошибся.",
        "Что можно приготовить на ужин?",
        "Как лучше спланировать свой день?",
        "Напомни мне об этом позже.",
        "Я хочу немного отдохнуть.",
        "Расскажи что-нибудь интересное.",
        "Мне скучно, давай поговорим.",
        "Как поддержать человека, которому тяжело?",
        "Я не согласен с твоим ответом.",
        "Пожелай мне удачи.",
        "Спокойной ночи, до завтра.",
        "Что делать, если телефон быстро разряжается?",
    ]
    probe_vectors = embed_batch(session, tokenizer, semantic_probes, args.batch_size)
    probe_labels, probe_distances = index.knn_query(probe_vectors, k=5)
    probe_results = [
        {
            "probe": probe,
            "matches": [
                {"query": texts[int(label)], "answer_source_index": int(label),
                 "similarity": round(1.0 - float(distance), 4)}
                for label, distance in zip(labels, distances)
            ],
        }
        for probe, labels, distances in zip(semantic_probes, probe_labels, probe_distances)
    ]
    (args.output_dir / "semantic_probe_results.json").write_text(
        json.dumps(probe_results, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    # Benchmark-only hybrid ranking: semantic cosine + lexical token overlap.
    # The rejection/fallback thresholds are experimental, not app behavior.
    exact_probe_scores = exact_index.search(probe_vectors, min(100, len(texts)))[0]
    exact_probe_labels = exact_index.search(probe_vectors, min(100, len(texts)))[1]
    hybrid_probe_results = []
    for probe, scores, labels in zip(semantic_probes, exact_probe_scores, exact_probe_labels):
        ranked = []
        for semantic_score, label in zip(scores, labels):
            candidate = texts[int(label)]
            lexical_score = lexical_overlap(probe, candidate)
            hybrid_score = 0.70 * float(semantic_score) + 0.30 * lexical_score
            ranked.append({
                "query": candidate,
                "answer_source_index": int(label),
                "semantic_similarity": round(float(semantic_score), 4),
                "lexical_overlap": round(lexical_score, 4),
                "hybrid_score": round(hybrid_score, 4),
            })
        ranked.sort(key=lambda item: item["hybrid_score"], reverse=True)
        top = ranked[:5]
        accepted = bool(top and top[0]["semantic_similarity"] >= 0.55
                        and top[0]["lexical_overlap"] >= 0.12)
        lexical_fallback = sorted(ranked, key=lambda item: item["lexical_overlap"], reverse=True)[:5]
        hybrid_probe_results.append({
            "probe": probe,
            "decision": "accept_candidate" if accepted else "reject_and_fallback",
            "thresholds": {"semantic_min": 0.55, "lexical_min": 0.12},
            "hybrid_matches": top,
            "lexical_fallback_matches": lexical_fallback,
        })
    threshold_sweep = []
    for semantic_min in (0.65, 0.70, 0.75, 0.80):
        for lexical_min in (0.25, 0.40, 0.50, 0.60):
            accepted_probes = []
            for item in hybrid_probe_results:
                top = item["hybrid_matches"][0]
                if (top["semantic_similarity"] >= semantic_min
                        and top["lexical_overlap"] >= lexical_min):
                    accepted_probes.append({
                        "probe": item["probe"],
                        "candidate": top["query"],
                        "semantic_similarity": top["semantic_similarity"],
                        "lexical_overlap": top["lexical_overlap"],
                    })
            threshold_sweep.append({
                "semantic_min": semantic_min,
                "lexical_min": lexical_min,
                "accepted_count": len(accepted_probes),
                "rejected_count": len(hybrid_probe_results) - len(accepted_probes),
                "accepted_probes": accepted_probes,
            })
    (args.output_dir / "hybrid_threshold_sweep.json").write_text(
        json.dumps(threshold_sweep, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (args.output_dir / "hybrid_probe_results.json").write_text(
        json.dumps(hybrid_probe_results, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    latencies = []
    neighbours = []
    test_count = min(100, len(texts))
    for i in range(test_count):
        t0 = time.perf_counter()
        labels, distances = index.knn_query(vectors[i], k=min(6, len(texts)))
        latencies.append((time.perf_counter() - t0) * 1000)
        neighbours.append({
            "query": texts[i],
            "matches": [
                {"text": texts[int(label)], "similarity": round(1.0 - float(distance), 4)}
                for label, distance in zip(labels[0], distances[0])
                if int(label) != i
            ][:5],
        })
    lat = np.asarray(latencies)
    report = {
        "model": "cointegrated/rubert-tiny2",
        "embedding_dimension": int(vectors.shape[1]),
        "model_file_bytes": onnx_path.stat().st_size,
        "query_count": len(texts),
        "embedding_batch_size": args.batch_size,
        "embedding_total_seconds": round(embedding_seconds, 2),
        "embedding_queries_per_second": round(len(texts) / max(embedding_seconds, 1e-9), 2),
        "hnsw_index_bytes": index_path.stat().st_size,
        "hnsw_query_latency_ms": {
            "median": round(float(np.median(lat)), 3),
            "p95": round(float(np.percentile(lat, 95)), 3),
            "max": round(float(np.max(lat)), 3),
        },
        "ivfpq": {
            "index_file_bytes": compact_path.stat().st_size,
            "pq_bytes_per_vector": pq_subvectors,
            "nlist": nlist,
            "nprobe": compact_index.nprobe,
            "recall_at_5_vs_exact": round(recall_at_5, 4),
            "query_latency_ms": {
                "median": round(float(np.median(compact_lat)), 3),
                "p95": round(float(np.percentile(compact_lat, 95)), 3),
                "max": round(float(np.max(compact_lat)), 3),
            },
        },
        "important_limitations": [
            "Benchmark is on a GitHub runner, not the target Android phone.",
            "HNSW index is a prototype artifact; it is not yet wired into the Android app.",
            "IVF-PQ is also a benchmark prototype; its recall/size must be measured at final corpus scale before Android integration.",
            "Top-neighbour examples require semantic/manual review before selecting a final mobile index.",
        ],
    }
    (args.output_dir / "semantic_benchmark_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (args.output_dir / "nearest_neighbours_sample.json").write_text(
        json.dumps(neighbours, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
