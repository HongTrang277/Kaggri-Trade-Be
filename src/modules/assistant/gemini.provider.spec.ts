import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiProvider } from './gemini.provider.js';

const { generateContent, wait } = vi.hoisted(() => ({
  generateContent: vi.fn(),
  wait: vi.fn(),
}));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class { models = { generateContent }; },
  Type: {},
}));
vi.mock('node:timers/promises', () => ({ setTimeout: wait }));

function makeProvider() {
  vi.stubEnv('ASSISTANT_ENABLED', 'true');
  vi.stubEnv('GEMINI_API_KEY', 'test-key');
  vi.stubEnv('GEMINI_MODEL', 'gemini-3.1-flash-lite');
  const usage = {
    aggregate: vi.fn().mockResolvedValue({ _count: 0, _sum: {} }),
    create: vi.fn().mockResolvedValue({ id: 'usage-row' }),
    update: vi.fn().mockResolvedValue(undefined),
  };
  const transaction = { $queryRaw: vi.fn(), assistantUsageLog: usage };
  const db = {
    assistantUsageLog: usage,
    $transaction: (execute: (tx: typeof transaction) => unknown) => execute(transaction),
  };
  return { provider: new GeminiProvider(db as never), usage };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('Gemini transient error handling', () => {
  it('retries HTTP 503 once and reserves quota for both attempts', async () => {
    const { provider, usage } = makeProvider();
    generateContent.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce({ text: 'ok' });
    const result = await provider.generate('user', 'request', [], 'test', [], new AbortController().signal);
    expect(result.text).toBe('ok');
    expect(usage.create).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('returns HTTP 429 without retrying', async () => {
    const { provider } = makeProvider();
    generateContent.mockRejectedValueOnce({ status: 429 });
    await expect(provider.generate('user', 'request', [], 'test', [], new AbortController().signal))
      .rejects.toMatchObject({ status: 429 });
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });
});
