"""星语本地语音进程。每行一个 JSON，返回长度和 PCM WAV。"""
import os, sys, io, time, wave, json, struct, traceback
from pathlib import Path
ROOT = Path(__file__).resolve().parent
MODEL = ROOT / 'index-tts'
REF = ROOT / 'references'
os.chdir(MODEL)
sys.path.insert(0, str(MODEL))
for key in ['HF_HOME','MODELSCOPE_CACHE','NUMBA_CACHE_DIR','MPLCONFIGDIR','TORCH_HOME','TEMP','TMP','XDG_CACHE_HOME']:
    folder = ROOT / 'runtime' / key
    folder.mkdir(parents=True,exist_ok=True)
    os.environ[key] = str(folder)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TOKENIZERS_PARALLELISM='false')
os.environ['PATH'] = os.environ['PATH']
out = os.fdopen(os.dup(sys.stdout.fileno()), 'wb')
os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
sys.stdout = sys.stderr
started = time.monotonic()
import torch
torch.set_num_threads(4)
# kaldifst's Windows reader cannot open a Unicode absolute path.
from unittest.mock import patch
from importlib.resources import files
def relative_fst(package, *args, **kwargs):
    if package == 'wetext.fsts':
        return Path(os.path.relpath(files('wetext').joinpath('fsts')))
    return files(package, *args, **kwargs)
with patch('importlib.resources.files', relative_fst):
    import wetext
from indextts.infer_v2_5 import IndexTTS2
import numpy as np
from scipy.signal import resample_poly

def log(*args):
    print(round(time.monotonic()-started, 2), *args, flush=True)

def load():
    free,total = torch.cuda.mem_get_info()
    log('free MiB',free//2**20)
    if free < 4200*2**20:
        raise RuntimeError('Not enough free VRAM')
    torch.cuda.set_per_process_memory_fraction(min(5200*2**20,free-640*2**20)/total)
    model = IndexTTS2(use_bf16=True, use_qwen_emo=False, use_cuda_kernel=False)
    log('loaded MiB',torch.cuda.memory_allocated()//2**20)
    return model

def render(model, req):
    actor = {'xingyu-qiqi':'qiqi','xingyu-nainai':'nainai'}[req['voice']]
    text = req['input'].strip()
    if not 0<len(text)<=240:
        raise ValueError('Invalid text length')
    t = time.monotonic()
    torch.cuda.reset_peak_memory_stats()
    with torch.no_grad():
        sr, samples = model.infer(spk_audio_prompt=str(REF/(actor+'.wav')),
            emo_audio_prompt=str(REF/(actor+'-emotion.wav')), emo_alpha=0.85,
            text=text, output_path=None, lang='ZH',num_beams=1,interval_silence=155)
    signal = resample_poly(samples.reshape(-1).astype(np.float32),24000,sr)
    peak = np.max(np.abs(signal))
    if not np.isfinite(peak) or peak<100:
        raise ValueError('Silent audio')
    signal *= min(28000/peak, 3300/max(1,np.sqrt(np.mean(signal**2))))
    buf = io.BytesIO()
    with wave.open(buf,'wb') as w:
        w.setparams((1,2,24000,0,'NONE',''))
        w.writeframes(signal.astype('<i2').tobytes())
    log(actor, 'elapsed',round(time.monotonic()-t,2),'audio',round(len(signal)/24000,2),
        'peak MiB',torch.cuda.max_memory_allocated()//2**20,'reserved MiB',torch.cuda.max_memory_reserved()//2**20)
    torch.cuda.empty_cache()
    return buf.getvalue()

if __name__=='__main__':
    model = load()
    for line in sys.stdin.buffer:
        try:
            wav = render(model,json.loads(line))
            out.write(struct.pack('<I',len(wav))+wav)
            out.flush()
        except Exception:
            traceback.print_exc()
            break
