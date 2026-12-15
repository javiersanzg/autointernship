// Connectivity of a Claude API key, without generating anything: it lists models, which runs no inference.
// The result is a code. The key and the provider's error text never leave this function.
import Anthropic from '@anthropic-ai/sdk';

export async function checkClaude({ apiKey, baseURL, sdk } = {}) {
  if (!apiKey && !sdk) return { status: 'KEY_MISSING' };
  const client = sdk || new Anthropic({ apiKey, baseURL, maxRetries: 0, timeout: 20000 });
  try {
    const page = await client.models.list({ limit: 100 });
    const ids = (page.data || []).map((m) => m.id);
    return { status: 'KEY_OK', models: { extract: ids.includes('claude-haiku-5-5'), assess: ids.includes('claude-sonnet-5-5') } };
  } catch (e) {
    const s = e?.status;
    if (s === 401) return { status: 'KEY_REJECTED' };
    if (s === 403) return { status: 'KEY_FORBIDDEN' };
    if (s === 402) return { status: 'NO_BALANCE' };
    if (s === 429) return { status: 'RATE_LIMITED' };
    if (s >= 500) return { status: 'PROVIDER_ERROR' };
    return { status: 'NETWORK_ERROR' };
  }
}
