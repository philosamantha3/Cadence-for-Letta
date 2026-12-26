"""Exercise timing, resets and spelling hints without a microphone or an agent."""
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import listen
from recognize import Recognizer, spelling_prompt


class ListenTest(unittest.TestCase):
    def setUp(self):
        self.previous = listen.output
        listen.output = io.StringIO()
        self.session = listen.Session(dict(id='test', profile='balanced', mode='auto', pause=1300, words=['Kai']))
        listen.sessions['test'] = self.session
        self.detector = self.session.detector
        self.detector.vad = Mock()
        self.detector.vad.is_speech.side_effect = lambda pcm, rate: bool(pcm[0])
        self.model = Mock(engine='Qwen3-ASR', backup=False)
        self.model.transcribe.side_effect = lambda pcm, partial, terms, **kwargs: (str(len(pcm)), 'Qwen3-ASR')

    def tearDown(self):
        listen.output = self.previous
        listen.sessions.clear()
        while not listen.jobs.empty():
            listen.jobs.get_nowait()

    def feed(self, speech, quiet):
        for data, count in [(bytes([1, 6]) * 320, speech), (bytes(640), quiet)]:
            for _ in range(count):
                self.detector.consume(data)
                while not listen.jobs.empty():
                    listen.decode(self.model, *listen.jobs.get_nowait())

    def finals(self):
        return [e for e in map(json.loads, listen.output.getvalue().splitlines())
                if e['type'] == 'final']

    def test_no_early_send_or_double_decoding(self):
        self.feed(15, 64)
        self.assertEqual(self.finals(), [])
        self.model.transcribe.assert_called_once()
        self.feed(0, 1)
        self.assertEqual([e['text'] for e in self.finals()], [str((15 + listen.TRAILING_FRAMES) * 640)])
        self.model.transcribe.assert_called_once()
        self.assertTrue(self.model.transcribe.call_args.kwargs['balanced'])
        self.assertNotIn('review', self.finals()[0])

    def test_speaking_again_keeps_both_phrases(self):
        self.feed(15, 38)
        self.feed(15, 65)
        self.assertEqual([e['text'] for e in self.finals()], [str((15 + 38 + 15 + listen.TRAILING_FRAMES) * 640)])

    def test_mute_discards_prepared_text(self):
        self.feed(15, 35)
        self.session.control('X')
        self.feed(0, 65)
        self.assertEqual(self.finals(), [])

    def test_classic_keeps_original_pause_and_audio_tail(self):
        self.session.balanced = self.detector.balanced = False
        self.detector.clear_turn()
        self.feed(15, 64)
        self.model.transcribe.assert_not_called()
        self.feed(0, 1)
        self.assertEqual(self.finals()[0]['text'], str((15+30)*640))
        self.assertFalse(self.model.transcribe.call_args.kwargs['balanced'])

    def recognizer(self):
        model = Recognizer.__new__(Recognizer)
        model.engine = 'Qwen3-ASR'
        model.model = Mock()
        model.model.generate.return_value = Mock(text='Fast text', generation_tokens=5)
        model.turbo_failed = False
        model.turbo = Mock()
        model.turbo.generate.return_value = Mock(text='Clear text', segments=[
            dict(text='Clear text', avg_logprob=-.2, compression_ratio=1., no_speech_prob=.01)])
        return model

    def test_turbo_gets_only_current_spelling_list(self):
        terms = ['Kai', 'Letta', 'WebKit', 'River', 'calendar']
        model = self.recognizer()
        for words in (terms, ['Emilie'], []):
            model.clear_speech(bytes(16000), words)
            opts = model.turbo.generate.call_args.kwargs
            self.assertEqual(opts['initial_prompt'], spelling_prompt(words))
            self.assertFalse(opts['condition_on_previous_text'])
        self.assertEqual(spelling_prompt(terms), 'calendar, River, WebKit, Letta, Kai.')
        self.assertIsNone(spelling_prompt([]))

    @patch('recognize.speech_evidence', return_value=(.98, 50, False))
    def test_balanced_chooses_one_final_and_never_promotes_a_caption(self, evidence):
        model = self.recognizer()
        pcm = bytes(8000)
        self.assertEqual(model.transcribe(pcm, True, [], balanced=True)[0], 'Fast text')
        self.assertEqual(model.transcribe(pcm, False, [], balanced=False)[0], 'Fast text')
        model.turbo.generate.assert_not_called()
        self.assertEqual(model.transcribe(pcm, False, [], balanced=True),
                         ('Clear text', 'Whisper large-v3 Turbo'))
        evidence.return_value = (.98, 50, True)
        self.assertEqual(model.transcribe(pcm, False, [], balanced=True), ('Fast text', 'Qwen3-ASR'))
        model.turbo.generate.assert_called_once()
        evidence.return_value = (.1, 2, False)
        self.assertEqual(model.transcribe(pcm, False, [], balanced=True)[0], '')
        model.turbo.generate.assert_called_once()

    @patch('recognize.speech_evidence', return_value=(.98, 50, False))
    def test_missing_or_uncertain_turbo_uses_the_same_audio_for_qwen(self, evidence):
        model = self.recognizer()
        model.turbo.generate.return_value.segments[0]['avg_logprob'] = -1.2
        self.assertEqual(model.transcribe(bytes(8000), False, [], balanced=True)[0], 'Fast text')
        model.turbo.generate.side_effect = ValueError('Unavailable')
        for _ in range(2):
            self.assertEqual(model.transcribe(bytes(8000), False, [], balanced=True),
                             ('Fast text','Qwen3-ASR'))
        self.assertTrue(model.turbo_failed)

    @patch('recognize.speech_evidence', return_value=(.98, 50, False))
    def test_partial_can_yield_to_final_without_returning_cutoff_text(self, evidence):
        model = self.recognizer()
        model.model.generate.return_value = [Mock(text='half', generation_tokens=1),
                                             Mock(text=' done', generation_tokens=2)]
        cancel = Mock(side_effect=[False, True])
        self.assertEqual(model.transcribe(bytes(8000), True, [], balanced=True, cancelled=cancel)[0], '')
        model.turbo.generate.assert_not_called()

    def test_early_processing_never_shortens_the_configured_pause(self):
        self.detector.silence = 45
        self.feed(15, 12)
        self.model.transcribe.assert_called_once()
        self.feed(0, 32)
        self.assertEqual(self.finals(), [])
        self.feed(0, 1)
        self.assertEqual(len(self.finals()), 1)
        self.model.transcribe.assert_called_once()


if __name__ == '__main__':
    unittest.main()
