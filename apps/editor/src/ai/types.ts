import type { Op } from '../../../../mcp/recipe';

export interface AgentResult {
  reply: string;
  ops: Op[];
}

export type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatPart[];
}

export interface ProviderRequest {
  apiKey?: string;
  model: string;
  messages: ChatMessage[];
  designId?: string;
  signal?: AbortSignal;
}

export interface AiProvider {
  id: string;
  label: string;
  chat(request: ProviderRequest): Promise<string>;
}

export class AgentError extends Error {}
