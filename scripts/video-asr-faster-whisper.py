#!/usr/bin/env python3
"""Read DSH's PCM extract and write the local ASR output contract to stdout."""
import json
import os
import sys
import wave

import numpy as np
from faster_whisper import WhisperModel


def main():
    if len(sys.argv) != 2 or not os.environ.get("ZZC_VIDEO_WHISPER_MODEL"):
        raise SystemExit("Set ZZC_VIDEO_WHISPER_MODEL to a local faster-whisper model directory")
    with wave.open(sys.argv[1], "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, 16000):
            raise SystemExit("Expected 16 kHz mono signed 16-bit PCM WAV")
        if not 0 < audio.getnframes() <= 16000 * 480:
            raise SystemExit("WAV exceeds the eight-minute ASR limit")
        samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2").astype(np.float32) / 32768
    model = WhisperModel(os.environ["ZZC_VIDEO_WHISPER_MODEL"], device="cpu", compute_type="int8",
                         cpu_threads=4, local_files_only=True)
    segments, _ = model.transcribe(samples, beam_size=1, vad_filter=True)
    print(json.dumps({"segments": [{"start": s.start, "end":s.end, "text":s.text.strip()}
                                  for s in segments if s.text.strip()]}, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
