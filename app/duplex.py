"""Suppress a delayed copy of this call's own playback before detecting speech."""

import numpy as np
from scipy.signal import correlate

SAMPLES = 320
BLOCK = 4                         # 80 ms, enough to estimate an acoustic delay
WINDOW = SAMPLES * BLOCK
HISTORY = 33 * SAMPLES           # output and input latency, including Bluetooth
SILENT = bytes(SAMPLES * 2)


class EchoFilter:
    def __init__(self):
        self.reference = np.zeros(HISTORY + WINDOW, np.float32)
        self.pending = []
        self.paths = []
        self.tail = 0

    def feed(self, mic, reference, playing):
        if playing or reference:
            self.tail = 36
        elif self.tail:
            self.tail -= 1
        elif not self.pending:
            return [mic]
        self.pending.append((mic, reference or SILENT))
        if len(self.pending) < BLOCK:
            return []
        mics, refs = zip(*self.pending)
        self.pending.clear()
        buf = self.reference
        buf[:-WINDOW] = buf[WINDOW:]
        buf[-WINDOW:] = np.frombuffer(b''.join(refs), '<i2')
        if not self.tail and not playing:
            self.paths = []
        if not np.any(buf):
            return mics
        signal = np.frombuffer(b''.join(mics), '<i2').astype(np.float32)
        cleaned = self.subtract(signal)
        data = np.clip(cleaned, -32768, 32767).astype('<i2').tobytes()
        return [data[i:i+640] for i in range(0, len(data), 640)]

    def subtract(self, mic):
        # WebRTC already requests acoustic echo cancellation. Only suppress
        # residual sound when the mic and a delayed app waveform match.
        ref = self.reference
        if mic @ mic < WINDOW * 15**2:
            return mic
        # Pre-emphasis makes alignment less dependent on the pitch of a vowel.
        x = ref[1:] - .9 * ref[:-1]
        power = np.r_[0, np.cumsum(x * x, dtype=np.float64)]
        energy = power[WINDOW-1:] - power[:1-WINDOW]
        norm = np.sqrt(np.maximum(energy, WINDOW * 5**2))
        residual = mic
        total = mic @ mic
        # Keep the strongest recent path delays. Individual vowels can
        # correlate at many offsets. Real room reflections repeat over time.
        delays = []
        for _ in range(4):
            y = residual[1:] - .9 * residual[:-1]
            cross = correlate(x, y, mode='valid', method='fft')
            scores = np.abs(cross) / (norm * np.sqrt(max(1, y @ y)))
            for idx in delays:
                scores[max(0,idx-12):idx+13] = 0
            idx = int(np.argmax(scores))
            nearby = max(self.paths, key=lambda i: scores[i], default=None)
            if nearby is not None and scores[nearby] > .14:
                idx = nearby
            elif scores[idx] < .34:
                break
            if scores[idx] > .50:
                self.paths = [idx] + [i for i in self.paths if abs(i-idx)>12][:4]
            delays.append(idx)
            # Fit the direct path and reflections together so their estimates
            # do not subtract parts of the same speech signal twice.
            radius = 7
            windows = [np.lib.stride_tricks.sliding_window_view(
                np.pad(ref[i:i+WINDOW], radius), 2*radius+1) for i in delays]
            paths = np.ascontiguousarray(np.hstack(windows))
            covariance = paths.T @ paths
            covariance.flat[::len(covariance)+1] *= 1.003
            covariance.flat[::len(covariance)+1] += 1
            taps = np.linalg.solve(covariance, paths.T @ mic)
            residual = mic - paths @ taps
            if residual @ residual < .075 * total:
                return np.zeros_like(mic)
        return residual
