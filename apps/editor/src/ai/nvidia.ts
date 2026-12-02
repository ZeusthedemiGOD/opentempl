import { parseModelCatalog, type NvidiaModel } from './models';
import { AgentError, type AiProvider, type ProviderRequest } from './types';

const NVIDIA_ENDPOINT = '/api/nvidia';

export interface NvidiaStatus {
  configured: boolean;
  server: boolean;
  defaultModel: string;
}

function authHeader(apiKey?: string): Record<string, string> {
  const key = apiKey?.trim();
  return key ? { authorization: `Bearer ${key}` } : {};
}

function target(path: string, apiKey?: string): { url: string; headers: Record<string, string> } {
  return { url: `${NVIDIA_ENDPOINT}${path}`, headers: { accept: 'application/json', ...authHeader(apiKey) } };
}

export async function nvidiaStatus(apiKey?: string, signal?: AbortSignal): Promise<NvidiaStatus> {
  const { url, headers } = target('/status', apiKey);
  let response: Response;
  try {
    response = await fetch(url, { method: 'GET', headers, signal });
  } catch (cause) {
    if ((cause as Error).name === 'AbortError') throw cause;
    throw new AgentError('The server could not be reached.');
  }
  const data = (await response.json().catch(() => ({}))) as { configured?: boolean; server?: boolean; defaultModel?: string };
  return { configured: !!data.configured, server: !!data.server, defaultModel: data.defaultModel || '' };
}

export async function listNvidiaModels(apiKey?: string, signal?: AbortSignal): Promise<NvidiaModel[]> {
  const { url, headers } = target('/models', apiKey);
  let response: Response;
  try {
    response = await fetch(url, { method: 'GET', headers, signal });
  } catch (cause) {
    if ((cause as Error).name === 'AbortError') throw cause;
    throw new AgentError('Could not reach the server to list the models.');
  }
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!response.ok) {
    const message = data.error?.message || `The server answered ${response.status}.`;
    if (response.status === 401) throw new AgentError('NVIDIA is not configured on the server.');
    throw new AgentError(message);
  }
  return parseModelCatalog(data);
}

export const nvidiaProvider: AiProvider = {
  id: 'nvidia',
  label: 'NVIDIA',
  async chat(request: ProviderRequest) {
    if (!request.model.trim()) throw new AgentError('Choose an NVIDIA model first.');
    const { url, headers } = target('', request.apiKey);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages,
          designId: request.designId,
        }),
        signal: request.signal,
      });
    } catch (cause) {
      if ((cause as Error).name === 'AbortError') throw cause;
      throw new AgentError('Could not reach the server. Check that it is still running.');
    }
    const data = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      choices?: { message?: { content?: string } }[];
    };
    if (!response.ok) {
      const message = data.error?.message || `NVIDIA answered ${response.status}.`;
      if (response.status === 401) throw new AgentError('NVIDIA is not configured on the server.');
      throw new AgentError(message);
    }
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new AgentError('NVIDIA returned an empty answer.');
    return content;
  },
};
