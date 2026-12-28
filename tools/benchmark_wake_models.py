#!/usr/bin/env python3
"""Offline wake-word benchmark; independent of AlexMOB application code."""
from __future__ import annotations
import argparse, csv, json, os, resource, shutil, subprocess, tarfile, time, urllib.request
from collections import defaultdict
from pathlib import Path
import numpy as np
import onnxruntime as ort
import sentencepiece as spm
import sherpa_onnx
import soundfile as sf
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "tools" / "wake_word_samples"
KWS = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"
ASR = "sherpa-onnx-small-zipformer-ru-2024-09-18"
KWS_URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/{KWS}.tar.bz2"
ASR_URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{ASR}.tar.bz2"
VAD_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx"
PIPER_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/ru/ru_RU/{voice}/medium/ru_RU-{voice}-medium.onnx"
VOICES = ("dmitri", "ruslan", "irina")
POSITIVE = ("Алекс", "Алекса", "Аликс", "Эй, Алекс", "Алекс, проснись")
NEGATIVE = (
    "Сегодня хорошая погода, можно немного прогуляться.",
    "Пожалуйста, открой окно и выключи свет в комнате.",
    "Я сейчас закончу работу и потом приготовлю ужин.",
    "На улице идет дождь, поэтому возьми с собой зонт.",
    "Нужно проверить сообщения и ответить на несколько вопросов.",
    "Завтра утром мы поедем в магазин за продуктами.",
    "Расскажи, пожалуйста, что нового произошло сегодня.",
    "Я слушаю музыку и читаю интересную книгу.",
    "Поставь чайник, пока я убираю на кухне.",
    "Вечером позвони мне, когда освободишься.",
)
ALIASES = {"алекс", "алекса", "аликс"}

def download(url: str, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() and target.stat().st_size:
        return
    req = urllib.request.Request(url, headers={"User-Agent": "AlexMOB-wake-benchmark"})
    with urllib.request.urlopen(req, timeout=90) as src, target.open("wb") as dst:
        shutil.copyfileobj(src, dst)

def extract(archive: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:bz2") as tf:
        root = dest.resolve()
        for item in tf.getmembers():
            target = (dest / item.name).resolve()
            if target != root and root not in target.parents:
                raise RuntimeError(f"Unsafe model archive member: {item.name}")
        tf.extractall(dest, filter="data")

def models(root: Path):
    kws, asr = root / KWS, root / ASR
    for name, url, folder in ((KWS, KWS_URL, kws), (ASR, ASR_URL, asr)):
        archive = root / f"{name}.tar.bz2"
        download(url, archive)
        if not folder.exists():
            extract(archive, root)
    vad = root / "silero_vad.onnx"
    download(VAD_URL, vad)
    return kws, asr, vad

def normalize_wav(source: Path, target: Path) -> None:
    data, rate = sf.read(source, dtype="float32", always_2d=True)
    if data.shape[1] != 1:
        raise ValueError(f"{source}: expected mono audio")
    audio = data[:, 0]
    if rate != 16000:
        gcd = np.gcd(rate, 16000)
        audio = resample_poly(audio, 16000 // gcd, rate // gcd).astype(np.float32)
    sf.write(target, np.clip(audio, -1, 1), 16000, subtype="PCM_16")

def piper_samples(model_root: Path, out: Path):
    out.mkdir(parents=True, exist_ok=True)
    cli = shutil.which("piper")
    if not cli:
        raise RuntimeError("Piper CLI missing; install piper-tts")
    rows = []
    for voice in VOICES:
        model = model_root / "piper" / f"ru_RU-{voice}-medium.onnx"
        config = Path(str(model) + ".json")
        download(PIPER_URL.format(voice=voice), model)
        download(PIPER_URL.format(voice=voice) + ".json", config)
        for label, phrases in (("positive", POSITIVE), ("negative", NEGATIVE)):
            for i, phrase in enumerate(phrases, 1):
                raw = out / f"{voice}_{label}_{i:02d}_raw.wav"
                wav = out / f"{voice}_{label}_{i:02d}.wav"
                subprocess.run([cli, "--model", str(model), "--config", str(config),
                                "--output_file", str(raw)], input=phrase + "\n",
                               text=True, check=True, stdout=subprocess.DEVNULL)
                normalize_wav(raw, wav)
                raw.unlink(missing_ok=True)
                rows.append(dict(path=wav, source="piper", group=f"piper_{voice}",
                                 voice=voice, label=label))
    return rows

def user_samples(pos: Path, neg: Path, extra: Path | None):
    rows = []
    for label, folder in (("positive", pos), ("negative", neg)):
        for wav in sorted(folder.rglob("*.wav")):
            info = sf.info(wav)
            if (info.samplerate, info.channels, info.subtype) != (16000, 1, "PCM_16"):
                raise ValueError(f"{wav}: WAV must be PCM16, mono, 16000 Hz")
            rows.append(dict(path=wav, source="human", group=f"human_{label}",
                             voice="human", label=label))
    if extra and extra.exists():
        for wav in sorted(extra.rglob("*.wav")):
            info = sf.info(wav)
            if (info.samplerate, info.channels, info.subtype) != (16000, 1, "PCM_16"):
                raise ValueError(f"{wav}: external WAV must be PCM16, mono, 16000 Hz")
            rows.append(dict(path=wav, source="open_dataset", group="open_dataset_negative",
                             voice="dataset", label="negative"))
    return rows

def make_keywords(kws: Path, work: Path) -> Path:
    sp = spm.SentencePieceProcessor(model_file=str(kws / "bpe.model"))
    tokens = sp.encode("ALEX", out_type=str)
    result = work / "keywords.txt"
    result.write_text(" ".join(tokens) + " @ALEX\n", encoding="utf-8")
    return result

def make_spotter(kws: Path, keyword_file: Path, threads: int):
    return sherpa_onnx.KeywordSpotter(
        tokens=str(kws / "tokens.txt"),
        encoder=str(kws / "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx"),
        decoder=str(kws / "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx"),
        joiner=str(kws / "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx"),
        num_threads=threads, max_active_paths=4, num_trailing_blanks=1,
        keywords_score=1.0, keywords_threshold=0.25,
        keywords_file=str(keyword_file), provider="cpu")

def detect_kws(spotter, audio: np.ndarray):
    stream = spotter.create_stream()
    start = time.perf_counter()
    detected = False
    stream.accept_waveform(16000, audio)
    stream.accept_waveform(16000, np.zeros(int(0.66 * 16000), dtype=np.float32))
    stream.input_finished()
    while spotter.is_ready(stream):
        spotter.decode_stream(stream)
    detected = bool(spotter.get_result(stream))
    return detected, time.perf_counter() - start

def make_vad_session(vad_path: Path):
    start = time.perf_counter()
    session = ort.InferenceSession(str(vad_path), providers=["CPUExecutionProvider"])
    return session, time.perf_counter() - start

def vad_segments(session, audio: np.ndarray):
    inputs = {item.name: item for item in session.get_inputs()}
    outputs = [item.name for item in session.get_outputs()]
    recurrent = {}
    for name in ("state", "h", "c"):
        if name in inputs:
            shape = inputs[name].shape
            recurrent[name] = np.zeros(
                [int(value) if isinstance(value, int) else 1 for value in shape],
                dtype=np.float32,
            )
    voiced = []
    for offset in range(0, len(audio) - 511, 512):
        frame = audio[offset:offset + 512].astype(np.float32, copy=False)
        feed = {}
        for name in ("input", "x"):
            if name in inputs:
                feed[name] = frame.reshape(1, -1)
        feed.update(recurrent)
        if "sr" in inputs:
            feed["sr"] = np.asarray(16000, dtype=np.int64)
        result = session.run(None, feed)
        output_map = dict(zip(outputs, result))
        voiced.append(float(np.asarray(result[0]).reshape(-1)[0]) >= 0.5)
        if "state" in recurrent:
            state_output = next((value for name, value in output_map.items()
                                 if name.lower().startswith("staten")), None)
            if state_output is not None:
                recurrent["state"] = state_output
        if "h" in recurrent and "hn" in output_map:
            recurrent["h"] = output_map["hn"]
        if "c" in recurrent and "cn" in output_map:
            recurrent["c"] = output_map["cn"]
    segments, begin = [], None
    for i, active in enumerate(voiced + [False]):
        if active and begin is None:
            begin = i
        elif not active and begin is not None:
            start, end = max(0, begin * 512 - 1600), min(len(audio), i * 512 + 3200)
            if end - start >= 2400:
                segments.append(audio[start:end])
            begin = None
    return segments

def make_asr(asr: Path, threads: int):
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        tokens=str(asr / "tokens.txt"), encoder=str(asr / "encoder.int8.onnx"),
        decoder=str(asr / "decoder.onnx"), joiner=str(asr / "joiner.int8.onnx"),
        num_threads=threads, sample_rate=16000, feature_dim=80,
        decoding_method="greedy_search", provider="cpu")

def transcribe(recognizer, segments):
    start = time.perf_counter()
    texts = []
    for segment in segments:
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, segment)
        recognizer.decode_stream(stream)
        if stream.result.text.strip():
            texts.append(stream.result.text.strip())
    return " ".join(texts), time.perf_counter() - start

def has_name(text: str):
    words = "".join(c.lower() if c.isalpha() else " " for c in text).split()
    return bool(ALIASES.intersection(words))

def file_sizes(folder: Path):
    return [{"file": str(p.relative_to(folder)), "bytes": p.stat().st_size}
            for p in sorted(folder.rglob("*")) if p.is_file()]

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--output-dir", type=Path, default=Path("wake-benchmark-results"))
    ap.add_argument("--model-dir", type=Path, default=Path(".cache/wake-models"))
    ap.add_argument("--positive-dir", type=Path, default=SAMPLES / "real/positive")
    ap.add_argument("--negative-dir", type=Path, default=SAMPLES / "real/negative")
    ap.add_argument("--extra-negative-dir", type=Path)
    ap.add_argument("--skip-piper", action="store_true")
    ap.add_argument("--threads", type=int, default=2)
    a = ap.parse_args()
    a.output_dir.mkdir(parents=True, exist_ok=True)
    work = a.output_dir / "work"
    work.mkdir(parents=True, exist_ok=True)
    kws_dir, asr_dir, vad = models(a.model_dir)
    records = [] if a.skip_piper else piper_samples(a.model_dir, work / "piper")
    records += user_samples(a.positive_dir, a.negative_dir, a.extra_negative_dir)
    if not records:
        raise SystemExit("No samples found. Enable Piper or add user WAV files.")
    keyword_file = make_keywords(kws_dir, work)
    t0 = time.perf_counter()
    spotter = make_spotter(kws_dir, keyword_file, a.threads)
    kws_init = time.perf_counter() - t0
    kws_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    t0 = time.perf_counter()
    recognizer = make_asr(asr_dir, a.threads)
    asr_init = time.perf_counter() - t0
    asr_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    vad_session, vad_init = make_vad_session(vad)

    rows, counts = [], defaultdict(lambda: dict(TP=0, FN=0, FP=0, TN=0))
    for item in records:
        audio, rate = sf.read(item["path"], dtype="float32")
        if rate != 16000 or audio.ndim != 1:
            raise ValueError(f"Expected mono 16 kHz benchmark file: {item['path']}")
        kws_hit, kws_time = detect_kws(spotter, audio)
        vad_start = time.perf_counter()
        segments = vad_segments(vad_session, audio) or [audio]
        vad_time = time.perf_counter() - vad_start
        transcript, asr_time = transcribe(recognizer, segments)
        asr_hit = has_name(transcript)
        expected = item["label"] == "positive"
        duration = len(audio) / 16000
        row = {k: str(v) for k, v in item.items() if k not in ("path",)}
        row.update(file=str(item["path"]), kws_detected=kws_hit, asr_detected=asr_hit,
                   asr_text=transcript, vad_segments=len(segments),
                   duration_seconds=round(duration, 3),
                   kws_seconds=round(kws_time, 4), vad_seconds=round(vad_time, 4),
                   asr_seconds=round(asr_time, 4),
                   kws_rtf=round(kws_time / max(duration, 1e-9), 4),
                   asr_rtf=round(asr_time / max(duration, 1e-9), 4),
                   vad_asr_rtf=round((vad_time + asr_time) / max(duration, 1e-9), 4))
        rows.append(row)
        for model, hit in (("kws", kws_hit), ("vad_asr", asr_hit)):
            key = f"{item['source']}/{item['group']}/{model}"
            counts[key]["TP" if expected and hit else "FN" if expected else "FP" if hit else "TN"] += 1

    with (a.output_dir / "sample_results.csv").open("w", newline="", encoding="utf-8-sig") as f:
        fields = list(rows[0])
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    metrics = {}
    for key, value in counts.items():
        tp, fn, fp, tn = (value[x] for x in ("TP", "FN", "FP", "TN"))
        metrics[key] = {**value, "recall": tp / (tp + fn) if tp + fn else None,
                        "false_positive_rate": fp / (fp + tn) if fp + tn else None}
    report = {
        "benchmark": "AlexMOB isolated wake-word benchmark",
        "app_version": "0.20.33 unchanged",
        "runner": {"platform": os.uname().sysname, "machine": os.uname().machine,
                   "cpu_count": os.cpu_count(), "threads": a.threads},
        "models": {
            "kws": {"name": KWS, "language": "English-only; Russian is out-of-domain",
                    "init_seconds": round(kws_init, 3), "max_rss_kib_after_init": kws_rss,
                    "files": file_sizes(kws_dir)},
            "vad_asr": {"name": ASR, "language": "Russian", "vad_file_bytes": vad.stat().st_size,
                        "init_seconds": round(asr_init, 3), "max_rss_kib_after_init": asr_rss,
                        "files": file_sizes(asr_dir)},
        },
        "samples": {"total": len(records),
                    "piper_positive": sum(x["source"] == "piper" and x["label"] == "positive" for x in records),
                    "piper_negative": sum(x["source"] == "piper" and x["label"] == "negative" for x in records),
                    "human_positive": sum(x["source"] == "human" and x["label"] == "positive" for x in records),
                    "human_negative": sum(x["source"] == "human" and x["label"] == "negative" for x in records),
                    "open_dataset_negative": sum(x["source"] == "open_dataset" for x in records)},
        "metrics_by_source_voice_and_model": metrics,
        "limitations": [
            "GitHub x86 measurements do not predict Snapdragon 665 RAM, latency, thermals or battery.",
            "The documented GigaSpeech KWS model is English-only; Russian is an out-of-domain stress test.",
            "Piper synthetic scores are separate from human-recorded scores.",
            "Human accuracy cannot be assessed until positive and negative real recordings are supplied.",
            "VAD+ASR is positive only when its transcript contains Алекс, Алекса or Аликс."
        ],
    }
    (a.output_dir / "benchmark_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
