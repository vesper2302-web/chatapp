"""Local only. Generate short test phrases and exit to release the GPU."""
import worker as w
import torch
torch.manual_seed(863)
engine=w.load()
for role,text in [
    ('qiqi','怎么，才一天没见，就这么想姐姐啦？好吧，我也有一点点想你。'),
    ('nainai','等一下！我作证，琪琪今天已经问了八遍，你怎么还没回来！'),
]:
    result=w.render(engine,{'input':text,'voice':'xingyu-'+role})
    (w.ROOT.parent/'voice-preview'/('index-'+role+'-new.wav')).write_bytes(result)
