"""One offline recognizer per host. Model calls stay on the main thread."""
import re
import numpy as np
import onnxruntime
from faster_whisper.vad import get_vad_model
from scipy.signal import butter, istft, sosfilt, stft

onnxruntime.disable_telemetry_events()

from models import model_path, SPEECH, FALLBACK, TURBO
HIGH_PASS = butter(2, 85, fs=16000, btype='highpass', output='sos')


def speech_evidence(audio):
    # Silero scores 32 ms windows independently of the text recognizer. It
    # changes its input context in place, so always give it a padded copy.
    prob = get_vad_model()(np.pad(audio, (0, 512 - len(audio) % 512)))
    sustained = np.convolve(prob, np.ones(5) / 5, mode='valid')
    # Compare speech with measured non-speech, excluding our artificial padding.
    frames = audio[:len(audio) // 512 * 512].reshape(-1, 512)
    energy = (frames[4:-7] ** 2).mean(axis=1)
    scores = prob[:len(frames)][4:-7]
    room, voice = energy[scores < .30], energy[scores >= .65]
    noisy = (len(room) >= 5 and len(voice) >= 4
             and np.percentile(voice, 90) < 31.62 * np.median(room))  # 15 dB
    return float(sustained.max()), int(np.count_nonzero(prob >= .60)), bool(noisy)


def accepted(text, evidence, words):
    # Requiring speech also for live captions keeps room sounds out of the UI.
    strength, count, _ = evidence
    key = ' '.join(re.findall(r'\w+', text.casefold()))
    if not key or strength < .72 or count < 5:
        return ''
    # A brief acknowledgement must have clear acoustic support. An actual
    # spoken "okay" is still a valid reply.
    if key in ('ok', 'okay', 'okey', 'uh huh', 'um', 'hmm') and (strength < .86 or count < 7):
        return ''
    # A model can echo its entire spelling prompt on otherwise ambiguous input.
    vocab = ' '.join(re.findall(r'\w+', ' '.join(words).casefold()))
    if len(words) >= 3 and vocab and vocab in key:
        return ''
    return text


def reduce_noise(audio):
    # Estimate stationary background from the quietest frames. Keep a floor
    # under the mask so soft consonants do not vanish on noisy microphones.
    if len(audio) < 16000:
        return audio
    _, _, spectrum = stft(audio, nperseg=512, noverlap=352)
    power = np.abs(spectrum) ** 2
    energy = power.mean(axis=0)
    quiet, loud = np.percentile(energy, [15, 90])
    if quiet < .003 * loud or loud <= 1e-12:
        return audio
    noise = power[:, energy <= quiet].mean(axis=1, keepdims=True)
    local = (np.roll(power, 1, axis=1) + 2 * power + np.roll(power, -1, axis=1)) / 4
    gain = np.maximum(.16, local / (local + noise + 1e-14))
    _, filtered = istft(spectrum * gain, nperseg=512, noverlap=352)
    return filtered[:len(audio)].astype(np.float32)


def waveform(pcm):
    audio = np.frombuffer(pcm, dtype='<i2').astype(np.float32)
    audio -= np.mean(audio)
    audio = sosfilt(HIGH_PASS, audio).astype(np.float32)
    peak = float(np.max(np.abs(audio)))
    # A single constant gain preserves syllables and pauses. Don't clip loud inputs.
    audio *= min(24 / 32768, 0.90 / max(1, peak))
    # Leave a little room at both edges, especially on push-to-talk release.
    return np.pad(audio, (1600, 3200))


def spelling_prompt(words):
    return ', '.join(reversed(words)) + '.' if words else None


class Recognizer:
    def __init__(self):
        self.model = None
        self.turbo = None
        self.turbo_failed = False
        try:
            from mlx_audio.stt import load
            import mlx.core as mx
            mx.set_cache_limit(256 * 1024 * 1024)
            path = model_path(SPEECH)
            self.model = load(path)
            self.engine = 'Qwen3-ASR'
        except Exception:
            self.fallback()

    def fallback(self):
        from faster_whisper import WhisperModel
        self.model = None
        self.model = WhisperModel(model_path(FALLBACK), device='cpu', compute_type='int8',
                                  cpu_threads=4, local_files_only=True)
        self.engine = 'Whisper base.en'

    def load_turbo(self):
        if self.turbo is None and not self.turbo_failed:
            try:
                from mlx_audio.stt import load
                path = model_path(TURBO)
                self.turbo = load(path)
            except Exception:
                self.turbo_failed = True
        return self.turbo

    def clear_speech(self, audio, words):
        model = self.load_turbo()
        if model is None:
            return None
        try:
            result = model.generate(
                audio, language='en', temperature=0.0, initial_prompt=spelling_prompt(words),
                condition_on_previous_text=False, return_timestamps=len(audio) > 30 * 16000,
                sample_len=min(224, 32 + int(10 * len(audio) / 16000)))
            parts = [s for s in result.segments if s['text'].strip()]
            if not parts or any(s['avg_logprob'] < -.85 or s['compression_ratio'] > 2.4
                                or s['no_speech_prob'] > .6 for s in parts):
                return None
            return result.text.strip()
        except Exception:
            # A missing or failing optional decoder must not break Classic.
            self.turbo = None
            self.turbo_failed = True
            return None

    def transcribe(self, pcm, partial, words, balanced=False, cancelled=None):
        audio = waveform(pcm)
        evidence = speech_evidence(audio)
        if evidence[0] < .72 or evidence[1] < 5:
            return '', self.engine
        audio = np.pad(reduce_noise(audio[1600:-3200]), (1600, 3200))
        # Captions stay fast. For finals, use Turbo only on a clear signal.
        # Weak, noisy or uncertain input takes the original recognition path.
        if balanced and not partial and evidence[0] >= .82 and not evidence[2]:
            text = self.clear_speech(audio, words)
            if text:
                return accepted(text, evidence, words), 'Whisper large-v3 Turbo'
        if self.engine == 'Qwen3-ASR':
            try:
                # Limit runaway text on non-speech, leaving room for fast dictation.
                limit = 32 + int(10 * len(audio) / 16000)
                if partial and balanced and cancelled:
                    # A long live caption must yield the GPU as soon as a
                    # complete turn needs it. Never publish an aborted preview.
                    fragments = []
                    for part in self.model.generate(audio, language='English', temperature=0.0,
                                                    max_tokens=limit, hotwords=words, stream=True):
                        if cancelled() or (getattr(part, 'generation_tokens', 0) or 0) >= limit:
                            return '', self.engine
                        fragments.append(part.text)
                    return accepted(''.join(fragments).strip(), evidence, words), self.engine
                result = self.model.generate(audio, language='English', temperature=0.0,
                                             max_tokens=limit, hotwords=words)
                text = result.text.strip()
                if getattr(result, 'generation_tokens', 0) >= limit:
                    return '', self.engine
                return accepted(text, evidence, words), self.engine
            except Exception:
                if partial:
                    return '', self.engine
                self.fallback()
        segments, _ = self.model.transcribe(
            audio, language='en', beam_size=1 if partial else 3, temperature=0,
            condition_on_previous_text=False, without_timestamps=True,
            no_speech_threshold=.58, suppress_blank=True)
        text = ' '.join(s.text.strip() for s in segments if s.no_speech_prob < .75
                        and s.avg_logprob > -1.2 and s.compression_ratio < 2.4).strip()
        return accepted(text, evidence, words), self.engine
