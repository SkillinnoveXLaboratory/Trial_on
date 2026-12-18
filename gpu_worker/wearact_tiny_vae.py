"""Streaming tiny VAE (TAEW2.2-Super, github.com/madebyollin/taehv, MIT) for WearAct.

Replaces the Wan 2.2 VAE on the live path (wearact_patch.py wires it in):
- decoder: latents -> frames in ~6 ms per 8 frames instead of ~390 ms (42 vs 45 dB);
- encoder: camera frames -> latents in ~26 ms instead of ~117 ms, 4 frames late
  (see StreamingTinyEncoder).
Memory blocks keep the last frame of the previous chunk, so chunks join up the way the
full VAE's feature cache does. reset() starts a new clip.
"""
import os

import torch

from taehv import TAEHV, MemBlock, SuperMemBlock, TGrow, TPool  # noqa: F401


class StreamingTinyDecoder:
    def __init__(self, checkpoint, device="cuda", dtype=torch.float16):
        self.tae = TAEHV(checkpoint).to(device=device, dtype=dtype).eval().requires_grad_(False)
        self.device, self.dtype = device, dtype
        self.blocks = list(self.tae.decoder)
        self.reset()

    def reset(self):
        self.memory = [None] * len(self.blocks)
        self.started = False

    @torch.no_grad()
    def decode(self, latent, first_chunk=None):
        """latent: [F, C, h, w] exactly as the diffusion model produces it (TAEHV uses no
        mean/std). Returns [F*4 (-3 on a clip's first chunk), 3, H, W] in [0, 1]."""
        if first_chunk:
            self.reset()
        x = latent.to(device=self.device, dtype=self.dtype)
        for i, b in enumerate(self.blocks):
            if isinstance(b, (MemBlock, SuperMemBlock)):
                prev = self.memory[i] if self.memory[i] is not None else torch.zeros_like(x[:1])
                past = torch.cat([prev, x[:-1]], 0)
                self.memory[i] = x[-1:].clone()
                x = b(x, past)
            elif isinstance(b, TGrow):
                x = b(x)  # each input frame becomes `stride` frames, in order
            else:
                x = b(x)
        x = self.tae.postprocess_output_frames(x.unsqueeze(0)).squeeze(0)
        if not self.started:
            x = x[self.tae.frames_to_trim:]
            self.started = True
        return x


class StreamingTinyEncoder:
    """Streaming TAEHV encoder: camera chunks [-1, 1] -> latents in the diffusion model's
    space.

    TAEW2.2 makes latent j from frames 4j..4j+3, which matches what the causal Wan VAE
    makes from frames 4j-3..4j: it needs a few frames of look-ahead. A live camera has
    none, so the stream is delayed by one latent (4 frames): a clip starts with 4 copies
    of its first frame, and frames that do not fill a group of 4 wait for the next chunk.
    The model then sees correctly aligned latents, 4 frames late.
    """

    def __init__(self, checkpoint, device="cuda", dtype=torch.float16):
        self.tae = TAEHV(checkpoint).to(device=device, dtype=dtype).eval().requires_grad_(False)
        self.device, self.dtype = device, dtype
        self.blocks = list(self.tae.encoder)
        self.reset()

    def reset(self):
        self.memory = [None] * len(self.blocks)
        self.pending = None

    @torch.no_grad()
    def encode(self, pixels, first_chunk=False):
        """pixels: [T, 3, H, W] in [-1, 1]. Returns as many latents as the Wan VAE would:
        1 + (T-1)//4 on a clip's first chunk, T//4 after."""
        if first_chunk:
            self.reset()
        x = ((pixels.to(device=self.device, dtype=self.dtype) + 1) / 2).clamp_(0, 1)
        n_lat = 1 + (x.shape[0] - 1) // 4 if first_chunk else x.shape[0] // 4
        if first_chunk:
            x = torch.cat([x[:1].expand(self.tae.t_downscale, -1, -1, -1), x], 0)
        elif self.pending is not None:
            x = torch.cat([self.pending, x], 0)
        take = n_lat * self.tae.t_downscale
        self.pending = x[take:].clone() if x.shape[0] > take else None
        x = x[:take]
        x = self.tae.preprocess_input_frames(x.unsqueeze(0)).squeeze(0)
        for i, b in enumerate(self.blocks):
            if isinstance(b, (MemBlock, SuperMemBlock)):
                prev = self.memory[i] if self.memory[i] is not None else torch.zeros_like(x[:1])
                past = torch.cat([prev, x[:-1]], 0)
                self.memory[i] = x[-1:].clone()
                x = b(x, past)
            else:
                x = b(x)  # TPool merges each group of `stride` frames
        return x


_instance = None
_encoder = None


def get(checkpoint=None):
    global _instance
    if _instance is None:
        _instance = StreamingTinyDecoder(checkpoint or os.environ["WAN_TINY_DECODER"])
    return _instance


def get_encoder(checkpoint=None):
    global _encoder
    if _encoder is None:
        _encoder = StreamingTinyEncoder(checkpoint or os.environ["WAN_TINY_ENCODER"])
    return _encoder
