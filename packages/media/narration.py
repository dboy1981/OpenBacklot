"""One offline Kokoro session for all the text cues in a narration take."""
import json
import sys
from pathlib import Path

import sherpa_onnx as sh
import soundfile as sf


def render(model, directory, speaker):
    params = sh.OfflineTtsKokoroModelConfig(
        model=str(model / 'model.int8.onnx'), tokens=str(model / 'tokens.txt'),
        voices=str(model / 'voices.bin'), data_dir=str(model / 'espeak-ng-data'),
        lexicon=','.join(str(model / name) for name in ('lexicon-zh.txt', 'lexicon-us-en.txt')))
    config = sh.OfflineTtsConfig(model=sh.OfflineTtsModelConfig(
        kokoro=params, num_threads=4, provider='cpu'), max_num_sentences=1)
    if not config.validate():
        raise ValueError('Invalid Kokoro model')
    engine = sh.OfflineTts(config)
    if not 0 <= speaker < engine.num_speakers:
        sys.exit(2)
    lines = json.loads((directory / 'lines.json').read_text(encoding='utf-8'))
    for i, text in enumerate(lines):
        if text is None:
            continue
        (directory / 'current').write_text(str(i + 1), encoding='ascii')
        audio = engine.generate(text, sid=speaker, speed=1.0)
        if not len(audio.samples) or audio.sample_rate <= 0:
            raise ValueError('No samples')
        sf.write(directory / f'{i}.wav', audio.samples, audio.sample_rate, subtype='FLOAT')


if __name__ == '__main__':
    render(Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3]))
