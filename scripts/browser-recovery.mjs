import { spawn } from 'node:child_process';

/** Pause a real browser workflow at its active-screen checkpoint for a controlled restart. */
export async function runBrowserRecovery(env, recover) {
  const child = spawn(process.execPath, ['tests/stack-browser.mjs'], {
    env: { ...process.env, ...env, STACK_RECOVERY_CHECK: '1' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  let checkpoints = 0;
  let completed = false;
  let recovery;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Browser recovery verification exceeded its four-minute deadline')), 240_000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.on('message', message => {
        const expected = checkpoints === 0 ? 'screen-ready' : checkpoints === 1 ? 'api-verified' : undefined;
        if (!expected || message?.type !== expected) return;
        const phase = ++checkpoints;
        recovery = recover(phase).then(() => {
          completed = phase === 2;
          if (child.connected) child.send({ type: phase === 1 ? 'api-recovery-complete' : 'gateway-recovery-complete' }, error => { if (error) reject(error); });
        }).catch(reject);
      });
      child.once('exit', code => {
        clearTimeout(timer);
        if (code === 0 && checkpoints === 2 && completed) resolve();
        else reject(new Error(`Browser recovery verification exited with status ${code}; checkpoints=${checkpoints}, completed=${completed}`));
      });
    });
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
      deadline.unref();
    }
    await recovery;
  }
}
