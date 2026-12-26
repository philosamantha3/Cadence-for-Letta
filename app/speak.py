"""A single warm local MLX model. Cancellation never touches a Letta run."""
import sys, json, queue, threading, base64, contextlib
import numpy as np
from mlx_audio.tts.utils import load_model
import mlx.core as mx
from models import model_path, VOICE

out=sys.stdout
def emit(**item):
    print(json.dumps(item),file=out,flush=True)

tasks=queue.Queue()
live=set()

def read_requests():
    for line in sys.stdin:
        item=json.loads(line)
        if item.get('cancel'):live.discard(item['id'])
        else:
            live.add(item['id'])
            tasks.put(item)
    live.clear()
    tasks.put(None)

with contextlib.redirect_stdout(sys.stderr):
    model=load_model(model_path(VOICE))
    threading.Thread(target=read_requests,daemon=True).start()
    emit(ready=True)
    while True:
        req=tasks.get()
        if req is None:break
        uid=req['id']
        if uid not in live:continue
        try:
            for part in model.generate_custom_voice(req['text'],speaker=req['voice'],
                language='English',stream=True,streaming_interval=.48,verbose=False,
                max_tokens=max(80,min(640,len(req['text'])*2+32))):
                if uid not in live:break
                audio=np.array(part.audio,dtype=np.float32).reshape(-1)
                pcm=(np.clip(audio,-1,1)*32767).astype('<i2')
                if pcm.size:emit(id=uid,pcm=base64.b64encode(pcm.tobytes()).decode('ascii'),rate=part.sample_rate)
            if uid in live: emit(id=uid,done=True)
        except Exception:
            if uid in live: emit(id=uid,error=True)
        finally:
            live.discard(uid)
            mx.clear_cache()
            del req
