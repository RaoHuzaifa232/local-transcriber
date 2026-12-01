import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../shared/api';
import { buildArgs, GpuPolicy, parseLogLine, parseSegmentLine, parseTranscript, responseFile } from './whisper-cpp';

const req = {
  audioWav: 'C:\\jobs\\1\\audio.wav',
  model: 'C:\\models\\ggml-large-v3.bin',
  vadModel: 'C:\\models\\ggml-silero-v6.2.0.bin',
  workDir: 'C:\\jobs\\1',
  language: 'en' as const,
  vad: DEFAULT_SETTINGS.vad,
  prompt: null,
};

describe('buildArgs', () => {
  const args = buildArgs(req, 'C:\\jobs\\1\\whisper');
  const value = (flag: string) => args[args.indexOf(flag) + 1];

  it('asks for English, beam search, temperature fallback, VAD, progress and full JSON', () => {
    expect(value('-m')).toBe(req.model);
    expect(value('-f')).toBe(req.audioWav);
    expect(value('-l')).toBe('en');
    expect(value('-bs')).toBe('5');
    expect(value('-bo')).toBe('5');
    expect(value('-tpi')).toBe('0.2');
    expect(value('-vm')).toBe(req.vadModel);
    expect(value('-of')).toBe('C:\\jobs\\1\\whisper');
    expect(args).toEqual(expect.arrayContaining(['--vad', '-pp', '-ojf']));
  });

  it('decodes each window without the previous text, so a repeated sentence cannot feed itself', () => {
    expect(value('-mc')).toBe('0');
  });

  it('never disables temperature fallback or the GPU', () => {
    expect(args).not.toContain('-nf');
    expect(args).not.toContain('-ng');
  });

  it('passes the VAD settings', () => {
    const vad = buildArgs({ ...req, vad: { threshold: 0.25, minSpeechMs: 50, minSilenceMs: 800, speechPadMs: 300 } }, 'out');
    const v = (flag: string) => vad[vad.indexOf(flag) + 1];
    expect([v('-vt'), v('-vspd'), v('-vsd'), v('-vp'), v('-vo')]).toEqual(['0.25', '50', '800', '300', '0.1']);
  });

  it('carries a vocabulary prompt into every window with room for it and no previous text (-mc = tokens + 1)', () => {
    const withPrompt = buildArgs({ ...req, prompt: { text: ' Siobhan, Kubernetes', tokens: 7 } }, 'out');
    const v = (flag: string) => withPrompt[withPrompt.indexOf(flag) + 1];
    expect(v('--prompt')).toBe(' Siobhan, Kubernetes');
    expect(withPrompt).toContain('--carry-initial-prompt');
    expect(v('-mc')).toBe('8');
    expect(args).not.toContain('--prompt');
  });
});

describe('responseFile', () => {
  it('writes one argument per line and keeps non-English text', () => {
    expect(responseFile(['--prompt', 'Müller, José, Œuvre'])).toBe('--prompt\nMüller, José, Œuvre\n');
  });

  it('refuses arguments that would split into two lines, or empty ones', () => {
    expect(() => responseFile(['--prompt', 'a\nb'])).toThrow();
    expect(() => responseFile([''])).toThrow();
  });
});

describe('parseLogLine', () => {
  it.each([
    ['whisper_print_progress_callback: progress =  45%', { kind: 'progress', percent: 45 }],
    ['  Device 0: NVIDIA GeForce RTX 5060 Laptop GPU, compute capability 12.0, VMM: yes, VRAM: 8150 MiB',
      { kind: 'device', name: 'NVIDIA GeForce RTX 5060 Laptop GPU', computeCapability: '12.0' }],
    ['whisper_backend_init_gpu: using CUDA0 backend', { kind: 'backend', backend: 'CUDA0' }],
    ['whisper_model_load:        CUDA0 total size =  3094.86 MB', { kind: 'buffer', mb: 3094.86 }],
    ['whisper_init_state: kv self size  =   83.89 MB', { kind: 'buffer', mb: 83.89 }],
    ['whisper_init_state: compute buffer (encode) =  212.29 MB', { kind: 'buffer', mb: 212.29 }],
    ['whisper_print_timings:    total time = 12345.67 ms', { kind: 'timing', name: 'total', ms: 12345.67 }],
  ])('%s', (line, expected) => {
    expect(parseLogLine(line)).toEqual(expected);
  });

  it.each([
    ['whisper_backend_init_gpu: no GPU found', 'no-gpu-found'],
    ['ggml_cuda_init: failed to initialize CUDA: no CUDA-capable device is detected', 'gpu-failure'],
    ['whisper_model_load:          CPU total size =  3094.36 MB', 'gpu-failure'],
    ['whisper_vad_init_with_params:          CPU total size =     0.88 MB', 'other'],
    ['whisper_vad_init_with_params: compute buffer (VAD)   =    1.23 MB', 'other'],
    ['ggml_backend_cuda_buffer_type_alloc_buffer: allocating 3094.86 MiB on device 0: cudaMalloc failed: out of memory', 'out-of-memory'],
    ['whisper_init_state: failed to allocate the compute buffer', 'out-of-memory'],
    ['CUDA error: an illegal memory access was encountered', 'cuda-error'],
    ['whisper_init_from_file_with_params_no_state: loading model from model.bin', 'other'],
  ])('%s -> %s', (line, kind) => {
    expect(parseLogLine(line).kind).toBe(kind);
  });
});

describe('GpuPolicy', () => {
  /** Feeds log lines in order; returns the index of the first line that stops the run, or -1. */
  function replay(lines: string[]) {
    const policy = new GpuPolicy();
    const stopAt = lines.findIndex((line) => policy.check(parseLogLine(line)) !== null);
    return { policy, stopAt };
  }

  it('accepts the real RTX 5060 log, where only the CPU-only VAD prints "no GPU found" after the model got CUDA0', () => {
    const { policy, stopAt } = replay([
      'ggml_cuda_init: found 1 CUDA devices (Total VRAM: 8123 MiB):',
      '  Device 0: NVIDIA GeForce RTX 5060 Laptop GPU, compute capability 12.0, VMM: yes, VRAM: 8123 MiB',
      'whisper_init_with_params_no_state: use gpu    = 1',
      'whisper_model_load:        CUDA0 total size =  3094.36 MB',
      'whisper_backend_init_gpu: found GPU device 0: CUDA0 (type: 1, cnt: 0)',
      'whisper_backend_init_gpu: using CUDA0 backend',
      'whisper_init_state: kv self size  =   83.89 MB',
      'whisper_vad_init_with_params:          CPU total size =     0.88 MB',
      'whisper_backend_init_gpu: no GPU found',
    ]);
    expect(stopAt).toBe(-1);
    expect(policy.gpu).toEqual({ backend: 'CUDA0', name: 'NVIDIA GeForce RTX 5060 Laptop GPU', computeCapability: '12.0' });
  });

  it('stops when CUDA cannot start at all', () => {
    expect(replay(['ggml_cuda_init: failed to initialize CUDA: no CUDA-capable device is detected']).stopAt).toBe(0);
  });

  it('stops as soon as the model weights land in CPU memory', () => {
    expect(replay([
      'whisper_init_with_params_no_state: use gpu    = 1',
      'whisper_model_load:          CPU total size =  3094.36 MB',
      'whisper_backend_init_gpu: no GPU found',
    ]).stopAt).toBe(1);
  });

  it('stops on "no GPU found" before the model got a GPU', () => {
    expect(replay(['whisper_init_with_params_no_state: use gpu    = 1', 'whisper_backend_init_gpu: no GPU found']).stopAt).toBe(1);
  });

  it('stops on out-of-memory with the reason', () => {
    const policy = new GpuPolicy();
    const reason = policy.check(parseLogLine('ggml_backend_cuda_buffer_type_alloc_buffer: allocating 251.66 MiB on device 0: cudaMalloc failed: out of memory'));
    expect(reason).toMatch(/ran out of memory.*cudaMalloc failed: out of memory/);
  });
});

describe('parseSegmentLine', () => {
  it('reads a decoded segment', () => {
    expect(parseSegmentLine('[00:01:02.500 --> 00:01:05.000]   Hello there.')).toEqual({ start: 62.5, end: 65, text: 'Hello there.' });
  });

  it('ignores other output', () => {
    expect(parseSegmentLine('main: processing audio.wav (16000 samples)')).toBeNull();
  });
});

describe('parseTranscript', () => {
  it('turns tokens into words, keeping each word’s weakest letter-or-digit token and skipping special tokens', () => {
    const json = {
      transcription: [{
        offsets: { from: 1000, to: 3500 },
        text: ' Hello, world.',
        tokens: [
          { text: '[_BEG_]', p: 0.9 },
          { text: ' Hello', p: 0.95 },
          { text: ',', p: 0.4 },
          { text: ' wor', p: 0.8 },
          { text: 'ld', p: 0.7 },
          { text: '.', p: 0.99 },
          { text: '[_TT_175]', p: 0.5 },
        ],
      }],
    };
    expect(parseTranscript(json)).toEqual([{
      start: 1, end: 3.5, text: 'Hello, world.',
      // the comma (p 0.4) and the period do not lower their words; "wor"+"ld" does
      words: [{ text: 'Hello,', p: 0.95 }, { text: 'world.', p: 0.7 }],
    }]);
  });
});
