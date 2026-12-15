import subprocess as sp,pathlib,json,hashlib,concurrent.futures
root=pathlib.Path(__file__).parent/'index-tts'/'checkpoints'
def curl(url,*args):
 return sp.check_output(['curl.exe','-fsSL','--retry','3','--connect-timeout','15','--speed-time','45','--speed-limit','1000',*args,url])
def download(job):
 repo,rev,info,dest=job
 dest.parent.mkdir(exist_ok=True,parents=True)
 temp=dest.with_suffix(dest.suffix+'.part')
 size=info['size']
 if not dest.exists():
  if not temp.exists() or temp.stat().st_size<size:
   curl('https://huggingface.co/'+repo+'/resolve/'+rev+'/'+info['rfilename'],'-C','-','-o',str(temp))
  f=temp
 else:f=dest
 assert f.stat().st_size==size,dest
 if 'lfs' in info:
  with f.open('rb') as stream: assert hashlib.file_digest(stream,'sha256').hexdigest()==info['lfs']['sha256'],dest
 else: assert hashlib.sha1(('blob %d\0'%size).encode()+f.read_bytes()).hexdigest()==info['blobId'],dest
 if f==temp:f.replace(dest)
 print('OK',dest.name,size,flush=True)
jobs=[]
for repo,prefix,files in [
 ('IndexTeam/IndexTTS-2.5','',None),
 ('facebook/w2v-bert-2.0','hf_cache/w2v-bert-2.0',['config.json','preprocessor_config.json','model.safetensors']),
 ('funasr/campplus','hf_cache',['campplus_cn_common.bin']),
 ('nvidia/bigvgan_v2_22khz_80band_256x','hf_cache/bigvgan',['config.json','bigvgan_generator.pt'])]:
 meta=json.loads(curl('https://huggingface.co/api/models/'+repo+'?blobs=true'))
 for i in meta['siblings']:
  n=i['rfilename']
  if (n in files if files else '/' not in n and n!='.gitattributes'):jobs.append((repo,meta['sha'],i,root/prefix/n))
with concurrent.futures.ThreadPoolExecutor(4) as pool:
 for a in concurrent.futures.as_completed([pool.submit(download,j) for j in jobs]):
  if a.exception():print('FAILED',a.exception(),flush=True)
