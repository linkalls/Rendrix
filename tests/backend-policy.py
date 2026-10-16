#!/usr/bin/env python3
"""Real-process failure injection tests; requires a GPU-feature binary, no GPU required."""
import json, os, subprocess, tempfile
from pathlib import Path
engine = os.environ.get('RENDRIX_ENGINE', 'target/debug/rendrix-engine')
with tempfile.TemporaryDirectory(prefix='rendrix-policy-') as directory:
    for stage in ['adapter', 'device', 'renderer']:
        for mode in ['auto', 'gpu', 'hybrid', 'cpu']:
            out = Path(directory) / f'{stage}-{mode}.mp4'
            config = dict(width=320, height=180, fps=30, frames=1, renderer=mode, out=str(out), base_url='file:///tmp/')
            data = json.dumps(config)+'\n'+json.dumps(dict(frame=0, html='<style>body{margin:0;background:red}</style><div>Rendrix</div>'))+'\n'
            env = {**os.environ, 'RENDRIX_TEST_GPU_FAILURE':stage}
            # Device/renderer failures need an adapter; CI may supply a software adapter explicitly.
            p = subprocess.run([engine], input=data, text=True, capture_output=True, env=env, timeout=60)
            if mode in ['auto','cpu']:
                assert p.returncode == 0, p.stderr
                messages = [json.loads(line) for line in p.stdout.splitlines()]
                assert messages[-1]['complete'] and messages[-1]['backend']=='cpu'
                assert out.exists()
                if mode=='cpu': assert 'GPU adapter:' not in p.stderr and 'falling back' not in p.stderr
            else:
                assert p.returncode != 0 and not out.exists(), p.stderr
                assert f'Simulated GPU {stage} failure' in p.stderr, p.stderr
            print(f'PASS {stage} {mode}')
