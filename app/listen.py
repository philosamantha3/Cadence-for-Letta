"""In-memory 16 kHz speech detection and isolated microphone sessions."""
import base64
import collections
import contextlib
import itertools
import json
import queue
import sys
import threading
from dataclasses import dataclass

import numpy as np
import webrtcvad

from duplex import EchoFilter
from recognize import Recognizer, speech_evidence, waveform

FRAME = 640  # 20 ms of mono PCM16
FINAL, PREPARE, PREVIEW, WARM = range(4)  # queue priorities
TRAILING_FRAMES = 9  # Balanced begins decoding after 180 ms of quiet.


@dataclass
class Audio:
    pcm: bytes
    result: tuple | None = None


class Detector:
    def __init__(self, manual, pause, notify, submit, balanced=False):
        self.balanced = balanced
        self.manual = manual
        self.silence = max(25, min(100, int(pause / 20)))
        self.notify = notify
        self.submit = submit
        self.n = 0
        self.playing = False
        self.reset()

    def reset(self):
        self.echo = EchoFilter()
        self.confirm_after = 0
        self.vad = webrtcvad.Vad(2)
        self.background = collections.deque(maxlen=100)
        self.floor = 0
        self.clear_turn()

    def clear_turn(self):
        self.pre = collections.deque(maxlen=30)
        self.recent = collections.deque(maxlen=10)
        self.data = []
        self.active = self.manual
        self.quiet = self.voiced = 0
        self.first_voice = None
        self.next_preview = 45 if self.balanced else 65
        self.prepared = None

    def utterance(self):
        first = max(0, (self.first_voice or 0) - 30)
        last = len(self.data) - max(0, self.quiet - (TRAILING_FRAMES if self.balanced and not self.manual else 30))
        return Audio(b''.join(self.data[first:last]))

    def finish(self):
        if self.active:
            if self.voiced >= 6 and len(self.data) >= 10:
                # Keep both edges of soft speech but avoid sending seconds of silence
                # from before or after manual dictation through the recognizer.
                self.notify('decoding', n=self.n)
                self.submit(self.prepared or self.utterance(), FINAL, self.n)
            else:
                self.notify('empty', n=self.n)
        self.clear_turn()
        if self.manual:
            self.active = False

    def frame(self, data):
        if self.manual:
            self.consume(data)
            return
        for frame in self.echo.feed(data[:FRAME], data[FRAME:], self.playing):
            self.consume(frame)

    def consume(self, data):
        if self.manual and not self.active:
            return
        samples = np.frombuffer(data, dtype='<i2').astype('float32')
        volume = float(np.sqrt(np.mean(samples * samples)))
        # Boost only the VAD copy. The decoder gets the original, unbroken waveform.
        test = data
        if 15 < volume < 450:
            test = (samples * 4).astype('<i2').tobytes()
        voiced = self.vad.is_speech(test, 16000)
        if not self.active or not voiced:
            self.background.append(volume)
            if len(self.background) >= 10:
                self.floor = sorted(self.background)[len(self.background) // 5]
        threshold = max(30, self.floor * (1.2 if self.active else 1.65))
        during_reply = self.playing or self.echo.tail > 0
        if during_reply and not self.active:
            threshold = max(55, threshold)
        speech = voiced and volume > threshold
        if not self.active:
            self.pre.append(data)
            self.recent.append(speech)
            if sum(self.recent) < 5:
                return
            if during_reply:
                # Playback stops only after independent speech survives echo
                # filtering. Keep all of the lead-in for the final transcript.
                if self.confirm_after:
                    self.confirm_after -= 1
                    return
                self.confirm_after = 2
                strength, count, _ = speech_evidence(waveform(b''.join(self.pre)))
                if strength < .78 or count < 5:
                    return
            self.confirm_after = 0
            self.active = True
            self.n += 1
            self.voiced = sum(self.recent)
            self.data = list(self.pre)
            self.first_voice = 0
            self.notify('start', n=self.n, barge=self.playing)
        else:
            self.data.append(data)
            if speech:
                self.voiced += 1
                if self.first_voice is None:
                    self.first_voice = len(self.data) - 1
        self.quiet = 0 if speech else self.quiet + 1
        if speech:
            self.prepared = None
        if (not self.manual and self.quiet >= self.silence) or len(self.data) >= 3000:
            self.finish()
        elif self.balanced and not self.manual and self.quiet == TRAILING_FRAMES and self.voiced >= 6:
            # The decoder keeps both edges of speech. Compute
            # during the rest of the pause, but only finish() can commit it.
            # Any further speech immediately discards this candidate.
            self.prepared = self.utterance()
            self.submit(self.prepared, PREPARE, self.n)
        elif self.voiced >= 10 and len(self.data) >= self.next_preview and self.quiet < 8:
            # Only the live caption is windowed. Always re-decode the full turn.
            self.submit(Audio(b''.join(self.data[-400:])), PREVIEW, self.n)
            self.next_preview = len(self.data) + (70 if self.balanced else 80)


output = sys.stdout
output_lock = threading.Lock()
sessions = {}
jobs = queue.PriorityQueue(maxsize=16)
sequence = itertools.count()


class Session:
    def __init__(self, msg):
        self.id = msg['id']
        self.words = msg['words']
        self.balanced = msg.get('profile') == 'balanced'
        self.epoch = 0
        self.detector = Detector(msg['mode'] != 'auto', msg['pause'], self.emit, self.enqueue, self.balanced)

    def emit(self, kind, epoch=None, **fields):
        message = dict(id=self.id, epoch=self.epoch if epoch is None else epoch, type=kind, **fields)
        with output_lock:
            print(json.dumps(message), file=output, flush=True)

    def enqueue(self, audio, kind, n):
        if kind == PREVIEW and not jobs.empty():
            return
        try:
            jobs.put_nowait((kind, next(sequence), self.id, self.epoch, n, audio))
        except queue.Full:
            if kind == FINAL:
                self.emit('error', reason='Transcription is busy. Please try again.')

    def control(self, action):
        if action == 'F':
            self.detector.finish()
        elif action == 'X':
            self.epoch += 1
            self.detector.reset()
        elif action in ('P', 'S'):
            self.detector.playing = action == 'P'

    def current(self, epoch, partial, n):
        return (sessions.get(self.id) is self and epoch == self.epoch
                and (not partial or (self.detector.active and n == self.detector.n)))


def read_requests():
    try:
        for line in sys.stdin.buffer:
            msg = json.loads(line)
            if msg.get('prime') == 'balanced':
                if not sessions and jobs.empty():
                    jobs.put_nowait((WARM, next(sequence), None, 0, 0, None))
                continue
            uid = msg['id']
            if 'mode' in msg:
                sessions[uid] = Session(msg)
                sessions[uid].emit('ready')
            elif msg.get('control') == 'C':
                old = sessions.pop(uid, None)
                if old:
                    old.detector.reset()
                    old.words = []
                del old
            elif uid in sessions:
                if 'frame' in msg:
                    sessions[uid].detector.frame(base64.b64decode(msg['frame']))
                else:
                    sessions[uid].control(msg['control'])
            del msg, line
    finally:
        sessions.clear()
        jobs.put((-1, next(sequence), None, 0, 0, None))


def decode(model, kind, _, uid, epoch, n, audio):
    session = sessions.get(uid)
    if not session or not session.current(epoch, kind != FINAL, n):
        return
    if kind == PREPARE and session.detector.prepared is not audio:
        return
    def superseded():
        return (not session.current(epoch, True, n) or session.detector.prepared is not None
                or not jobs.empty())
    try:
        interruptible = kind == PREVIEW and session.balanced
        if interruptible and superseded():
            return
        if audio.result is None:
            audio.result = model.transcribe(audio.pcm, kind == PREVIEW, session.words,
                                            balanced=session.balanced,
                                            cancelled=superseded if interruptible else None)
        if kind == PREPARE or not session.current(epoch, kind == PREVIEW, n):
            return
        text, engine = audio.result
        if kind == PREVIEW:
            if text:
                session.emit('partial', epoch=epoch, n=n, text=text)
        else:
            session.emit('final' if text else 'empty', epoch=epoch, n=n, text=text, engine=engine)
    except Exception:
        if kind == FINAL and session.current(epoch, False, n):
            session.emit('error', epoch=epoch, reason='Speech recognition failed. Please try again.')


def main():
    # Reading starts before loading weights. Capture can begin on the first word.
    threading.Thread(target=read_requests, daemon=True).start()
    model = Recognizer()
    if 'balanced' in sys.argv[1:]:
        model.load_turbo()
    while True:
        job = jobs.get()
        if job[0] == -1:
            break
        if job[0] == WARM:
            model.load_turbo()
            continue
        decode(model, *job)
        del job


if __name__ == '__main__':
    with contextlib.redirect_stdout(sys.stderr):
        main()
