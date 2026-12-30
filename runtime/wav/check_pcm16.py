"""Optional independent byte and channel check. Run from the checkout root."""
import io
import random
import struct
import subprocess
import wave


def convert(mode, profile, data):
    return subprocess.run(
        ["node", "runtime/wav/cli.js", mode, profile],
        input=data, stdout=subprocess.PIPE, check=True, timeout=5
    ).stdout


def check():
    rng = random.Random(245)
    count = 0
    for rate in (8000, 44100, 48000):
        maximum = 1024 if rate == 8000 else 8192
        for channels in ([1] if rate == 8000 else [1, 2]):
            profile = f"{rate}-" + ("mono" if channels == 1 else "stereo")
            for frames in (1, 128, rate // 100, rate // 50, maximum - 1, maximum):
                samples = [rng.randrange(-32768, 32768) for _ in range(channels * frames)]
                raw = struct.pack(f"<{len(samples)}h", *samples)
                target = io.BytesIO()
                with wave.open(target, "wb") as writer:
                    writer.setparams((channels, 2, rate, frames, "NONE", "not compressed"))
                    writer.writeframes(raw)
                expected = target.getvalue()
                encoded = convert("encode-pcm16", profile, raw)
                if encoded != expected or convert("decode-pcm16", profile, expected) != raw:
                    raise ValueError((profile, frames, "byte mismatch"))
                with wave.open(io.BytesIO(encoded), "rb") as reader:
                    if reader.getparams()[:4] != (channels, 2, rate, frames) or reader.readframes(frames) != raw:
                        raise ValueError((profile, frames, "channel or format mismatch"))
                count += 1
    print(f"{count} PCM16 WAV profiles and lengths matched in both directions")


if __name__ == "__main__":
    check()
