"""Compute speaker/acting features separately, before the CUDA worker starts."""
import worker as w
import torch, torchaudio, hashlib
from transformers import SeamlessM4TFeatureExtractor, Wav2Vec2BertModel

folder=w.MODEL/'checkpoints'/'hf_cache'/'w2v-bert-2.0'
extract=SeamlessM4TFeatureExtractor.from_pretrained(str(folder),local_files_only=True)
encoder=None
with torch.no_grad():
    for wav in sorted(w.REF.glob('*.wav')):
        sr=16000 if 'emotion' in wav.name else None
        audio,rate=w.IndexTTS2._load_and_cut_audio(None,str(wav),15,sr=sr)
        if not sr: audio=torchaudio.transforms.Resample(rate,16000)(audio)
        data=extract(audio,sampling_rate=16000,return_tensors='pt')
        x,mask=data.input_features,data.attention_mask
        key=hashlib.sha256(x.numpy().tobytes()+mask.numpy().tobytes()).hexdigest()
        target=folder/('layer17-'+key+'.pt')
        if not target.exists():
            if encoder is None:
                encoder=Wav2Vec2BertModel.from_pretrained(str(folder),local_files_only=True).eval()
            feat=encoder(input_features=x,attention_mask=mask,output_hidden_states=True).hidden_states[17].clone()
            temp=target.with_suffix('.tmp')
            torch.save(feat,temp)
            temp.replace(target)
        w.log('ready',wav.name)
