import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { applyOps } from '../../../mcp/recipe';
import { designerMessages } from '../src/ai/agent';
import { activeThreadId, appendMessage, createThread, deleteThread, listThreads } from '../src/ai/chatStore';
import { isVisionModel, parseModelCatalog } from '../src/ai/models';
import { listNvidiaModels, nvidiaProvider } from '../src/ai/nvidia';
import { parseAgentResult } from '../src/ai/provider';
import { applyPlan, sceneFromSnapshot } from '../src/ai/scene';
import { DesignDoc } from '../src/doc/design';
import { makeText } from '../src/doc/factory';
import type { DesignSnapshot } from '../src/doc/types';
import type { Editor } from '../src/editor/Editor';

function snapshot(): DesignSnapshot {
  const element = makeText({ id: 'element-1', text: 'Original title' });
  return {
    meta: { id: 'design-1', title: 'Poster', width: 1080, height: 1350, unit: 'px', createdAt: 1, updatedAt: 1 },
    pageOrder: ['page-1'],
    pages: {
      'page-1': { id: 'page-1', name: 'Cover', background: { type: 'solid', color: '#FFFFFF' }, elementIds: ['element-1'], notes: '', transition: 'none', duration: 5 },
    },
    elements: { 'element-1': element },
  };
}

describe('AI designer', () => {
  it('reads a JSON plan from plain or fenced model output', () => {
    const result = parseAgentResult('```json\n{"reply":"Ready","ops":[{"op":"title","title":"Launch"}]}\n```');
    expect(result.reply).toBe('Ready');
    expect(result.ops).toEqual([{ op: 'title', title: 'Launch' }]);
  });

  it('rejects a model response that is not a structured plan', () => {
    expect(() => parseAgentResult('Here are some ideas')).toThrow(/did not return/);
    expect(() => parseAgentResult('{"reply":"Ready"}')).toThrow(/did not return any design edits/);
  });

  it('sends the system rules and current scene to the provider', () => {
    const doc = new DesignDoc();
    doc.load(snapshot());
    const scene = sceneFromSnapshot(doc.snapshot);
    const messages = designerMessages(scene, 'Make it bolder', ['p1-e1'], []);
    expect(messages[0].role).toBe('system');
    expect(messages.at(-1)?.content).toContain('p1-e1');
    expect(messages.at(-1)?.content).toContain('Make it bolder');
  });

  it('marks the NVIDIA models that accept images', () => {
    expect(isVisionModel('nvidia/nemotron-nano-vl-v2')).toBe(true);
    expect(isVisionModel('meta/llama-3.2-90b-vision-instruct')).toBe(true);
    expect(isVisionModel('qwen/qwen2.5-vl-72b-instruct')).toBe(true);
    expect(isVisionModel('nvidia/nemotron-3.5-super-vl-120b-a12b')).toBe(true);
    expect(isVisionModel('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning')).toBe(true);
    expect(isVisionModel('nvidia/nemotron-3.5-lightning-30b-a3b')).toBe(false);
    const models = parseModelCatalog({
      data: [
        { id: 'nvidia/nemotron-nano-vl-v2' },
        { id: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
        { id: 'nvidia/nemotron-3.5-embed-8b' },
      ],
    });
    expect(models.filter((model) => model.vision).map((model) => model.id)).toEqual(['nvidia/nemotron-nano-vl-v2']);
    expect(models.filter((model) => model.chat).map((model) => model.id)).toEqual([
      'nvidia/nemotron-nano-vl-v2',
      'nvidia/nemotron-3.5-lightning-30b-a3b',
    ]);
  });

  it('loads the model list from the local server', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-nano-vl-v2', modalities: [] }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const models = await listNvidiaModels();
    expect(models[0]).toEqual({ id: 'nvidia/nemotron-nano-vl-v2', vision: true, chat: true });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
    fetchMock.mockRestore();
  });

  it('sends attached images with the request for vision models', () => {
    const doc = new DesignDoc();
    doc.load(snapshot());
    const scene = sceneFromSnapshot(doc.snapshot);
    const messages = designerMessages(scene, 'Use this reference', [], [], [{ dataUrl: 'data:image/png;base64,AAAA', label: 'Current page' }]);
    const last = messages.at(-1);
    expect(Array.isArray(last?.content)).toBe(true);
    const parts = last?.content as { type: string; image_url?: { url: string } }[];
    expect(parts[0].type).toBe('text');
    expect(parts[1].image_url?.url).toBe('data:image/png;base64,AAAA');
  });

  it('sends the request to the local server without any key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"Done","ops":[]}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const answer = await nvidiaProvider.chat({ model: 'test-model', messages: [{ role: 'user', content: 'Hello' }], designId: 'design-1' });
    expect(answer).toContain('Done');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBeUndefined();
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'test-model', designId: 'design-1' });
    fetchMock.mockRestore();
  });

  it('sends a key typed in the panel in the header only', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"Done","ops":[]}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    await nvidiaProvider.chat({ apiKey: 'nvapi-panel-key', model: 'test-model', messages: [{ role: 'user', content: 'Hello' }] });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer nvapi-panel-key');
    expect(String(init.body)).not.toContain('nvapi-panel-key');
    fetchMock.mockRestore();
  });

  it('keeps a per design chat in the design document', () => {
    const ydoc = new Y.Doc();
    const doc = new DesignDoc(ydoc);
    doc.load(snapshot());
    const thread = createThread(doc, 'nvidia/nemotron-3.5-lightning-30b-a3b');
    appendMessage(doc, thread.id, { id: 'm1', role: 'user', text: 'Make it bolder', at: 1 });
    appendMessage(doc, thread.id, { id: 'm2', role: 'assistant', text: 'Done', at: 2 });
    expect(activeThreadId(doc)).toBe(thread.id);
    expect(listThreads(doc)[0].messages.map((message) => message.text)).toEqual(['Make it bolder', 'Done']);

    const reopened = new DesignDoc(ydoc);
    expect(listThreads(reopened)[0].messages).toHaveLength(2);
    expect(reopened.undo.undoStack.length).toBe(0);

    deleteThread(doc, thread.id);
    expect(listThreads(doc)).toHaveLength(0);
  });

  it('applies a validated plan to the live document in one undo step', async () => {
    const doc = new DesignDoc();
    doc.load(snapshot());
    const scene = sceneFromSnapshot(doc.snapshot);
    const op = { op: 'set_text', id: 'p1-e1', text: 'A stronger title' } as const;
    const design = structuredClone(scene.design);
    applyOps(design, [op], { fonts: new Set(['Host Grotesk']) });
    const editor = {
      doc,
      select: vi.fn(),
      ui: { set: vi.fn() },
      refitAllText: vi.fn(),
      pruneSelection: vi.fn(),
      toast: vi.fn(),
    } as unknown as Editor;
    await applyPlan(editor, { scene, design, ops: [op], version: doc.snapshot.version });
    expect(doc.snapshot.elements['element-1'].type === 'text' && doc.snapshot.elements['element-1'].text).toBe('A stronger title');
    doc.undo.undo();
    expect(doc.snapshot.elements['element-1'].type === 'text' && doc.snapshot.elements['element-1'].text).toBe('Original title');
  });

  it('adds pages and editable elements without losing the document structure', async () => {
    const doc = new DesignDoc();
    doc.load(snapshot());
    const scene = sceneFromSnapshot(doc.snapshot);
    const ops = [
      { op: 'add', page: 'p1', element: { type: 'shape', shape: 'rect', x: 10, y: 20, w: 100, h: 80, fill: '#FF0000' } },
      { op: 'add_page', name: 'Second', background: '#000000' },
    ] as const;
    const design = structuredClone(scene.design);
    applyOps(design, [...ops], { fonts: new Set(['Host Grotesk']) });
    const editor = { doc, select: vi.fn(), ui: { set: vi.fn() }, refitAllText: vi.fn(), pruneSelection: vi.fn(), toast: vi.fn() } as unknown as Editor;
    await applyPlan(editor, { scene, design, ops: [...ops], version: doc.snapshot.version });
    expect(doc.snapshot.pageOrder).toHaveLength(2);
    expect(doc.snapshot.pages[doc.snapshot.pageOrder[1]].name).toBe('Second');
    expect(doc.snapshot.pages[doc.snapshot.pageOrder[0]].elementIds).toHaveLength(2);
    doc.undo.undo();
    expect(doc.snapshot.pageOrder).toHaveLength(1);
    expect(doc.snapshot.pages[doc.snapshot.pageOrder[0]].elementIds).toHaveLength(1);
  });
});
