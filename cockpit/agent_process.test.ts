import { expect, test } from 'bun:test';
import { runHermesProcess, parseHermesOutput } from './agent';

test('fit CLI normalization banner is not model output', () => {
 expect(parseHermesOutput("⚠️  Normalized model 'openai-codex/x' to 'x' for openai-codex.\nsession_id: abc\n## Verdict : Fort")).toBe('## Verdict : Fort');
});
test('hung evaluator process is killed at deadline', async () => {
 const result = await runHermesProcess([process.execPath, '-e', 'setInterval(()=>{},1000)'], {timeoutMs: 50});
 expect(result.timedOut).toBe(true);
 expect(result.code).not.toBe(0);
});
test('successful evaluator stdout is retained', async () => {
 const result = await runHermesProcess([process.execPath, '-e', 'console.log("## Verdict : Fort")'], {timeoutMs: 3000});
 expect(result.timedOut).toBe(false);
 expect(result.code).toBe(0);
 expect(result.stdout.trim()).toBe('## Verdict : Fort');
});
