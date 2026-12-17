"""Classify one support message with a pinned, previously cached model."""

import json
import sys

import torch
from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

request = json.load(sys.stdin)
model_id = "google/flan-t5-small"
options = {
    "revision": request["revision"],
    "local_files_only": True,
    "trust_remote_code": False,
}
torch.set_num_threads(2)
tokenizer = AutoTokenizer.from_pretrained(model_id, **options)
model = AutoModelForSeq2SeqLM.from_pretrained(model_id, use_safetensors=True, **options)
model.eval()
prompt = f"Is the sentiment of this review positive or negative? {request['text']}"
inputs = tokenizer(prompt, return_tensors="pt", max_length=256, truncation=True)
with torch.inference_mode():
    tokens = model.generate(**inputs, max_new_tokens=6, do_sample=False, num_beams=1)
label = tokenizer.decode(tokens[0], skip_special_tokens=True).strip().lower()
if label not in {"positive", "negative"}:
    label = "unknown"
print(json.dumps({"label": label}))
