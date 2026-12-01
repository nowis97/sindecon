"""Exporta y cuantiza a ONNX INT8 el modelo clínico lcampillos/roberta-es-clinical-trials-ner."""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path
from typing import Iterable

DEFAULT_SOURCE_MODEL = "lcampillos/roberta-es-clinical-trials-ner"

PARITY_SENTENCES = [
    "El haloperidol intravenoso puede asociarse a prolongación del QT y arritmias.",
    "Las benzodiacepinas pueden agravar la alteración neurológica en encefalopatía hepática.",
    "Una orina completa convencional no detecta metabolitos de cocaína.",
    "La combinación de agitación, inatención y alteración de conciencia sugiere delirium.",
    "Debe evitarse la administración simultánea de olanzapina intramuscular y benzodiacepinas.",
    "El lorazepam se metaboliza mediante glucuronidación hepática y se elimina por vía renal.",
    "Una TAC cerebral sin contraste está indicada ante déficit neurológico focal.",
    "En abstinencia alcohólica pueden preferirse benzodiacepinas como lorazepam u oxazepam.",
    "El ECG evalúa el intervalo QTc antes de administrar antipsicóticos.",
    "En depresión cardiorrespiratoria está contraindicada la sedación profunda con midazolam.",
]


def normalize_entities(raw_entities: Iterable[dict], min_score: float = 0.65) -> set[tuple[str, str]]:
    out: set[tuple[str, str]] = set()
    for ent in raw_entities:
        if float(ent.get("score", 0.0)) < min_score:
            continue
        word = str(ent.get("word", "")).strip().lower()
        group = str(ent.get("entity_group", ent.get("entity", ""))).strip().upper()
        if word and group:
            out.add((group, word))
    return out


def compute_entity_parity(
    pytorch_runs: list[list[dict]],
    onnx_runs: list[list[dict]],
    min_score: float = 0.65,
) -> float:
    total = 0
    matched = 0
    for pt_ents, ox_ents in zip(pytorch_runs, onnx_runs, strict=True):
        pt_set = normalize_entities(pt_ents, min_score=min_score)
        ox_set = normalize_entities(ox_ents, min_score=min_score)
        total += len(pt_set)
        matched += len(pt_set & ox_set)
    return 1.0 if total == 0 else matched / total


def resolve_quantized_onnx(onnx_subdir: Path) -> Path:
    """Normaliza el artefacto cuantizado a onnx/model_int8.onnx o falla explícitamente."""
    quantized_candidates = sorted(onnx_subdir.glob("*quantized*.onnx"))
    target_int8 = onnx_subdir / "model_int8.onnx"
    if quantized_candidates:
        quantized_candidates[0].replace(target_int8)
    elif not target_int8.exists():
        raise FileNotFoundError(
            f"La cuantización no generó ningún archivo ONNX INT8 en {onnx_subdir}."
        )
    return target_int8


def export_and_quantize(source_model: str, output_dir: Path, run_parity: bool = True) -> Path:
    from optimum.onnxruntime import ORTModelForTokenClassification, ORTQuantizer
    from optimum.onnxruntime.configuration import AutoQuantizationConfig
    from transformers import AutoModelForTokenClassification, AutoTokenizer, pipeline

    fp32_dir = output_dir / "_fp32_tmp"
    onnx_subdir = output_dir / "onnx"
    onnx_subdir.mkdir(parents=True, exist_ok=True)

    try:
        tokenizer = AutoTokenizer.from_pretrained(source_model)
        ort_model = ORTModelForTokenClassification.from_pretrained(source_model, export=True)
        ort_model.save_pretrained(fp32_dir)
        tokenizer.save_pretrained(output_dir)

        for cfg_name in ("config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.json", "merges.txt"):
            src = fp32_dir / cfg_name
            if src.exists():
                shutil.copy2(src, output_dir / cfg_name)

        quantizer = ORTQuantizer.from_pretrained(fp32_dir)
        qconfig = AutoQuantizationConfig.avx2(is_static=False, per_channel=False)
        quantizer.quantize(save_dir=onnx_subdir, quantization_config=qconfig)

        target_int8 = resolve_quantized_onnx(onnx_subdir)
        shutil.rmtree(fp32_dir, ignore_errors=True)

        if run_parity:
            pt_model = AutoModelForTokenClassification.from_pretrained(source_model)
            pt_pipe = pipeline("token-classification", model=pt_model, tokenizer=tokenizer, aggregation_strategy="simple")
            ort_q_model = ORTModelForTokenClassification.from_pretrained(
                output_dir, subfolder="onnx", file_name="model_int8.onnx"
            )
            ox_pipe = pipeline("token-classification", model=ort_q_model, tokenizer=tokenizer, aggregation_strategy="simple")

            pt_runs = [pt_pipe(s) for s in PARITY_SENTENCES]
            ox_runs = [ox_pipe(s) for s in PARITY_SENTENCES]
            parity = compute_entity_parity(pt_runs, ox_runs, min_score=0.65)
            print(f"Paridad PyTorch FP32 vs ONNX INT8: {parity * 100:.1f}%")
            if parity < 0.95:
                raise RuntimeError(f"Paridad insuficiente ({parity:.3f} < 0.95); abortando.")
    finally:
        shutil.rmtree(fp32_dir, ignore_errors=True)

    print(f"\nExportación lista en: {output_dir}")
    print("Para subir a tu Hugging Face público:")
    print(f"  hf upload <tu-usuario>/roberta-es-clinical-trials-ner-onnx \"{output_dir}\" .")
    return target_int8


def main() -> None:
    parser = argparse.ArgumentParser(description="Exporta NER clínico español a ONNX INT8.")
    parser.add_argument("--source-model", default=DEFAULT_SOURCE_MODEL)
    parser.add_argument("--output-dir", type=Path, default=Path("dist-onnx-ner"))
    parser.add_argument("--skip-parity", action="store_true")
    args = parser.parse_args()
    export_and_quantize(args.source_model, args.output_dir, run_parity=not args.skip_parity)


if __name__ == "__main__":
    main()
