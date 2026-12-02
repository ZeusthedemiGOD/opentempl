import { describe, expect, it, vi } from 'vitest';
import { readArchive } from '../../../api/chatArchive';
import { handleNvidia, handleNvidiaModels, handleNvidiaStatus } from '../../../api/nvidia';

describe('NVIDIA proxy', () => {
  it('forwards only the fixed NVIDIA chat endpoint', async () => {
    const upstream = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'Done' } }] }) }));
    const out = await handleNvidia(
      {
        authorization: 'Bearer nvapi-secret',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        messages: [{ role: 'user', content: 'Make it bolder' }],
      },
      upstream as never,
    );
    expect(out.status).toBe(200);
    expect(upstream.mock.calls[0][0]).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    const init = upstream.mock.calls[0][1] as { headers: Record<string, string>; body: string };
    expect(init.headers.authorization).toBe('Bearer nvapi-secret');
    expect(JSON.parse(init.body)).toMatchObject({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' });
  });

  it('rejects missing keys and malformed conversations', async () => {
    const upstream = vi.fn();
    expect((await handleNvidia({ model: 'test', messages: [{ role: 'user', content: 'Hi' }] }, upstream as never)).status).toBe(401);
    expect(
      (await handleNvidia({ authorization: 'Bearer secret', model: 'test', messages: [{ role: 'tool', content: 'Hi' }] }, upstream as never)).status,
    ).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('forwards image parts to the model and keeps the key out of the body', async () => {
    const upstream = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'Done' } }] }) }));
    const out = await handleNvidia(
      {
        authorization: 'Bearer nvapi-secret',
        model: 'nvidia/nemotron-nano-vl-v2',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Make this bolder' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
            ],
          },
        ],
      },
      upstream as never,
    );
    expect(out.status).toBe(200);
    const init = upstream.mock.calls[0][1] as { headers: Record<string, string>; body: string };
    expect(init.body).toContain('image_url');
    expect(init.body).not.toContain('nvapi-secret');
  });

  it('rejects images that are not inline data urls', async () => {
    const upstream = vi.fn();
    const out = await handleNvidia(
      {
        authorization: 'Bearer secret',
        model: 'test',
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }],
      },
      upstream as never,
    );
    expect(out.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('lists the NVIDIA models for the account', async () => {
    const upstream = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'nvidia/nemotron-nano-vl-v2' }, { id: 'nvidia/nemotron-3.5-lightning-30b-a3b' }] }) }));
    const out = await handleNvidiaModels({ authorization: 'Bearer nvapi-secret' }, upstream as never);
    expect(out.status).toBe(200);
    expect(upstream.mock.calls[0][0]).toBe('https://integrate.api.nvidia.com/v1/models');
    expect((out.body as { data: { id: string }[] }).data.map((model) => model.id)).toEqual([
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-nano-vl-v2',
    ]);
  });

  it('lists models even before a key is set', async () => {
    const upstream = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-lightning-30b-a3b' }] }) }));
    const out = await handleNvidiaModels({}, upstream as never);
    expect(out.status).toBe(200);
    const init = upstream.mock.calls[0][1] as { headers: Record<string, string> };
    expect(init.headers.authorization).toBeUndefined();
  });
  it('retries when the connection to NVIDIA drops', async () => {
    let calls = 0;
    const upstream = vi.fn(async () => {
      calls += 1;
      if (calls < 3) throw new Error('socket hang up');
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'Done' } }] }) };
    });
    const out = await handleNvidia(
      { authorization: 'Bearer secret', model: 'test', messages: [{ role: 'user', content: 'Hi' }] },
      upstream as never,
    );
    expect(out.status).toBe(200);
    expect(calls).toBe(3);
  });

  it('reports a dropped connection after the retries run out', async () => {
    const upstream = vi.fn(async () => {
      throw new Error('getaddrinfo EAI_AGAIN');
    });
    const out = await handleNvidia(
      { authorization: 'Bearer secret', model: 'test', messages: [{ role: 'user', content: 'Hi' }] },
      upstream as never,
    );
    expect(out.status).toBe(502);
    expect((out.body as { error: { message: string } }).error.message).toMatch(/could not be reached/i);
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it('uses the server key and never sends it to the browser', async () => {
    const upstream = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'Done' } }] }) }));
    const out = await handleNvidia(
      { key: 'nvapi-server-key', model: 'test', messages: [{ role: 'user', content: 'Hi' }] },
      upstream as never,
    );
    expect(out.status).toBe(200);
    const init = upstream.mock.calls[0][1] as { headers: Record<string, string>; body: string };
    expect(init.headers.authorization).toBe('Bearer nvapi-server-key');
    expect(init.body).not.toContain('nvapi-server-key');
  });

  it('lets a key typed in the panel win over the server key', async () => {
    const upstream = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'Done' } }] }) }));
    await handleNvidia(
      { key: 'nvapi-server-key', authorization: 'Bearer nvapi-panel-key', model: 'test', messages: [{ role: 'user', content: 'Hi' }] },
      upstream as never,
    );
    const init = upstream.mock.calls[0][1] as { headers: Record<string, string> };
    expect(init.headers.authorization).toBe('Bearer nvapi-panel-key');
  });

  it('reports whether the server has a key', () => {
    expect((handleNvidiaStatus({ key: 'nvapi-server-key' }).body as { configured: boolean }).configured).toBe(true);
    expect((handleNvidiaStatus({}).body as { configured: boolean }).configured).toBe(false);
  });

  it('archives the exchange per design', async () => {
    const dir = `/tmp/opentempl-chat-test-${Date.now()}`;
    process.env.OPENTEMPL_DATA_DIR = dir;
    const upstream = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"reply":"Done","ops":[]}' } }] }) }));
    await handleNvidia(
      { key: 'nvapi-server-key', designId: 'design-1', model: 'test', messages: [{ role: 'user', content: 'Make it bolder' }] },
      upstream as never,
    );
    const turns = readArchive('design-1');
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant']);
    expect(turns[0].text).toContain('Make it bolder');
    delete process.env.OPENTEMPL_DATA_DIR;
  });
});
