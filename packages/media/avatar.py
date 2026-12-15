"""Offline presenter worker. All inputs are normalized by the local service."""
import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
import sherpa_onnx as sherpa
import soundfile as sf
from PIL import Image, ImageDraw, ImageFont
from scipy.signal import lfilter, resample_poly

ROOT = Path(sys.prefix).parent
MODEL = ROOT / 'sherpa-onnx-zipvoice-distill-int8-zh-en-emilia'
FPS, SR = 25, 24000
FONT = '/System/Library/Fonts/STHeiti Medium.ttc'


def speech_engine():
    params = sherpa.OfflineTtsZipvoiceModelConfig(
        tokens=str(MODEL/'tokens.txt'), encoder=str(MODEL/'encoder.int8.onnx'),
        decoder=str(MODEL/'decoder.int8.onnx'), vocoder=str(ROOT/'vocos_24khz.onnx'),
        lexicon=str(MODEL/'lexicon.txt') + ',' + str(ROOT/'lexicon-en-us.txt'))
    cfg = sherpa.OfflineTtsConfig(model=sherpa.OfflineTtsModelConfig(
        zipvoice=params, num_threads=4, provider='cpu'))
    if not cfg.validate():
        raise ValueError('语音模型不完整')
    return sherpa.OfflineTts(cfg)


def load_sync():
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = 4
    return ort.InferenceSession(str(ROOT/'wav2lip_gan_96.onnx'), opt, providers=['CPUExecutionProvider'])


def speak(tts, profile, text):
    ref, sr = sf.read(profile['voice'], dtype='float32')
    if len(ref) < sr*2 or np.max(np.abs(ref)) < .01:
        raise ValueError('请换用至少两秒清晰、非静音的单人口播')
    config = sherpa.GenerationConfig()
    config.reference_audio = ref
    config.reference_sample_rate = sr
    config.reference_text = profile['transcript']
    config.num_steps = 4
    result = tts.generate(text, config)
    a = np.array(result.samples, dtype=np.float32)
    if not (result.sample_rate == SR and SR*.20 < len(a) < SR*60 and np.isfinite(a).all() and np.max(np.abs(a)) > .01):
        raise ValueError('未得到有效语音，请检查参考台词或分短句重试')
    a *= min(.92/np.abs(a).max(), .12/max(.001, np.sqrt(np.mean(a*a))))
    return np.pad(a, (960, 3840 + (-len(a)) % 960))


def mel(audio):
    # Wav2Lip uses a 16 kHz signal, 80 mel channels and a 200-sample hop.
    y = lfilter([1., -.97], [1.], resample_poly(audio, 2, 3))
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(y, 400, 'reflect'), 800)[::200]
    power = np.abs(np.fft.rfft(frames * np.hanning(801)[:-1]))
    hz = np.fft.rfftfreq(800, 1/16000)
    m = np.linspace(55*3/200, 15+np.log(7.6)*27/np.log(6.4), 82)
    bands = np.where(m <= 15, m*200/3, 1000*np.exp((m-15)*np.log(6.4)/27))
    slope = (hz[None,:] - bands[:,None])
    dif = np.diff(bands)[:,None]
    banks = np.maximum(0, np.minimum(slope[:-2]/dif[:-1], -slope[2:]/dif[1:]))
    banks *= (2/(bands[2:]-bands[:-2]))[:,None]
    z = np.clip(1.6*np.log10(np.maximum(1e-5, banks @ power.T)) + 2.4, -4, 4)
    return np.pad(z.astype('float32'), ((0,0),(0,16)), constant_values=-4)


def face_detector():
    return cv2.FaceDetectorYN.create(str(ROOT/'yunet.onnx'), '', (320,320), .73)


def detect(detector, frame):
    h,w = frame.shape[:2]
    factor = min(1, 480/max(h,w))
    small = cv2.resize(frame, (round(w*factor),round(h*factor)))
    detector.setInputSize((small.shape[1],small.shape[0]))
    faces = detector.detect(small)[1]
    if faces is None:
        return None
    if len(faces) != 1:
        raise ValueError('参考片段需始终只有一张清晰可见的脸')
    x,y,bw,bh = faces[0,:4]/factor
    return np.array([max(0,x-.05*bw),max(0,y-.04*bh),min(w,x+1.05*bw),min(h,y+1.12*bh)])


def frames(file):
    cap = cv2.VideoCapture(file)
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                ok, frame = cap.read()
                if not ok:
                    raise ValueError('参考视频解码失败')
            yield frame
    finally:
        cap.release()


def validate(p):
    ref,sr = sf.read(p['voice'],dtype='float32')
    if len(ref) < sr*2 or np.max(np.abs(ref)) < .01:
        raise ValueError('参考录音过短或静音')
    detector = face_detector()
    for file in set([p['video'],p['listener']]):
        stream = frames(file)
        for i in range(25):
            frame = next(stream)
            if i%8 == 0 and detect(detector,frame) is None:
                raise ValueError('未检测到清晰单人正脸，请调整参考起点')
        stream.close()


def paint(frame, box, spec, sync):
    x,y,r,b = box.round().astype(int)
    roi = frame[y:b,x:r]
    small = cv2.resize(roi,(96,96),interpolation=cv2.INTER_AREA).astype('float32') / 255
    masked = small.copy()
    masked[48:] = 0
    target = np.concatenate([masked,small],axis=2).transpose(2,0,1)[None]
    out = sync.run(None,{'target':target,'source':spec[None,None]})[0][0]
    patch = cv2.resize(np.clip(out.transpose(1,2,0)*255,0,255),(r-x,b-y),interpolation=cv2.INTER_CUBIC)
    a = np.zeros((96,96),np.float32)
    cv2.ellipse(a,(48,68),(33,20),0,0,360,1.,-1)
    mask = cv2.resize(cv2.GaussianBlur(a,(15,15),4),(r-x,b-y))[:,:,None]
    roi[:] = np.clip(patch*mask + roi*(1-mask),0,255)


def panel(frame, box, w,h):
    fh,fw = frame.shape[:2]
    scale = max(w/fw,h/fh)
    cw,ch = min(fw,round(w/scale)),min(fh,round(h/scale))
    # Keep both cheeks visible for square or close-up reference clips.
    cw = max(cw,min(fw,round((box[2]-box[0])*1.34)))
    left = int(np.clip((box[0]+box[2]-cw)/2,0,fw-cw))
    top = int(np.clip((box[1]+box[3])/2-ch*.40,0,fh-ch))
    crop = frame[top:top+ch,left:left+cw]
    actual = min(h,round(ch*w/cw))
    if h-actual < 3:
        return cv2.resize(crop,(w,h),interpolation=cv2.INTER_AREA)
    bg = cv2.resize(cv2.GaussianBlur(cv2.resize(crop,(40,60)),(13,13),6),(w,h))
    bg = (bg*.48).astype(np.uint8)
    pad = (h-actual)//2
    bg[pad:pad+actual] = cv2.resize(crop,(w,actual),interpolation=cv2.INTER_AREA)
    return bg


def banner(w,h,text,size):
    im = Image.new('RGB',(w,h),'#122f2c')
    d = ImageDraw.Draw(im)
    while size > 12:
        font = ImageFont.truetype(FONT,size)
        if d.textlength(text,font=font) <= w-26:
            break
        size -= 2
    d.text((w//2,h//2),text,anchor='mm',font=font,fill='#fff1d7')
    return cv2.cvtColor(np.asarray(im),cv2.COLOR_RGB2BGR)


def render(cfg):
    tts, sync, detector = speech_engine(), load_sync(), face_detector()
    people = cfg['profiles']
    w = 540 if cfg['preview'] else 1080
    h, cell = w*16//9,w//len(people)
    title = banner(w,h//10,'数字人演示   ·   AI 合成',w//24)
    bottom = h*17//100
    view = h-len(title)-bottom
    writer = cv2.VideoWriter('frames.mp4',cv2.VideoWriter_fourcc(*'mp4v'),FPS,(w,h))
    if not writer.isOpened():
        raise ValueError('本机无法编码视频')
    chunks, cues, elapsed = [], [], 0
    try:
        for idx,line in enumerate(cfg['lines']):
            print('合成第 %d / %d 句' % (idx+1,len(cfg['lines'])),flush=True)
            key, text = line['speaker'],line['text']
            pcm = speak(tts,people[key],text)
            chunks.append(pcm)
            spec = mel(pcm)
            count = len(pcm)//960
            pieces = [text[j:j+15] for j in range(0,len(text),15)]
            caps = [banner(w,bottom,s,w//18) for s in pieces]
            for q,s in enumerate(pieces):
                cues.append([elapsed+round(q*count/len(pieces)),elapsed+round((q+1)*count/len(pieces)),s])
            streams = {k:frames(p['video'] if key==k else p['listener']) for k,p in people.items()}
            boxes, lost = {}, {}
            for i in range(count):
                panels = []
                for k,stream in streams.items():
                    f = next(stream)
                    if i%3==0:
                        rect = detect(detector,f)
                        if rect is None:
                            lost[k] = lost.get(k,0)+1
                            if k not in boxes or lost[k]>=3:
                                raise ValueError('人脸跟踪中断，请换用正面、无遮挡的参考片段')
                        else:
                            lost[k] = 0
                            boxes[k] = .65*rect+.35*boxes.get(k,rect)
                    if k==key:
                        start = int(i*80/FPS)
                        paint(f,boxes[k],spec[:,start:start+16],sync)
                    tile = panel(f,boxes[k],cell,view)
                    tile[-max(4,w//100):] = (78,171,231) if k==key else (44,47,18)
                    panels.append(tile)
                writer.write(np.vstack((title,np.hstack(panels),caps[min(len(caps)-1,i*len(caps)//count)])))
            for stream in streams.values():
                stream.close()
            elapsed += count
    finally:
        writer.release()
    sf.write('voice.wav',np.concatenate(chunks),SR)
    Path('cues.json').write_text(json.dumps(cues),encoding='utf-8')


if __name__ == '__main__':
    try:
        req = json.load(sys.stdin)
        if req['mode']=='check':
            speech_engine()
            load_sync()
            face_detector()
            banner(300,50,'数字人',25)
        elif req['mode']=='validate':
            validate(req)
        else:
            render(req)
        print('OK',flush=True)
    except Exception as e:
        print('ERROR '+str(e)[:400],file=sys.stderr)
        sys.exit(1)
