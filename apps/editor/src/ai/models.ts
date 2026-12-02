export interface NvidiaModel {
  id: string;
  vision: boolean;
  chat: boolean;
}

const VISION_TOKENS = new Set(['vl', 'vlm', 'vlms', 'vision', 'visionqa', 'llava', 'vqa', 'multimodal', 'mllama', 'pixtral', 'molmo', 'internvl', 'smolvlm', 'omni']);

const VISION_FAMILIES = [
  'gemma-3',
  'gemma-3n',
  'llama-4',
  'mistral-small-3.1',
  'nv-visionqa',
  'nemotron-nano-vl',
  'nemotron-nano-12b-v2-vl',
  'kimi-vl',
  'phi-4-multimodal',
  'granite-vision',
  'cosmos-reason',
];

const NON_CHAT = [
  'embed',
  'nvclip',
  'clip-',
  'gliner',
  'nemoguard',
  'nemoretriever',
  'content-safety',
  'topic-control',
  'ising',
  'synthetic-video-detector',
  'retriever',
  'rerank',
  'guard',
  'pii',
];

function tokens(id: string) {
  return id.toLowerCase().split(/[-_./]+/).filter(Boolean);
}

export function isVisionModel(id: string, modalities: string[] = []) {
  const reported = modalities.some((value) => ['image', 'images', 'vision', 'multimodal', 'image+text', 'text+image'].includes(value.toLowerCase()));
  if (reported) return true;
  const lower = id.toLowerCase();
  if (VISION_FAMILIES.some((family) => lower.includes(family))) return true;
  return tokens(id).some((token) => VISION_TOKENS.has(token));
}

export function isChatModel(id: string) {
  const lower = id.toLowerCase();
  return !NON_CHAT.some((token) => lower.includes(token));
}

export function parseModelCatalog(payload: unknown): NvidiaModel[] {
  const list = (payload as { data?: unknown })?.data;
  if (!Array.isArray(list)) return [];
  const models: NvidiaModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { id?: unknown; modalities?: unknown };
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const modalities = Array.isArray(record.modalities) ? record.modalities.filter((value): value is string => typeof value === 'string') : [];
    models.push({ id, vision: isVisionModel(id, modalities), chat: isChatModel(id) });
  }
  return models;
}

export function sortModels(models: NvidiaModel[]) {
  return [...models].sort((a, b) => {
    if (a.chat !== b.chat) return a.chat ? -1 : 1;
    if (a.vision !== b.vision) return a.vision ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
}
